import type { Logger } from "drizzle-orm/logger";
import type { Config, ProjectRouteInfo } from "../config.ts";
import {
  type Db,
  type DbHandle,
  type DbTier,
  dbKindOf,
  leasedDb,
  openDb,
} from "./driver.ts";
import { ProjectDatabases } from "./project-databases.ts";
import { refreshStatistics } from "./statistics.ts";

/**
 * Opening a PGlite takes about half a second of one core, or, without workers,
 * of the thread that answers every request. A batch over 39 projects that each
 * had to be opened, on 32 cores: with 8 at a time another project got 180
 * writes through in ten seconds, with 32 at a time it got 33.
 */
const WORKERS_OPENING_AT_ONCE = 8;

export type DbTestHooks = {
  onQuery?(sql: string, params: unknown[], url: string): void;
};

function queryLogger(url: string, hooks?: DbTestHooks): Logger | undefined {
  const onQuery = hooks?.onQuery;
  return onQuery && { logQuery: (sql, params) => onQuery(sql, params, url) };
}

/**
 * Routes queries to the system database and to per-project databases.
 * Handles are cached by RESOLVED URL, so any number of projects whose
 * template resolves to the same target share one connection.
 */
/** One that starts empty with every process, as the tests open them. */
const isMemory = (url: string) => url.startsWith("pglite://memory");

export class DbRouter {
  #config: Config;
  #system: DbHandle;
  #projects: ProjectDatabases;
  /** urls whose project-tier migrations already ran in this process */
  #migrated = new Set<string>();
  /** Databases whose statistics this process has refreshed. */
  #counted = new Set<string>();
  // Kept on the instance rather than resolved into loggers once in open():
  // project handles are opened lazily, so at open() time they do not exist.
  #hooks: DbTestHooks | undefined;

