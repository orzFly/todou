import { serve } from "@hono/node-server";
import { resolveVersion } from "@todou/shared/version";
import { Builtins, Cli, Command, Option } from "clipanion";
import { z } from "zod";
import { createApp } from "./app.ts";
import { cookieWarnings } from "./auth/cookies.ts";
import { configuredProviderIds } from "./auth/providers.ts";
import { bootstrap, makeStorage } from "./bootstrap.ts";
import {
  type Config,
  loadConfig,
  readConfigDocument,
  resolveS3Settings,
} from "./config.ts";
import { DbRouter } from "./db/router.ts";
import { projects } from "./db/system-schema.ts";
import { describeTrustedProxies, trustedProxyWarnings } from "./http/proxy.ts";
import { startLoadLog } from "./load.ts";
import { relabelAttachments } from "./services/attachment-relabel.ts";
import { authModeWarnings } from "./services/auth-mode.ts";
import { endCredentials, listLiveCredentials } from "./services/credentials.ts";
import { runDimensionBackfill } from "./services/dimension-backfill.ts";
import {
  runStartupChores,
  startHousekeeping,
} from "./services/housekeeping.ts";
import { assignLegacyIdentities } from "./services/identities.ts";
import { runInsightsUpkeep } from "./services/insights-store/upkeep.ts";
import {
  copyMissing,
  DRAFT_GC_MIN_AGE_HOURS,
  deleteOrphanBlobs,
  enumerateBlobKeys,
  findOrphanBlobs,
  gcPendingUploads,
  reapBlobs,
  reapDraftAttachments,
  UPLOAD_GC_MIN_AGE_HOURS,
} from "./services/storage-admin.ts";
import {
  adoptUser,
  assertProviderId,
  bindIdentity,
  listUsers,
  moveProvider,
  setInstanceAdmin,
  UserAdminError,
  unbindIdentity,
} from "./services/user-admin.ts";
import { FsStorage } from "./storage/fs.ts";
import { S3Storage } from "./storage/s3.ts";

abstract class ConfiguredCommand extends Command {
  configPath = Option.String("--config", {
    description: "Path to todou.toml (default: ./todou.toml)",
  });

  async loadConfig() {
    return loadConfig({ document: await readConfigDocument(this.configPath) });
  }
}

// In-flight requests get this long to finish after a stop signal before
// their connections are severed; clients retry/reconnect (T-26, T-41).
const DRAIN_GRACE_MS = 1_000;
// If shutdown wedges anyway (a stuck database close, an unforeseen open
// handle), exit by force well before systemd's stop timeout escalates to
// SIGKILL — that escalation is a ~90s outage per deploy (T-56).
const FORCED_EXIT_MS = 5_000;

class ServeCommand extends ConfiguredCommand {
  static paths = [["serve"], Command.Default];

  static usage = Command.Usage({
    description: "Start the todou server",
  });

  port = Option.String("--port", {
    description: "Port to listen on (overrides config)",
  });

  async execute(): Promise<number | undefined> {
    const config = await this.loadConfig();
    // Before bootstrap: the line must be out even when a bad database or
    // storage backend kills startup — it is the one diagnostic that does
    // not require logging into the host.
    this.context.stdout.write(`${describeTrustedProxies(config)}\n`);
    for (const line of [
      ...trustedProxyWarnings(config),
      ...cookieWarnings(config),
      ...authModeWarnings(config),
    ]) {
      this.context.stderr.write(`${line}\n`);
    }
    const context = await bootstrap(config);
    const app = createApp(context);
    const port = this.port ? Number(this.port) : config.http.port;

    const server = serve({ fetch: app.fetch, port }, (info) => {
      this.context.stdout.write(`todou server listening on :${info.port} 🥔\n`);
    });
    // Chores first: `startHousekeeping` runs its first tick immediately, and
    // since T-511 that tick repairs the same mirror rows the boot-time
    // re-copy does. Starting the timer first would have the two racing.
    await runStartupChores(context);
    const backfill = runDimensionBackfill(context);
    const insights = runInsightsUpkeep(context);
    const stopHousekeeping = startHousekeeping(context);
    const stopLoadLog = startLoadLog();

    await new Promise<void>((resolve) => {
      const beginShutdown = () => {
        this.context.stdout.write("shutting down…\n");
        stopHousekeeping();
        stopLoadLog();
        // SSE streams end at the app layer (they never finish on their
        // own, and close() waits for every open connection); their clients
        // are told to reconnect — to the restarted process — by the
        // stream ending.
        context.shutdown.abort();
        server.close(() => resolve());
        setTimeout(() => {
          if ("closeAllConnections" in server) server.closeAllConnections();
        }, DRAIN_GRACE_MS).unref();
        setTimeout(() => {
          this.context.stderr.write("shutdown stalled; forcing exit\n");
          process.exit(1);
        }, FORCED_EXIT_MS).unref();
      };
      process.once("SIGINT", beginShutdown);
      process.once("SIGTERM", beginShutdown);
    });
    // Each writes the batch it is on before it stops.
    await Promise.all([backfill, insights]);
    await context.router.close();
    return 0;
  }
}

