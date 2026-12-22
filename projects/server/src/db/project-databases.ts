import { type Db, type DbHandle, dbKindOf, type Lease } from "./driver.ts";

/**
 * How long a burst may leave more than `max_open` databases open once nothing
 * uses them. Long enough that the statements of one request, milliseconds
 * apart, do not have their database closed and reopened between them.
 */
const TRIM_DELAY_MS = 1_000;

type Entry = {
  readonly url: string;
  /** What callers hold. It outlives any one handle: see `ProjectDatabases`. */
  readonly db: Db;
  /** Statements, transactions and `hold` bodies using the database now. */
  users: number;
  handle: DbHandle | null;
  opening: Promise<DbHandle> | null;
  closing: Promise<void> | null;
  /** Its project is gone, or the server is stopping: never open it again. */
  retired: boolean;
  /** Resolved when `users` reaches zero. */
  waitingForIdle: (() => void)[];
};

export type ProjectDatabasesOptions = {
  maxOpen: number;
  /** How many PGlite databases may be opening at the same time. */
  openAtOnce: number;
  /** Open the database and bring its schema up to date. */
  open: (url: string) => Promise<DbHandle>;
  /** The `Db` callers get, given how it borrows the handle of the moment. */
  dbFor: (url: string, lease: Lease) => Db;
  onClose: (url: string) => void;
};

/**
 * The open project databases, at most `maxOpen` of them kept idle.
 *
 * A caller gets a `Db`, never the handle behind it. Each statement and each
 * transaction borrows the handle for as long as it runs, reopening it when it
 * was closed since. So a database is closed only while nothing uses it, and a
 * `Db` stays usable however long its caller keeps it. A caller that had to
 * announce its use would be one forgotten call away from having its database
 * closed under it, which on inline PGlite stops the whole process: a statement
 * inside a transaction whose instance was closed never returns to the event
 * loop.
 *
 * Entries stay for the life of the process. A second entry for a url would
 * open the same data directory a second time, PGlite does not lock it, and two
 * instances writing one directory leave a database that no longer opens.
 */
export class ProjectDatabases {
  #options: ProjectDatabasesOptions;
  #entries = new Map<string, Entry>();
  /** The entries that are open or opening, least recently used first. */
  #open = new Set<Entry>();
  #trimTimer: NodeJS.Timeout | null = null;
  #openingNow = 0;
  #waitingToOpen: (() => void)[] = [];

  constructor(options: ProjectDatabasesOptions) {
    this.#options = options;
  }

  /** Opened by the time it resolves, so a database that cannot be opened
   *  fails here rather than on the caller's first statement. */
  async get(url: string): Promise<Db> {
    const entry = this.#entry(url);
    await this.#use(entry, async () => {});
    return entry.db;
  }

  /** `run` with the database's current handle. */
  withHandle<R>(
    url: string,
    run: (handle: DbHandle) => Promise<R>,
  ): Promise<R> {
    return this.#use(this.#entry(url), run);
  }

  /**
   * Keep the database open for the whole of `run`, not only during its
   * statements. Correctness does not need it; it saves a body that makes many
   * statements from paying for a reopen between two of them.
   */
  async hold<R>(url: string, run: () => Promise<R>): Promise<R> {
    const entry = this.#entry(url);
    entry.users += 1;
    try {
      return await run();
    } finally {
      this.#release(entry);
    }
  }

  /** Can exceed `maxOpen` while more databases than that are in use. */
  get size(): number {
    return this.#open.size;
  }

  /**
   * Close a url for good, once nothing uses it. A `Db` handed out before
   * refuses statements from then on.
   *
   * `afterwards` runs once the handle is closed, and whoever asks for the url
   * during it waits: a new project may resolve to the url of the one being
   * deleted, and must not open a directory that is about to be removed.
   */
  async retire(url: string, afterwards: () => Promise<void>): Promise<void> {
    const entry = this.#entry(url);
    await this.#drain(entry);
    const done = this.#closeRetired(entry).then(afterwards);
    const successor = this.#newEntry(url);
    successor.closing = done.catch(() => {});
    this.#entries.set(url, successor);
    await done;
  }

  async close(): Promise<void> {
    if (this.#trimTimer) clearTimeout(this.#trimTimer);
    this.#trimTimer = null;
    await Promise.all(
      [...this.#entries.values()].map(async (entry) => {
        await this.#drain(entry);
        await this.#closeRetired(entry);
      }),
    );
  }

