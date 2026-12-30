import type { TokenScope } from "@todou/shared";
import { eq, inArray } from "drizzle-orm";
import { type App, createApp } from "../src/app.ts";
import {
  type AppContext,
  bootstrap,
  type TestHooks,
} from "../src/bootstrap.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { issues } from "../src/db/project-schema.ts";
import { DbRouter, type DbTestHooks } from "../src/db/router.ts";
import { projects, users } from "../src/db/system-schema.ts";
import { routeInfoOf } from "../src/services/access.ts";
import { settleCards } from "../src/services/insights-store/settle.ts";
import { issueToken } from "../src/services/tokens.ts";
import { testTmpDir } from "./setup.ts";

export type PlacementMode = "shared" | "dedicated" | "dedicated-bucketed";

export const PLACEMENTS: PlacementMode[] = [
  "shared",
  "dedicated",
  "dedicated-bucketed",
];

let instance = 0;

/**
 * In-memory config for one test suite. Each call gets distinct pglite
 * memory URLs so suites never share state. "dedicated-bucketed" exercises
 * a user-written ${} expression that maps several projects onto one target.
 */
export type ConfigOverrides = {
  maxOpen?: number;
  urlTemplate?: string;
  maxUploadMb?: number;
  workers?: boolean;
  staticDir?: string;
  cliDistDir?: string;
  publicOrigin?: string;
  /** Needs `publicOrigin` as well, as loadConfig does. */
  usercontentOrigin?: string;
  /** Raw TOML prepended to the generated document (auth sections etc.). */
  extraToml?: string;
  /** Point storage at a fake S3 (see fake-s3.ts); backend flips to "s3". */
  s3?: {
    endpoint: string;
    publicEndpoint?: string;
    keyPrefix?: string;
    presignAlignSeconds?: number;
    browserCors?: boolean;
  };
  /**
   * Real database URL for the system tier instead of per-run pglite memory.
   * Postgres URLs also get auto_migrate switched on, which the production
   * default leaves off for that driver.
   */
  systemUrl?: string;
};

export function testConfig(
  placement: PlacementMode = "shared",
  overrides?: ConfigOverrides,
): Config {
  const run = `r${instance++}`;
  const storageDir = testTmpDir("todou-storage-");
  const lines = [
    "[storage]",
    `backend = '${overrides?.s3 ? "s3" : "fs"}'`,
    `path = '${storageDir}'`,
    `max_upload_mb = ${overrides?.maxUploadMb ?? 20}`,
    "[database]",
    `system = "${overrides?.systemUrl ?? `pglite://memory/${run}-system`}"`,
    ...(overrides?.systemUrl?.startsWith("postgres")
      ? ["auto_migrate = true"]
      : []),
    "[database.projects]",
  ];
  if (placement === "shared") {
    lines.push('placement = "shared"');
  } else {
    const template =
      overrides?.urlTemplate ??
      (placement === "dedicated"
        ? `pglite://memory/${run}-p\${project.id}`
        : `pglite://memory/${run}-b\${project.id % 2}`);
    lines.push('placement = "dedicated"');
    lines.push(`url_template = '${template}'`);
  }
  if (overrides?.maxOpen) {
    lines.push(`max_open = ${overrides.maxOpen}`);
  }
  // Always explicit: the production default (workers on under dedicated
  // placement) would otherwise put every dedicated suite in worker mode.
  lines.push(`workers = ${overrides?.workers ?? false}`);
  const http: string[] = [];
  if (overrides?.staticDir) {
    http.push(`static_dir = '${overrides.staticDir}'`);
  }
  if (overrides?.cliDistDir) {
    http.push(`cli_dist_dir = '${overrides.cliDistDir}'`);
  }
  if (overrides?.publicOrigin) {
    http.push(`public_origin = '${overrides.publicOrigin}'`);
  }
  if (overrides?.usercontentOrigin) {
    http.push(`usercontent_origin = '${overrides.usercontentOrigin}'`);
  }
  if (http.length > 0) {
    lines.unshift("[http]", ...http);
  }
  if (overrides?.extraToml) {
    lines.unshift(overrides.extraToml);
  }
  if (overrides?.s3) {
    lines.push(
      "[storage.s3]",
      `endpoint = '${overrides.s3.endpoint}'`,
      "bucket = 'test-bucket'",
      "access_key_id = 'test-ak'",
      "secret_access_key = 'test-sk'",
      "retries = 2",
      "request_timeout_ms = 2000",
    );
    if (overrides.s3.publicEndpoint) {
      lines.push(`public_endpoint = '${overrides.s3.publicEndpoint}'`);
    }
    if (overrides.s3.keyPrefix) {
      lines.push(`key_prefix = '${overrides.s3.keyPrefix}'`);
    }
    if (overrides.s3.presignAlignSeconds !== undefined) {
      lines.push(`presign_align_seconds = ${overrides.s3.presignAlignSeconds}`);
    }
    if (overrides.s3.browserCors !== undefined) {
      lines.push(`browser_cors = ${overrides.s3.browserCors}`);
    }
  }
  return loadConfig({ tomlSource: lines.join("\n"), env: {} });
}