class MigrateCommand extends ConfiguredCommand {
  static paths = [["migrate"]];

  static usage = Command.Usage({
    description:
      "Apply pending migrations to the system database and every project database",
  });

  async execute(): Promise<number | undefined> {
    const config = await this.loadConfig();
    const router = await DbRouter.open(config);
    try {
      await router.systemHandle().migrate("system");
      if (config.database.projects.placement === "shared") {
        await router.systemHandle().migrate("project");
      }
      const rows = await router
        .system()
        .select({
          id: projects.id,
          slug: projects.slug,
          databaseUrl: projects.databaseUrl,
        })
        .from(projects);
      for (const row of rows) {
        await router.provision({
          id: row.id,
          slug: row.slug,
          database_url: row.databaseUrl,
        });
      }
      this.context.stdout.write(
        `migrations applied (system + ${rows.length} project(s))\n`,
      );
      return 0;
    } finally {
      await router.close();
    }
  }
}

class StorageMigrateCommand extends ConfiguredCommand {
  static paths = [["storage", "migrate"]];

  static usage = Command.Usage({
    description:
      "Copy attachment and avatar blobs between the fs and s3 backends",
    details:
      "Copies every blob the databases know about (avatars + all project " +
      "attachments) to the target backend. Idempotent: keys whose target " +
      "size already matches are skipped, so an interrupted run can simply " +
      "be re-run. The source is never deleted; rolling back is running " +
      "the copy in the other direction and flipping storage.backend.",
  });

  to = Option.String("--to", {
    required: true,
    description: 'Target backend: "s3" (fs → s3) or "fs" (s3 → fs)',
  });

  dryRun = Option.Boolean("--dry-run", false, {
    description: "List what would be copied without writing",
  });

  async execute(): Promise<number | undefined> {
    if (this.to !== "s3" && this.to !== "fs") {
      this.context.stderr.write('--to must be "s3" or "fs"\n');
      return 1;
    }
    const config = await this.loadConfig();
    const fsEnd = new FsStorage(config.storage.path);
    // Resolve the s3 end regardless of which backend currently serves.
    const credentials = config.s3Credentials ?? resolveS3Settings(config);
    const s3End = new S3Storage(config.storage.s3, credentials);
    await s3End.checkBucket();
    const [src, dst] =
      this.to === "s3" ? [fsEnd, s3End] : ([s3End, fsEnd] as const);

    const router = await DbRouter.open(config);
    try {
      const keys = await enumerateBlobKeys(router);
      const report = await copyMissing(src, dst, keys, {
        dryRun: this.dryRun,
        log: (line) => this.context.stdout.write(`${line}\n`),
      });
      this.context.stdout.write(
        `${this.dryRun ? "[dry-run] " : ""}--to ${this.to}: ` +
          `${report.copied} copied, ${report.skipped} skipped, ` +
          `${report.failed} failed (${keys.length} total)\n`,
      );
      return report.failed > 0 ? 1 : 0;
    } finally {
      await router.close();
    }
  }
}

class StorageGcCommand extends ConfiguredCommand {
  static paths = [["storage", "gc"]];

