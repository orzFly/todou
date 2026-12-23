import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { asc, eq, isNull, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { hashToken } from "../src/auth/pat.ts";
import { createSession, validateSession } from "../src/auth/session.ts";
import { ensureBuiltinUser } from "../src/bootstrap.ts";
import { loadConfig } from "../src/config.ts";
import type { Db } from "../src/db/driver.ts";
import type { DbRouter } from "../src/db/router.ts";
import { systemSettings, tokens, users } from "../src/db/system-schema.ts";
import {
  AUTH_MODE_LOCK,
  authModeWarnings,
  settleAuthMode,
} from "../src/services/auth-mode.ts";
import { makeRouter, makeTestApp, type TestApp } from "./helpers.ts";
import { createTestDatabase, type TestDatabase } from "./postgres-database.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const FORWARD_TOML = [
  "[auth]",
  'mode = "forward"',
  "[auth.forward]",
  'user_header = "Remote-User"',
].join("\n");

/** Discovery is lazy and nothing here signs in through the IdP, so the
 *  issuer never has to answer. */
const OIDC_TOML = [
  "[auth]",
  'mode = "oidc"',
  "[auth.oidc]",
  'issuer = "https://auth.example.com"',
  'client_id = "todou"',
  'client_secret = "s"',
].join("\n");

const MODES = {
  single: {},
  // http, so that single mode's cookie keeps its name across the switch.
  oidc: { publicOrigin: "http://todou.example", extraToml: OIDC_TOML },
  forward: { extraToml: FORWARD_TOML },
} as const;

type Headers = Record<string, string>;

const PROXY = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };

/** One data directory, started in one mode after another. */
class Deployment {
  readonly #systemUrl = `pglite://${testTmpDir("todou-mode-switch-")}`;
  #running: TestApp | null = null;

  async start(mode: keyof typeof MODES): Promise<TestApp> {
    await this.stop();
    this.#running = await makeTestApp("shared", {
      systemUrl: this.#systemUrl,
      ...MODES[mode],
    });
    return this.#running;
  }

  async stop(): Promise<void> {
    await this.#running?.cleanup();
    this.#running = null;
  }
}

const statusOf = async (t: TestApp, headers: Headers) =>
  (await t.app.request("/api/me", { headers }, PROXY)).status;

const post = (t: TestApp, path: string, body: unknown, headers: Headers = {}) =>
  t.app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const bearer = (token: string): Headers => ({
  authorization: `Bearer ${token}`,
});

/** A signed-in browser, a person's token and an agent's token. */
async function issueEverything(t: TestApp, tag: string) {
  const session: Headers = { cookie: await t.login() };
  const mine = await json(
    await post(t, "/api/me/tokens", { name: `${tag}-cli` }, session),
  );
  const agent = await json(
    await post(
      t,
      "/api/agents",
      { login: `${tag}-bot`, display_name: "Bot" },
      session,
    ),
  );
  const agents = await json(
    await post(
      t,
      `/api/agents/${agent.id}/tokens`,
      { name: `${tag}-bot` },
      session,
    ),
  );
  return {
    session,
    token: bearer(mine.token),
    agentToken: bearer(agents.token),
  };
}

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

const warned = () => warn.mock.calls.map((args) => String(args[0]));