export async function makeRouter(
  placement: PlacementMode = "shared",
  overrides?: ConfigOverrides,
  hooks?: DbTestHooks,
): Promise<{ config: Config; router: DbRouter }> {
  const config = testConfig(placement, overrides);
  const router = await DbRouter.open(config, hooks);
  return { config, router };
}

type Sink = (sql: string, params: unknown[], url: string) => void;
type CounterSlot = { sink: Sink | null };

const counters = new WeakMap<AppContext, CounterSlot>();

export type StatementLog = {
  total: number;
  byUrl: Record<string, number>;
  txControl: number;
  statements: {
    sql: string;
    params: unknown[];
    url: string;
    txControl: boolean;
  }[];
};

// Transaction control is counted apart from the rest because the two drivers
// expose complementary halves of it: PGlite delegates BEGIN/COMMIT to the
// client so only `set transaction` reaches the logger, while node-postgres
// sends BEGIN/COMMIT through the logger and no `set transaction` at all.
// Folding them into one total makes the same assertion disagree with itself
// between the default run and TODOU_TEST_POSTGRES_URL.
const TX_CONTROL =
  /^\s*(begin|commit|rollback|savepoint|release savepoint|rollback to savepoint|set transaction)\b/i;

export async function countStatements(
  t: TestApp,
  fn: () => Promise<unknown>,
): Promise<StatementLog> {
  const slot = counters.get(t.ctx);
  if (!slot) throw new Error("countStatements needs an app from makeTestApp");
  if (slot.sink) {
    throw new Error("countStatements windows cannot nest or run concurrently");
  }
  const log: StatementLog = {
    total: 0,
    byUrl: {},
    txControl: 0,
    statements: [],
  };
  slot.sink = (sql, params, url) => {
    const txControl = TX_CONTROL.test(sql);
    log.statements.push({ sql, params, url, txControl });
    if (txControl) {
      log.txControl += 1;
      return;
    }
    log.total += 1;
    log.byUrl[url] = (log.byUrl[url] ?? 0) + 1;
  };
  try {
    await fn();
  } finally {
    slot.sink = null;
  }
  return log;
}

export type TestApp = {
  app: App;
  ctx: AppContext;
  /** POST /api/auth/login and return a Cookie header value. */
  login: () => Promise<string>;
  /**
   * Close the databases, once every card's rows for the insights have been
   * compared with its history (T-1226): a write that forgot them fails here,
   * in whichever file first makes it. A test that writes those tables itself
   * calls `settleInsights` after, or says in `skipInsightsCheck` why not.
   *
   * It also fails on an event whose payload `evidence.ts` takes for one no
   * writer of ours produces (T-1303): the writers and that rule are in
   * different files, and one can be widened without the other. A test that
   * stores such a payload itself says so in `expectMalformedEvents`.
   */
  cleanup: () => Promise<void>;
};

const unchecked = new WeakSet<AppContext>();
const malformedOnPurpose = new WeakSet<AppContext>();
/**
 * The projects an app has written to. Real PostgreSQL holds other files' too,
 * which are theirs to look after.
 */
const written = new WeakMap<AppContext, Set<number>>();

/** Leave out the comparison `cleanup` makes. */
export function skipInsightsCheck(t: TestApp, _reason: string): void {
  unchecked.add(t.ctx);
}

/** Let `cleanup` pass over payloads the test broke itself. */
export function expectMalformedEvents(t: TestApp, _reason: string): void {
  malformedOnPurpose.add(t.ctx);
}

/**
 * Bring what the insights are counted from in line with rows a test wrote,
 * changed or deleted itself. Returns the cards that were not.
 */
export async function settleInsights(
  ctx: AppContext,
  options: { reportOnly?: boolean } = {},
): Promise<string[]> {
  return (await settleWritten(ctx, options)).wrong;
}