  static usage = Command.Usage({
    description:
      "Reap expired direct uploads, unsent draft attachments, and files of deleted projects",
    details:
      "Three passes, all driven entirely by the database — the bucket is " +
      "never listed. On the s3 backend, walks pending_uploads rows past " +
      "expiry (plus --min-age hours of margin), deletes the orphaned " +
      "objects of uncompleted rows, and drops the rows. On every backend, " +
      "deletes draft attachments older than --draft-min-age hours: files " +
      "an editor uploaded for a comment or body that was never sent. Last, " +
      "deletes the files deleted projects left listed for later: ones " +
      "whose delete failed, and upload keys whose ticket has run out.",
  });

  dryRun = Option.Boolean("--dry-run", false, {
    description: "List what would be reaped without deleting",
  });

  minAge = Option.String("--min-age", String(UPLOAD_GC_MIN_AGE_HOURS), {
    description: `Hours past expiry before a direct upload is reaped (default ${UPLOAD_GC_MIN_AGE_HOURS})`,
  });

  draftMinAge = Option.String(
    "--draft-min-age",
    String(DRAFT_GC_MIN_AGE_HOURS),
    {
      description:
        `Hours after its upload before a draft is deleted (default ${DRAFT_GC_MIN_AGE_HOURS}); ` +
        "with fewer, a comment still waiting in somebody's browser loses its files",
    },
  );

  async execute(): Promise<number | undefined> {
    const minAgeHours = Number(this.minAge);
    const draftMinAgeHours = Number(this.draftMinAge);
    for (const [flag, hours] of [
      ["--min-age", minAgeHours],
      ["--draft-min-age", draftMinAgeHours],
    ] as const) {
      if (Number.isFinite(hours) && hours >= 0) continue;
      this.context.stderr.write(`${flag} must be a non-negative number\n`);
      return 1;
    }
    const config = await this.loadConfig();
    const storage = await makeStorage(config);
    const router = await DbRouter.open(config);
    const log = (line: string) => this.context.stdout.write(`${line}\n`);
    try {
      let failed = 0;
      if (storage instanceof S3Storage) {
        const report = await gcPendingUploads(router, storage, {
          dryRun: this.dryRun,
          minAgeHours,
          log,
        });
        this.context.stdout.write(
          this.dryRun
            ? `[dry-run] would reap ${report.wouldDelete} pending upload(s)\n`
            : `reaped ${report.droppedRows} pending upload(s), ` +
                `deleted ${report.deletedObjects} orphan object(s)\n`,
        );
        failed += report.failedProjects;
      } else {
        this.context.stdout.write(
          "storage.backend is not s3; no direct uploads to gc\n",
        );
      }
      const drafts = await reapDraftAttachments(router, storage, {
        dryRun: this.dryRun,
        minAgeHours: draftMinAgeHours,
        log,
      });
      this.context.stdout.write(
        this.dryRun
          ? `[dry-run] would delete ${drafts.wouldDelete} draft attachment(s)\n`
          : `deleted ${drafts.deletedRows} draft attachment(s)\n`,
      );
      failed += drafts.failedProjects;
      // Deadlines are written on the rows, so neither age applies.
      const left = await reapBlobs(router, storage, {
        dryRun: this.dryRun,
        log,
      });
      this.context.stdout.write(
        this.dryRun
          ? `[dry-run] would delete ${left.wouldDelete} object(s) left by deleted projects\n`
          : `deleted ${left.deletedObjects} object(s) left by deleted projects\n`,
      );
      failed += left.failed;
      if (failed > 0) {
        this.context.stderr.write(
          `${failed} pass(es) failed; see FAIL lines above\n`,
        );
        return 1;
      }
      return 0;
    } finally {
      await router.close();
    }
  }
}

class StorageOrphansCommand extends ConfiguredCommand {
  static paths = [["storage", "orphans"]];

  static usage = Command.Usage({
    description:
      "Find stored files no database names, and optionally delete them",
    details:
      "Lists the whole bucket (or fs root) — cost grows with its size, which " +
      "is why nothing runs this on a schedule. Reports objects whose key has " +
      "the shape this server mints, that are older than --min-age hours, and " +
      "that no avatar, icon, attachment, direct upload or pending deletion " +
      "names: typically files of projects deleted before deletion cleaned up " +
      "after itself. Without --delete nothing is removed. Exits 1 if any " +
      "project database cannot be read; nothing is deleted then.",
  });