describe("starting in another auth mode", () => {
  let deployment: Deployment;

  beforeEach(() => {
    deployment = new Deployment();
  });

  afterEach(() => deployment.stop());

  it.each(["oidc", "forward"] as const)(
    "ends the sessions when single mode is left for %s, and keeps the tokens",
    async (mode) => {
      const single = await deployment.start("single");
      const before = await issueEverything(single, "early");
      for (const headers of Object.values(before)) {
        expect(await statusOf(single, headers)).toBe(200);
      }

      const moved = await deployment.start(mode);
      expect(await statusOf(moved, before.session)).toBe(401);
      expect(await statusOf(moved, before.token)).toBe(200);
      expect(await statusOf(moved, before.agentToken)).toBe(200);
      expect(warned()).toEqual([
        "auth: this server left single mode: ended 1 session(s)",
        expect.stringContaining("auth: 2 token(s) issued before now keep"),
      ]);
    },
  );

  it("keeps them across a restart that does not leave single mode", async () => {
    const before = await issueEverything(
      await deployment.start("single"),
      "early",
    );
    const again = await deployment.start("single");
    for (const headers of Object.values(before)) {
      expect(await statusOf(again, headers)).toBe(200);
    }
    expect(warned()).toEqual([]);
  });
});

describe("which start ends the sessions", () => {
  let router: DbRouter;
  let db: Db;
  let userId: number;

  beforeAll(async () => {
    ({ router } = await makeRouter());
    db = router.system();
    const [row] = await db
      .insert(users)
      .values({ kind: "human", login: "alice", displayName: "Alice" })
      .returning();
    if (!row) throw new Error("user insert returned no row");
    userId = row.id;
  });

  afterAll(() => router.close());

  beforeEach(async () => {
    await db.delete(systemSettings);
  });

  /** Whether a session opened just before a start in `mode` outlives it. */
  async function survives(
    mode: "single" | "oidc" | "forward",
  ): Promise<boolean> {
    const session = await createSession(db, userId);
    await settleAuthMode(db, mode);
    return (await validateSession(db, session.value)) !== null;
  }

  it("every one that leaves single mode, and no other", async () => {
    expect(await survives("oidc")).toBe(true);
    expect(await survives("forward")).toBe(true);
    expect(await survives("single")).toBe(true);
    expect(await survives("single")).toBe(true);
    expect(await survives("oidc")).toBe(false);
    expect(await survives("oidc")).toBe(true);
    expect(await survives("single")).toBe(true);
    expect(await survives("forward")).toBe(false);
  });

  it("none in a database from before starts were recorded", async () => {
    await ensureBuiltinUser(db);
    expect(await survives("oidc")).toBe(true);
    expect(warned()).toEqual([]);
  });
});

const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

/** Only real connections can overlap; PGlite has one. */
describe.skipIf(!PG_URL)("two servers starting at once on postgres", () => {
  let database: TestDatabase;
  let router: DbRouter;

  beforeAll(async () => {
    database = await createTestDatabase(PG_URL as string, "auth_mode");
    ({ router } = await makeRouter("shared", { systemUrl: database.url }));
  });

  afterAll(async () => {
    await router?.close();
    await database?.drop();
  });

  it("the second leaves alone what was issued once the first was up", async () => {
    const db = router.system();
    await settleAuthMode(db, "single");
    const [row] = await db
      .insert(users)
      .values({ kind: "human", login: "alice", displayName: "Alice" })
      .returning();
    if (!row) throw new Error("user insert returned no row");

    let second: Promise<void> | undefined;
    const session = await db.transaction(async (first) => {
      await first.execute(
        sql`select pg_advisory_xact_lock(${AUTH_MODE_LOCK}::bigint)`,
      );
      await first
        .update(systemSettings)
        .set({ value: "oidc" })
        .where(eq(systemSettings.key, "auth_mode"));
      second = settleAuthMode(db, "oidc");
      await waitForBlockedBackend(db);
      return createSession(db, row.id);
    });
    await second;
    expect((await validateSession(db, session.value))?.id).toBe(row.id);
  });
});

async function waitForBlockedBackend(db: Db): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    const { rows } = (await db.execute(
      sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    )) as unknown as { rows: unknown[] };
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("no backend is waiting on a lock");
}