  #entry(url: string): Entry {
    let entry = this.#entries.get(url);
    if (!entry) {
      entry = this.#newEntry(url);
      this.#entries.set(url, entry);
    }
    return entry;
  }

  #newEntry(url: string): Entry {
    const lease: Lease = (use) => this.#use(entry, use);
    const entry: Entry = {
      url,
      db: this.#options.dbFor(url, lease),
      users: 0,
      handle: null,
      opening: null,
      closing: null,
      retired: false,
      waitingForIdle: [],
    };
    return entry;
  }

  async #use<R>(
    entry: Entry,
    run: (handle: DbHandle) => Promise<R>,
  ): Promise<R> {
    if (entry.retired) {
      throw new Error("this project database has been closed for good");
    }
    // Counted before the open, so a database is in use from the first moment
    // it exists.
    entry.users += 1;
    try {
      if (this.#open.delete(entry)) this.#open.add(entry);
      return await run(entry.handle ?? (await this.#ready(entry)));
    } finally {
      this.#release(entry);
    }
  }

  #release(entry: Entry): void {
    entry.users -= 1;
    if (entry.users > 0) return;
    for (const resolve of entry.waitingForIdle.splice(0)) resolve();
    if (this.#open.size > this.#options.maxOpen) this.#trimLater();
  }

  #ready(entry: Entry): Promise<DbHandle> {
    entry.opening ??= this.#openEntry(entry).finally(() => {
      entry.opening = null;
    });
    return entry.opening;
  }

  async #openEntry(entry: Entry): Promise<DbHandle> {
    await this.#enterOpening(entry);
    this.#open.add(entry);
    try {
      // Room is made before the open rather than after it, so replacing one
      // database with another does not hold the memory of both.
      await Promise.all([entry.closing, ...this.#trim()]);
      entry.handle = await this.#options.open(entry.url);
      return entry.handle;
    } catch (err) {
      this.#open.delete(entry);
      throw err;
    } finally {
      this.#leaveOpening(entry);
    }
  }

  /**
   * One batch can ask for fifty databases at once. Opened all together, each
   * keeps the others' requests from finishing, so all of them stay open
   * whatever `maxOpen` says, or are closed and reopened between two
   * statements. Opened a few at a time, the first are done with by the time
   * the last need their room.
   *
   * PostgreSQL is left out: opening a pool costs nothing here, and a server
   * that does not answer would hold up every other project's open.
   */
  async #enterOpening(entry: Entry): Promise<void> {
    if (dbKindOf(entry.url) === "postgres") return;
    if (this.#openingNow < this.#options.openAtOnce) {
      this.#openingNow += 1;
      return;
    }
    await new Promise<void>((resolve) => this.#waitingToOpen.push(resolve));
  }

  #leaveOpening(entry: Entry): void {
    if (dbKindOf(entry.url) === "postgres") return;
    // The place goes straight to the next in line, so the count stays.
    const next = this.#waitingToOpen.shift();
    if (next) next();
    else this.#openingNow -= 1;
  }

  /**
   * Close what is idle among the OLDEST `size - maxOpen` entries, rather than
   * scanning on until the size fits: once entries in use keep the table over
   * budget, such a scan reaches the newest end, which holds what concurrent
   * callers just opened and are about to use.
   */
  #trim(): Promise<void>[] {
    const overBudget = this.#open.size - this.#options.maxOpen;
    if (overBudget <= 0) return [];
    return [...this.#open]
      .slice(0, overBudget)
      .filter(
        (entry) =>
          entry.users === 0 &&
          // An in-memory database is its handle: closing it loses the data.
          // Only tests open these.
          !entry.url.startsWith("pglite://memory"),
      )
      .map((entry) => this.#closeHandle(entry));
  }

  #trimLater(): void {
    if (this.#trimTimer) return;
    this.#trimTimer = setTimeout(() => {
      this.#trimTimer = null;
      this.#trim();
    }, TRIM_DELAY_MS);
    this.#trimTimer.unref();
  }

  /** Never rejects: whoever waits for it is opening some other database. */
  async #closeHandle(entry: Entry): Promise<void> {
    const { handle } = entry;
    this.#open.delete(entry);
    if (!handle) return;
    entry.handle = null;
    this.#options.onClose(entry.url);
    const closing = handle.close().catch((err: unknown) => {
      // Without the url, which can carry a password.
      console.error("closing a project database failed", err);
    });
    entry.closing = closing;
    await closing;
    if (entry.closing === closing) entry.closing = null;
  }

  /**
   * Refuses nothing while it waits. What still uses the database may be a
   * `hold` in the middle of a sweep over many projects, and a refusal would
   * fail the whole sweep for one project being deleted.
   */
  async #drain(entry: Entry): Promise<void> {
    while (entry.users > 0) {
      await new Promise<void>((resolve) => entry.waitingForIdle.push(resolve));
    }
    entry.retired = true;
  }

  async #closeRetired(entry: Entry): Promise<void> {
    await entry.closing;
    await this.#closeHandle(entry);
  }
}