  delete = Option.Boolean("--delete", false, {
    description: "Delete the orphans found, after checking the databases again",
  });

  minAge = Option.String("--min-age", "24", {
    description: "Hours an object must have existed to count as an orphan",
  });

  async execute(): Promise<number | undefined> {
    const minAgeHours = Number(this.minAge);
    if (!Number.isFinite(minAgeHours) || minAgeHours < 0) {
      this.context.stderr.write("--min-age must be a non-negative number\n");
      return 1;
    }
    const config = await this.loadConfig();
    const storage = await makeStorage(config);
    const router = await DbRouter.open(config);
    const out = (line: string) => this.context.stdout.write(`${line}\n`);
    try {
      const orphans = await findOrphanBlobs(router, storage, { minAgeHours });
      let bytes = 0;
      for (const o of orphans) {
        bytes += o.size;
        out(`${o.key}\t${o.size}\t${o.modifiedAt.toISOString()}`);
      }
      out(`${orphans.length} orphan object(s), ${bytes} byte(s)`);
      if (!this.delete) return 0;
      const report = await deleteOrphanBlobs(router, storage, orphans, {
        log: out,
      });
      out(
        `deleted ${report.deleted}, kept ${report.skipped} named since, ` +
          `${report.failed} failed`,
      );
      return report.failed > 0 ? 1 : 0;
    } catch (cause) {
      this.context.stderr.write(`storage orphans: ${String(cause)}\n`);
      return 1;
    } finally {
      await router.close();
    }
  }
}

class AttachmentsRelabelCommand extends ConfiguredCommand {
  static paths = [["attachments", "relabel"]];

  static usage = Command.Usage({
    description:
      "Update attachment link text left behind by the filename migration",
    details:
      "Migration 0013 made attachment filenames unique within a card, which " +
      "renamed some existing files. Nothing broke — an attachment URL " +
      "addresses the attachment by id and the last segment is decoration — " +
      "but a body that spelled out the old name still shows it. This walks " +
      "every issue body, comment and spec file and updates link text that " +
      "is character-for-character the old filename, along with the last " +
      "segment of the destination and of a link text that is itself the " +
      "attachment's URL; captions the author wrote themselves are left " +
      "alone. " +
      "Rewritten bodies and comments record a revision holding the original " +
      "text. Idempotent: a second run finds nothing, so a real run after a " +
      "--dry-run is safe.",
  });

  dryRun = Option.Boolean("--dry-run", false, {
    description: "Report what would be relabelled and change nothing",
  });

  project = Option.String("--project", {
    description: "Limit the walk to one project slug",
  });

  async execute(): Promise<number | undefined> {
    const config = await this.loadConfig();
    const router = await DbRouter.open(config);
    try {
      const report = await relabelAttachments(
        { router },
        {
          dryRun: this.dryRun,
          ...(this.project === undefined ? {} : { slug: this.project }),
          log: (line) => this.context.stdout.write(`${line}\n`),
        },
      );
      this.context.stdout.write(
        `${this.dryRun ? "[dry-run] would relabel" : "relabelled"} ` +
          `${report.links} link(s) in ${report.segments} segment(s) across ` +
          `${report.projects} project(s); ${report.skipped} link(s) skipped\n`,
      );
      return 0;
    } finally {
      await router.close();
    }
  }
}

// The `user` command group is shell-only: moving history onto an IdP identity
// is an operator act, never something an asserted username may trigger
// (T-86). On PGlite deployments stop the server first — the data directory is
// single-process.
abstract class UserAdminCommand extends ConfiguredCommand {
  async withSystemDb(
    fn: (
      db: ReturnType<DbRouter["system"]>,
      config: Config,
    ) => Promise<number | undefined>,
  ): Promise<number | undefined> {
    const config = await this.loadConfig();
    const router = await DbRouter.open(config);
    try {
      // As at server start, so the commands see legacy sign-ins where the
      // server will. Its log lines go to stderr, clear of the output.
      await assignLegacyIdentities(router.system(), config);
      return await fn(router.system(), config);
    } catch (error) {
      if (error instanceof UserAdminError) {
        this.context.stderr.write(`${error.message}\n`);
        return 1;
      }
      throw error;
    } finally {
      await router.close();
    }
  }
}