describe("the single mode warning", () => {
  const warningsFor = (...toml: string[]) =>
    authModeWarnings(loadConfig({ tomlSource: toml.join("\n"), env: {} }));

  it("is given in single mode, the default, and in no other", () => {
    const given = [expect.stringContaining('auth.mode is "single"')];
    expect(warningsFor()).toEqual(given);
    expect(warningsFor("[auth]", 'mode = "single"')).toEqual(given);
    expect(warningsFor(FORWARD_TOML)).toEqual([]);
    expect(
      warningsFor(
        "[http]",
        'public_origin = "http://todou.example"',
        OIDC_TOML,
      ),
    ).toEqual([]);
  });
});

describe("todou-server user revoke-credentials", () => {
  let dir: string;

  const run = (...args: string[]) =>
    new Promise<{ code: unknown; stdout: string }>((resolve) => {
      execFile(
        process.execPath,
        [
          "src/index.ts",
          "user",
          "revoke-credentials",
          "--config",
          join(dir, "config.toml"),
          ...args,
        ],
        { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 15_000 },
        (error, stdout) => resolve({ code: error?.code ?? 0, stdout }),
      );
    });

  async function withDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    const { router } = await makeRouter("shared", {
      systemUrl: `pglite://${join(dir, "system")}`,
    });
    try {
      return await fn(router.system());
    } finally {
      await router.close();
    }
  }

  const activeTokens = () =>
    withDb(async (db) =>
      (
        await db
          .select({ name: tokens.name })
          .from(tokens)
          .where(isNull(tokens.revokedAt))
          .orderBy(asc(tokens.id))
      ).map(({ name }) => name),
    );

  beforeAll(async () => {
    dir = testTmpDir("todou-revoke-credentials-");
    writeFileSync(
      join(dir, "config.toml"),
      `[database]\nsystem = "pglite://${join(dir, "system")}"\n[storage]\npath = "${dir}"\n`,
    );
    await withDb(async (db) => {
      const [row] = await db
        .insert(users)
        .values({ kind: "human", login: "alice", displayName: "Alice" })
        .returning();
      if (!row) throw new Error("user insert returned no row");
      const token = (name: string, createdAt: Date, revokedAt?: Date) => ({
        userId: row.id,
        name,
        tokenHash: hashToken(name),
        prefix: `todou_pat_${name}`,
        createdAt,
        revokedAt,
      });
      await db
        .insert(tokens)
        .values([
          token("old", new Date("2026-01-31T00:59:59Z")),
          token("gone", new Date("2026-01-30T00:00:00Z"), new Date()),
          token("new", new Date("2026-01-31T01:00:00Z")),
        ]);
      await createSession(db, row.id);
    });
  });

  it("asks for a scope, and for a time that names its offset", async () => {
    const refused = await Promise.all([
      run(),
      run("--all", "--before", "2026-01-31T01:00:00Z"),
      run("--before", "2026-01-31T01:00:00"),
      run("--before", "yesterday"),
    ]);
    expect(refused.map(({ code }) => code)).toEqual([1, 1, 1, 1]);
    expect(await activeTokens()).toEqual(["old", "new"]);
  });

  it("lists, then ends, what was issued before the time, then the rest", async () => {
    // The same instant as 01:00 UTC, which `new` was issued at.
    const before = ["--before", "2026-01-31T09:00:00+08:00"];
    const listed = await run(...before, "--dry-run");
    expect(listed.code).toBe(0);
    expect(listed.stdout.trim().split("\n")).toEqual([
      "kind   login  created                   last used  name",
      "token  alice  2026-01-31T00:59:59.000Z  never      old (todou_pat_old…)",
      "[dry-run] would end 0 session(s), revoke 1 token(s)",
    ]);
    expect(await activeTokens()).toEqual(["old", "new"]);

    expect((await run(...before)).stdout).toContain(
      "ended 0 session(s), revoked 1 token(s)",
    );
    expect(await activeTokens()).toEqual(["new"]);

    expect((await run("--all")).stdout).toContain(
      "ended 1 session(s), revoked 1 token(s)",
    );
    expect(await activeTokens()).toEqual([]);
  });
});