async function settleWritten(
  ctx: AppContext,
  options: { reportOnly?: boolean },
): Promise<{ wrong: string[]; malformed: string[] }> {
  const wrong: string[] = [];
  const malformed: string[] = [];
  const all = await ctx.router
    .system()
    .select()
    .from(projects)
    .where(inArray(projects.id, [...(written.get(ctx) ?? [])]));
  for (const project of all) {
    const db = await ctx.router.forProject(routeInfoOf(project));
    const rows = await db
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.projectId, project.id));
    if (rows.length === 0) continue;
    const settled = await settleCards(
      ctx,
      db,
      project.id,
      rows.map((row) => row.id),
      options,
    );
    for (const id of [...settled.corrected, ...settled.busy]) {
      wrong.push(`${project.slug}: issue id ${id}`);
    }
    for (const [type, count] of settled.malformed) {
      malformed.push(`${project.slug}: ${count} ${type}`);
    }
  }
  return { wrong, malformed };
}

async function checkInsights(ctx: AppContext): Promise<void> {
  const { wrong, malformed } = await settleWritten(ctx, { reportOnly: true });
  if (wrong.length > 0) {
    throw new Error(
      `the insights' rows of ${wrong.length} card(s) do not match their history, so some write went past insights-store/write.ts: ${wrong.slice(0, 5).join(", ")}`,
    );
  }
  if (malformed.length > 0 && !malformedOnPurpose.has(ctx)) {
    throw new Error(
      `events were written whose payload activity-calendar/evidence.ts does not recognise, so they never count as activity: ${malformed.join(", ")}`,
    );
  }
}

export async function makeTestApp(
  placement: PlacementMode = "shared",
  overrides?: ConfigOverrides,
  testHooks?: TestHooks,
): Promise<TestApp> {
  const config = testConfig(placement, overrides);
  // Installed unconditionally because installing it means rebuilding the
  // whole app: making it per-fixture would force countStatements to grow a
  // second constructor. With no window open each statement costs one closure
  // call and one null check, which is what drizzle's NoopLogger cost anyway,
  // and production never reaches this file.
  const slot: CounterSlot = { sink: null };
  const ctx = await bootstrap(config, {
    ...testHooks,
    onQuery: (sql, params, url) => {
      // The caller's hook runs first and is deliberately not wrapped: the
      // fault-injection tests prove rollback by throwing from here, which
      // only works if the exception reaches the statement's call site.
      testHooks?.onQuery?.(sql, params, url);
      slot.sink?.(sql, params, url);
    },
  });
  counters.set(ctx, slot);
  const projectIds = new Set<number>();
  written.set(ctx, projectIds);
  const publish = ctx.bus.publish.bind(ctx.bus);
  ctx.bus.publish = (projectId, event) => {
    projectIds.add(projectId);
    publish(projectId, event);
  };
  const app = createApp(ctx);
  return {
    app,
    ctx,
    login: async () => {
      const res = await app.request("/api/auth/login", { method: "POST" });
      if (res.status !== 200) {
        throw new Error(`login failed: ${res.status}`);
      }
      const setCookie = res.headers.get("set-cookie");
      if (!setCookie) throw new Error("login did not set a cookie");
      return setCookie.split(";")[0] as string;
    },
    cleanup: async () => {
      try {
        if (!unchecked.has(ctx)) await checkInsights(ctx);
      } finally {
        await ctx.router.close();
      }
    },
  };
}

/** Insert an extra user and mint a PAT so tests can act as them. */
export async function addUserWithToken(
  ctx: AppContext,
  login: string,
  opts?: {
    kind?: "human" | "machine";
    ownerId?: number;
    instanceAdmin?: boolean;
    /**
     * Written straight through the service, which never refuses it: the
     * only way to give an agent's token scopes, as T-693's tests must.
     */
    scopes?: TokenScope[];
  },
): Promise<{
  user: typeof users.$inferSelect;
  headers: { authorization: string };
}> {
  const inserted = await ctx.router
    .system()
    .insert(users)
    .values({
      kind: opts?.kind ?? "human",
      login,
      displayName: login,
      ownerId: opts?.ownerId ?? null,
      isInstanceAdmin: opts?.instanceAdmin ?? false,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("user insert returned no row");
  const token = await issueToken(ctx.router.system(), row.id, {
    name: `${login}-token`,
    scopes: opts?.scopes,
  });
  return { user: row, headers: { authorization: `Bearer ${token.token}` } };
}