class UserListCommand extends UserAdminCommand {
  static paths = [["user", "list"]];

  static usage = Command.Usage({
    description: "List accounts with their sign-ins (provider:subject)",
  });

  async execute(): Promise<number | undefined> {
    return this.withSystemDb(async (db) => {
      const rows = await listUsers(db);
      const header = [
        "id",
        "kind",
        "login",
        "identities",
        "admin",
        "deactivated",
        "created",
      ];
      const table = [
        header,
        ...rows.map((u) => [
          String(u.id),
          u.kind,
          u.login,
          u.identities.map((i) => `${i.provider}:${i.subject}`).join(", "),
          u.isInstanceAdmin ? "yes" : "",
          u.disabledAt ? "yes" : "",
          u.createdAt.toISOString(),
        ]),
      ];
      writeTable(this.context.stdout, table);
      return 0;
    });
  }
}

function writeTable(stdout: NodeJS.WritableStream, table: string[][]): void {
  const widths = (table[0] ?? []).map((_, i) =>
    table.reduce((w, r) => Math.max(w, (r[i] ?? "").length), 0),
  );
  for (const row of table) {
    const line = row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ");
    stdout.write(`${line.trimEnd()}\n`);
  }
}

class UserBindSubjectCommand extends UserAdminCommand {
  static paths = [["user", "bind-subject"]];

  static usage = Command.Usage({
    description: "Bind (or clear) an account's subject under one provider",
    details:
      "The low-level repair tool: provisioning matches accounts by provider " +
      "and subject alone, and this writes that binding directly. --provider " +
      "defaults to the only one there is: forward in forward mode, single in " +
      "single mode, the oidc provider when exactly one is configured. " +
      "Refuses to replace the account's binding under that provider or " +
      "displace another account's without --force. PGlite deployments must " +
      "stop the server first.",
  });

  login = Option.String();

  subject = Option.String("--subject", {
    description: "Subject value to bind (IdP `sub`, or the forward username)",
  });

  clear = Option.Boolean("--clear", false, {
    description: "Remove the binding instead of setting one",
  });

  provider = Option.String("--provider", {
    description: "Provider id: an oidc provider's, forward, or single",
  });

  force = Option.Boolean("--force", false, {
    description: "Replace an existing binding / move the value off its holder",
  });

  async execute(): Promise<number | undefined> {
    if (this.clear === (this.subject !== undefined)) {
      this.context.stderr.write(
        "pass exactly one of --subject <value> or --clear\n",
      );
      return 1;
    }
    return this.withSystemDb(async (db, config) => {
      const provider = this.resolveProvider(config);
      if (provider === null) return 1;
      if (this.subject === undefined) {
        const result = await unbindIdentity(db, {
          login: this.login,
          provider,
        });
        this.context.stdout.write(
          `"${result.user.login}" ${provider} subject → (none)\n`,
        );
        return 0;
      }
      const result = await bindIdentity(db, {
        login: this.login,
        provider,
        subject: this.subject,
        replace: this.force,
        move: this.force,
      });
      if (result.displaced) {
        this.context.stdout.write(
          `"${result.displaced.login}" unbound (subject moved away)\n`,
        );
      }
      this.context.stdout.write(
        `"${result.user.login}" ${provider} subject → ${result.identity.subject}\n`,
      );
      return 0;
    });
  }

  /** null once it has told the operator what to pass instead. */
  private resolveProvider(config: Config): string | null {
    if (this.provider !== undefined) {
      assertProviderId(this.provider);
      noteUnconfigured(this.context.stderr, config, this.provider);
      return this.provider;
    }
    const configured = configuredProviderIds(config);
    const [only, ...others] = configured;
    if (only !== undefined && others.length === 0) return only;
    this.context.stderr.write(
      `pass --provider: this server has ${configured.length} oidc providers (${configured.join(", ")})\n`,
    );
    return null;
  }
}