  private constructor(config: Config, system: DbHandle, hooks?: DbTestHooks) {
    this.#config = config;
    this.#system = system;
    this.#hooks = hooks;
    this.#projects = new ProjectDatabases({
      maxOpen: config.database.projects.max_open,
      openAtOnce: config.database.projects.workers
        ? WORKERS_OPENING_AT_ONCE
        : 1,
      open: (url) => this.#openProject(url),
      dbFor: (url, lease) => leasedDb(url, lease, queryLogger(url, hooks)),
      onClose: (url) => this.#migrated.delete(url),
    });
  }

  static async open(config: Config, hooks?: DbTestHooks): Promise<DbRouter> {
    const url = config.database.system;
    // One list, decided before the open, because the driver needs it too:
    // an in-memory PGlite boots from a template pre-migrated to exactly
    // these tiers. Shared placement keeps project-tier tables in the system
    // database, so there the list is both of them.
    const tiers: DbTier[] = !shouldAutoMigrate(config, dbKindOf(url))
      ? []
      : config.database.projects.placement === "shared"
        ? ["system", "project"]
        : ["system"];
    const system = await openDb(url, {
      pool: config.database.pool,
      logger: queryLogger(url, hooks),
      tiers,
    });
    for (const tier of tiers) await system.migrate(tier);
    if (!isMemory(url)) await refreshStatistics(system);
    return new DbRouter(config, system, hooks);
  }

  system(): Db {
    return this.#system.db;
  }

  systemHandle(): DbHandle {
    return this.#system;
  }

  resolveProjectUrl(project: ProjectRouteInfo): string {
    if (project.database_url) return project.database_url;
    if (this.#config.database.projects.placement === "shared") {
      return this.#config.database.system;
    }
    const template = this.#config.projectUrlFor;
    if (!template) {
      throw new Error("dedicated placement requires a compiled url_template");
    }
    return template(project);
  }

  /**
   * Whether this project's rows and the system tier's can sit in one
   * transaction. Not the same question as shared placement: a relocated
   * project carries its own database_url, and that wins above.
   */
  sharesSystemDatabase(project: ProjectRouteInfo): boolean {
    return this.resolveProjectUrl(project) === this.#system.url;
  }

  /**
   * The same question about a project the registry has not minted yet, and
   * so also the question "did every create in this deployment go through
   * the transactional branch". It cannot go through resolveProjectUrl:
   * under dedicated placement the url template reads the project's own id.
   */
  newProjectSharesSystemDatabase(): boolean {
    return this.#config.database.projects.placement === "shared";
  }

  /**
   * The project's database, open. Callers may keep it: a handle evicted
   * meanwhile is reopened by their next statement (see `ProjectDatabases`).
   */
  async forProject(project: ProjectRouteInfo): Promise<Db> {
    const url = this.resolveProjectUrl(project);
    if (url === this.#system.url) return this.#system.db;
    return this.#projects.get(url);
  }

  async #openProject(url: string): Promise<DbHandle> {
    const willMigrate =
      shouldAutoMigrate(this.#config, dbKindOf(url)) &&
      !this.#migrated.has(url);
    const handle = await openDb(url, {
      workerHost: this.#config.database.projects.workers,
      pool: this.#config.database.pool,
      logger: queryLogger(url, this.#hooks),
      tiers: willMigrate ? ["project"] : [],
    });
    if (willMigrate) {
      try {
        await handle.migrate("project");
      } catch (err) {
        // Nobody else will close it, and the next attempt opens the same
        // data directory.
        await handle.close().catch(() => {});
        throw err;
      }
      this.#migrated.add(url);
    }
    // Once a process and not at every open: a handle comes and goes with the
    // number of them that may be open.
    if (!this.#counted.has(url) && !isMemory(url)) {
      this.#counted.add(url);
      await refreshStatistics(handle);
    }
    return handle;
  }

  /**
   * Projects that resolve to one database are one unit of work: they can be
   * read in a single pass, and `forProject` needs opening only once for the
   * whole group (any member resolves to the same url).
   *
   * `route` is a function rather than the caller pre-resolving its rows into
   * `ProjectRouteInfo[]`, for two reasons. `database_url` is optional on that
   * type, so a row whose field is spelled `databaseUrl` is structurally
   * assignable and compiles, while `resolveProjectUrl` reads `undefined` and
   * silently sends a project that was pinned to its own database off to the
   * template's — keeping the conversion at the call site is what keeps the
   * row's real shape in view. And this file cannot call `routeInfoOf` itself:
   * `access.ts` reaches back here through `bootstrap.ts`, and biome's
   * `noImportCycles` is an error outside the web workspace.
   *
   * Group order is the order each group's first member appears in `projects`,
   * and results stay one entry per group, so a caller that sorts the flattened
   * rows on a key with ties still breaks them the same way every time.
   *
   * A throwing callback settles the returned promise, but the other workers
   * are not cancelled — they run out their remaining groups unawaited. A
   * caller that wants to skip a database it cannot open has to catch inside
   * its own callback; there is no all-or-nothing here to lean on.
   */
  async perDatabase<P, R>(
    projects: readonly P[],
    route: (project: P) => ProjectRouteInfo,
    run: (db: Db, group: P[]) => Promise<R>,
  ): Promise<R[]> {
    const groups = new Map<string, { route: ProjectRouteInfo; members: P[] }>();
    for (const project of projects) {
      const info = route(project);
      const url = this.resolveProjectUrl(info);
      const group = groups.get(url);
      if (group) group.members.push(project);
      else groups.set(url, { route: info, members: [project] });
    }
    return inFlight(
      this.#config.database.projects.max_open,
      [...groups.values()].map(
        (group) => () =>
          this.#holding(group.route, (db) => run(db, group.members)),
      ),
    );
  }

  /** The handle stays open for the whole of `run`, so a sweep over many
   *  projects opens each database once. */
  async #holding<R>(
    project: ProjectRouteInfo,
    run: (db: Db) => Promise<R>,
  ): Promise<R> {
    const url = this.resolveProjectUrl(project);
    const body = async () => run(await this.forProject(project));
    return url === this.#system.url ? body() : this.#projects.hold(url, body);
  }

  /**
   * Idempotently make sure the project's target database exists and is
   * migrated (the target may already be provisioned when several projects
   * resolve to the same database). Returns the ready-to-use Db.
   */
  async provision(project: ProjectRouteInfo): Promise<Db> {
    const url = this.resolveProjectUrl(project);
    if (url === this.#system.url) {
      // Shared tier is migrated at open(); nothing to provision.
      return this.#system.db;
    }
    await this.#projects.withHandle(url, async (handle) => {
      if (this.#migrated.has(url)) return;
      await handle.migrate("project");
      this.#migrated.add(url);
    });
    return this.#projects.get(url);
  }

  /** Resolved URLs of all OTHER projects, for exclusive-ownership checks. */
  isUrlShared(url: string, otherProjects: ProjectRouteInfo[]): boolean {
    return otherProjects.some((p) => this.resolveProjectUrl(p) === url);
  }

  /**
   * How many project databases are open. It exceeds `max_open` while more than
   * that are in use, and briefly afterwards.
   */
  openHandleCount(): number {
    return this.#projects.size;
  }

  /**
   * Close a project's database for good, then run `afterwards` before anyone
   * can open that url again. For a project that has been deleted: a `Db` still
   * held on it refuses new statements.
   */
  async closeUrl(url: string, afterwards: () => Promise<void>): Promise<void> {
    await this.#projects.retire(url, afterwards);
  }

  async close(): Promise<void> {
    await this.#projects.close();
    await this.#system.close();
  }
}

/**
 * Run `tasks`, at most `limit` of them in flight, results in input order.
 *
 * The bound is `database.projects.max_open` because that is the router's
 * handle budget, not because safety rests on it: a handle a task body holds
 * is never an eviction candidate, so a burst past the budget costs open
 * connections rather than reopens.
 *
 * One task runs exactly as sequentially as a bare `await` would, which is the
 * whole of `placement=shared` — hence no separate serial path to keep in step
 * with this one.
 */
async function inFlight<T>(
  limit: number,
  tasks: (() => Promise<T>)[],
): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < tasks.length; i = next++) {
      const task = tasks[i];
      if (task === undefined) return;
      out[i] = await task();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, worker),
  );
  return out;
}

function shouldAutoMigrate(config: Config, kind: "pglite" | "postgres") {
  return config.database.auto_migrate ?? kind === "pglite";
}
