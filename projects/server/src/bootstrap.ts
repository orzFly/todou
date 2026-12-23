import { and, eq } from "drizzle-orm";
import { findUserByIdentity } from "./auth/provision.ts";
import { type CliDist, loadCliDist } from "./cli-dist.ts";
import { type Config, ConfigError } from "./config.ts";
import type { Db } from "./db/driver.ts";
import { DbRouter, type DbTestHooks } from "./db/router.ts";
import { userIdentities, users } from "./db/system-schema.ts";
import { EventBus } from "./events/bus.ts";
import { WatcherRegistry } from "./events/watchers.ts";
import { settleAuthMode } from "./services/auth-mode.ts";
import type { ImageNetwork } from "./services/external-image/fetch.ts";
import { assignLegacyIdentities } from "./services/identities.ts";
import { FsStorage } from "./storage/fs.ts";
import { S3Storage } from "./storage/s3.ts";
import type { StorageBackend } from "./storage/types.ts";

export const BUILTIN_LOGIN = "user";
// The built-in account is tracked by its (single, builtin) identity, not by
// its login — logins are user-editable and single-mode auth must survive a
// rename. Only single mode looks under this provider, so no forward header
// or oidc `sub` can reach the account (T-627).
export const SINGLE_PROVIDER = "single";
export const BUILTIN_SUBJECT = "builtin";

export type AppContext = {
  config: Config;
  router: DbRouter;
  bus: EventBus;
  /** Live agent watchers declared on the change feed (T-540). */
  watchers: WatcherRegistry;
  storage: StorageBackend;
  /** Loaded once at startup; null unless http.cli_dist_dir is set. */
  cliDist: CliDist | null;
  /**
   * Aborted once when the process is asked to stop. Long-lived responses
   * (SSE) end themselves on this signal so `server.close()` can complete
   * instead of waiting on connections that never finish (T-56).
   */
  shutdown: AbortController;
  /**
   * Injected only by tests. The cross-database move has no transaction to
   * roll back, so the only way to prove its recovery works is to stop it
   * between two steps and let the sweep finish the job.
   *
   * A query tap can only be installed by passing hooks to `bootstrap` — the
   * system handle is built inside `DbRouter.open`, and under the default
   * `shared` placement `#handleForProject` hands that same handle back for
   * every project, so anything assigned to `ctx.testHooks` after bootstrap
   * returns samples nothing at all.
   */
  testHooks?: TestHooks;
};

export type TestHooks = DbTestHooks & {
  afterMoveStep?(step: 1 | 2 | 3 | 4 | 5 | 6): Promise<void>;
  /**
   * The two gaps a competing write can land in (T-666): between a move's
   * plan and the point where it takes the card, and between the trash's
   * checks and its write. Racing real requests cannot pick which side of
   * the gap the competitor commits on; these let a test put it there.
   */
  afterMovePlan?(): Promise<void>;
  beforeTrashWrite?(): Promise<void>;
  /**
   * Between authenticating an instance admin and locking the rows a demotion
   * or a disable writes (T-909): the gap in which another admin can demote
   * or disable this one, which the write must notice under its lock.
   */
  beforeAdminAccountWrite?(): Promise<void>;
  /**
   * The two points in the prefix-mirror protocol (T-511) where a test needs
   * to run something of its own *before* the next write: after the pending
   * mark has committed but before the authoritative history row does, and
   * before the drainer removes a mark. Fault injection does not come through
   * here — `onQuery` already throws from the statement's call site.
   */
  beforeMirrorStep?(step: "history" | "unmark"): Promise<void>;
  /** Stands in for the network the image proxy fetches from (T-1021). */
  imageNetwork?: ImageNetwork;
  /** Shrinks the SSE stream's timers, which are tens of seconds in production. */
  sse?: { heartbeatMs?: number; writeDeadlineMs?: number };
  /** Likewise for the CLI downloads' line and stall limit (T-661). */
  cliDownloads?: {
    queueWaitMs?: number;
    queueMax?: number;
    stallMs?: number;
  };
};

/**
 * The database tier alone — all a shell command has. Reference-grammar inputs
 * are assembled from it, so the offline maintenance commands can reach them
 * without standing up a bus and a storage backend they never touch.
 */
export type DbContext = Pick<AppContext, "router">;

export async function bootstrap(
  config: Config,
  testHooks?: TestHooks,
): Promise<AppContext> {
  const router = await DbRouter.open(config, testHooks);
  await assignLegacyIdentities(router.system(), config);
  await settleAuthMode(router.system(), config.auth.mode);
  if (config.auth.mode === "single") {
    await ensureBuiltinUser(router.system());
  }
  if (
    config.auth.mode === "forward" &&
    config.auth.forward.migrate_legacy_subjects
  ) {
    console.warn(
      "auth.forward.migrate_legacy_subjects is on: until an account is re-keyed, its legacy subject (usually the username) can still claim it — turn this off once everybody has signed in",
    );
  }
  const bus = new EventBus();
  const watchers = new WatcherRegistry(bus);
  const shutdown = new AbortController();
  shutdown.signal.addEventListener("abort", () => watchers.dispose());
  return {
    config,
    router,
    bus,
    watchers,
    storage: await makeStorage(config),
    cliDist: config.http.cli_dist_dir
      ? await loadCliDist(config.http.cli_dist_dir)
      : null,
    shutdown,
    testHooks,
  };
}

export async function makeStorage(config: Config): Promise<StorageBackend> {
  if (config.storage.backend !== "s3") {
    return new FsStorage(config.storage.path);
  }
  if (!config.s3Credentials) {
    // loadConfig resolves credentials whenever backend is s3; reaching this
    // means a hand-built Config skipped it.
    throw new ConfigError("storage.backend is s3 but no credentials resolved");
  }
  const storage = new S3Storage(config.storage.s3, config.s3Credentials);
  await storage.checkBucket();
  console.log(
    `storage: s3 bucket "${config.storage.s3.bucket}" at ${config.storage.s3.endpoint} ` +
      `(credentials from ${config.s3Credentials.source})`,
  );
  return storage;
}

/** Single-user mode signs everyone in as this seeded account. */
export async function ensureBuiltinUser(db: Db): Promise<void> {
  if (await findUserByIdentity(db, SINGLE_PROVIDER, BUILTIN_SUBJECT)) return;

  // Databases seeded before profile editing carry no subject marker —
  // adopt the account by its original login instead of duplicating it.
  const byLogin = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.login, BUILTIN_LOGIN), eq(users.kind, "human")));
  const existing = byLogin[0];
  if (existing) {
    await db.insert(userIdentities).values({
      provider: SINGLE_PROVIDER,
      subject: BUILTIN_SUBJECT,
      userId: existing.id,
    });
    return;
  }

  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(users)
      .values({
        kind: "human",
        login: BUILTIN_LOGIN,
        displayName: "User",
        isInstanceAdmin: true,
      })
      .returning({ id: users.id });
    const row = inserted[0];
    if (!row) throw new Error("builtin user insert returned no row");
    await tx.insert(userIdentities).values({
      provider: SINGLE_PROVIDER,
      subject: BUILTIN_SUBJECT,
      userId: row.id,
    });
  });
}