/** Binding under a provider the config does not name is allowed — it may be
 *  about to be added — but is worth a word in case it is a typo. */
function noteUnconfigured(
  stderr: NodeJS.WritableStream,
  config: Config,
  provider: string,
): void {
  if (!configuredProviderIds(config).includes(provider)) {
    stderr.write(
      `note: provider "${provider}" is not configured on this server\n`,
    );
  }
}

class UserMoveProviderCommand extends UserAdminCommand {
  static paths = [["user", "move-provider"]];

  static usage = Command.Usage({
    description: "Re-file every sign-in under one provider as another",
    details:
      "For a provider id that changed in the config, sign-ins from before " +
      "the upgrade to provider-keyed sign-ins that the server could not " +
      "attribute (--from legacy), or a switch between forward and native " +
      "oidc against one IdP. All or nothing: when any account would end up " +
      "with two sign-ins under --to, or a subject is already there, nothing " +
      "moves. PGlite deployments must stop the server first.",
  });

  from = Option.String("--from", {
    required: true,
    description: "Provider id the sign-ins are under now (legacy allowed)",
  });

  to = Option.String("--to", {
    required: true,
    description: "Provider id to file them under",
  });

  async execute(): Promise<number | undefined> {
    return this.withSystemDb(async (db, config) => {
      assertProviderId(this.from, { allowLegacy: true });
      assertProviderId(this.to);
      noteUnconfigured(this.context.stderr, config, this.to);
      const result = await moveProvider(db, { from: this.from, to: this.to });
      this.context.stdout.write(
        `moved ${result.moved} sign-in(s) from ${this.from} to ${this.to}\n`,
      );
      return 0;
    });
  }
}

class UserAdoptCommand extends UserAdminCommand {
  static paths = [["user", "adopt"]];

  static usage = Command.Usage({
    description:
      "Move a JIT-created account's sign-ins onto an existing account",
    details:
      "The single → oidc/forward migration step: sign in once (provisioning " +
      "creates a fresh account for your IdP identity), then adopt it into " +
      "the account that holds your history. --into receives all of " +
      "--from's sign-ins and its login (--keep-login keeps its current " +
      "login) and keeps its own, the single-mode one included; --from is " +
      "renamed <login>-retired-<id> and deactivated, never deleted. PGlite " +
      "deployments must stop the server first.",
  });

  into = Option.String("--into", {
    required: true,
    description: "Login of the account that keeps the history",
  });

  from = Option.String("--from", {
    required: true,
    description: "Login of the freshly created account to absorb",
  });

  keepLogin = Option.Boolean("--keep-login", false, {
    description: "Keep --into's current login instead of taking --from's",
  });

  force = Option.Boolean("--force", false, {
    description: "Replace --into's sign-ins under the providers --from brings",
  });

  async execute(): Promise<number | undefined> {
    return this.withSystemDb(async (db) => {
      const result = await adoptUser(db, {
        into: this.into,
        from: this.from,
        keepLogin: this.keepLogin,
        force: this.force,
      });
      const carried = result.into.identities
        .map((i) => `${i.provider}:${i.subject}`)
        .join(", ");
      this.context.stdout.write(
        `"${result.into.login}" now carries ${carried}\n` +
          `"${result.retired.login}" retired and deactivated\n`,
      );
      return 0;
    });
  }
}

abstract class UserAdminBitCommand extends UserAdminCommand {
  abstract readonly admin: boolean;

  login = Option.String();

  async execute(): Promise<number | undefined> {
    return this.withSystemDb(async (db) => {
      const result = await setInstanceAdmin(db, this.login, this.admin);
      const outcome = this.admin
        ? result.changed
          ? "is now an instance admin"
          : "is already an instance admin"
        : result.changed
          ? "is no longer an instance admin"
          : "was not an instance admin";
      this.context.stdout.write(`"${result.user.login}" ${outcome}\n`);
      if (result.admins === 0) {
        this.context.stdout.write(
          "no instance admin remains — `todou-server user promote <login>` restores one\n",
        );
      }
      return 0;
    });
  }
}

class UserPromoteCommand extends UserAdminBitCommand {
  static paths = [["user", "promote"]];

  static usage = Command.Usage({
    description: "Make an account an instance admin",
    details:
      "An instance admin is implicitly admin of every project, private ones " +
      "included, and can manage every agent. Takes effect on the account's " +
      "next request. PGlite deployments must stop the server first.",
  });

  readonly admin = true;
}

class UserDemoteCommand extends UserAdminBitCommand {
  static paths = [["user", "demote"]];

  static usage = Command.Usage({
    description: "Revoke an account's instance-admin status",
    details:
      "Project memberships the account holds in its own right are kept. " +
      "Takes effect on the account's next request. PGlite deployments must " +
      "stop the server first.",
  });

  readonly admin = false;
}

/** A time without an offset would be read in whatever zone the shell is in. */
const Instant = z.iso.datetime({ offset: true });

class UserRevokeCredentialsCommand extends UserAdminCommand {
  static paths = [["user", "revoke-credentials"]];

  static usage = Command.Usage({
    description: "End sessions and revoke tokens, everybody's at once",
    details:
      "Signs out every browser and revokes every token, agents' included: " +
      "either all of them (--all) or those issued before a time (--before). " +
      "A rotated token counts from when it was first issued. Accounts stay " +
      "as they are: people sign in again, and CLI logins and agent tokens " +
      "have to be issued again. --dry-run only lists what would end. " +
      "PGlite deployments must stop the server first.",
  });

  before = Option.String("--before", {
    description:
      "Only what was issued before this time, e.g. 2026-01-31T09:00:00Z",
  });

  all = Option.Boolean("--all", false, {
    description: "Everything, whenever it was issued",
  });

  dryRun = Option.Boolean("--dry-run", false, {
    description: "List what would end without ending it",
  });

  async execute(): Promise<number | undefined> {
    if (this.all === (this.before !== undefined)) {
      this.context.stderr.write(
        "pass exactly one of --before <time> or --all\n",
      );
      return 1;
    }
    if (this.before !== undefined && !Instant.safeParse(this.before).success) {
      this.context.stderr.write(
        "--before takes a time with its offset, such as 2026-01-31T09:00:00Z or 2026-01-31T17:00:00+08:00\n",
      );
      return 1;
    }
    const before = this.before === undefined ? null : new Date(this.before);
    return this.withSystemDb(async (db) => {
      const { sessions, tokens } = this.dryRun
        ? await listLiveCredentials(db, before)
        : await endCredentials(db, before);
      if (sessions.length + tokens.length > 0) {
        writeTable(this.context.stdout, [
          ["kind", "login", "created", "last used", "name"],
          ...sessions.map((s) => [
            "session",
            s.login,
            s.createdAt.toISOString(),
            "",
            "",
          ]),
          ...tokens.map((t) => [
            "token",
            t.login,
            t.createdAt.toISOString(),
            t.lastUsedAt?.toISOString() ?? "never",
            `${t.name} (${t.prefix}…)`,
          ]),
        ]);
      }
      this.context.stdout.write(
        `${this.dryRun ? "[dry-run] would end" : "ended"} ${sessions.length} session(s), ` +
          `${this.dryRun ? "revoke" : "revoked"} ${tokens.length} token(s)\n`,
      );
      return 0;
    });
  }
}

const cli = new Cli({
  binaryLabel: "todou server",
  binaryName: "todou-server",
  binaryVersion: await resolveVersion(),
});

cli.register(ServeCommand);
cli.register(MigrateCommand);
cli.register(StorageMigrateCommand);
cli.register(StorageGcCommand);
cli.register(StorageOrphansCommand);
cli.register(AttachmentsRelabelCommand);
cli.register(UserListCommand);
cli.register(UserBindSubjectCommand);
cli.register(UserAdoptCommand);
cli.register(UserMoveProviderCommand);
cli.register(UserPromoteCommand);
cli.register(UserDemoteCommand);
cli.register(UserRevokeCredentialsCommand);
cli.register(Builtins.HelpCommand);
cli.register(Builtins.VersionCommand);
cli.runExit(process.argv.slice(2));
