import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbHandle } from "../src/db/driver.ts";
import type { WorkerPgliteClient } from "../src/db/worker-client.ts";
import { testTmpDir } from "./setup.ts";

/**
 * The first database a process creates runs initdb, and later ones copy what
 * it made. Every test loads the modules anew, so each has a first database.
 */
describe("creating a worker-hosted database", () => {
  let openDb: typeof import("../src/db/driver.ts").openDb;
  let initDataDir: typeof import("../src/db/new-data-dir.ts").initDataDir;
  let isInitialized: typeof import("../src/db/new-data-dir.ts").isInitialized;
  /** Every worker that ran a statement. */
  let workers: () => Set<WorkerPgliteClient>;
  const handles: DbHandle[] = [];

  beforeEach(async () => {
    vi.resetModules();
    ({ openDb } = await import("../src/db/driver.ts"));
    ({ initDataDir, isInitialized } = await import(
      "../src/db/new-data-dir.ts"
    ));
    const client = (await import("../src/db/worker-client.ts"))
      .WorkerPgliteClient;
    const query = vi.spyOn(client.prototype, "query");
    workers = () => new Set(query.mock.contexts as WorkerPgliteClient[]);
  });

  afterEach(async () => {
    for (const handle of handles.splice(0)) await handle.close();
    vi.restoreAllMocks();
  });

  const root = () => testTmpDir("todou-new-db-");

  async function open(dir: string): Promise<DbHandle> {
    const handle = await openDb(`pglite://${dir}`, { workerHost: true });
    handles.push(handle);
    await handle.query("SELECT 1");
    return handle;
  }

  it("leaves nothing of initdb in the worker that keeps the first one open", async () => {
    await open(join(root(), "db"));
    const host = [...workers()].at(-1) as WorkerPgliteClient;
    const { external_memory } = await host.thread.getHeapStatistics();
    // 25 MB for an existing database, 140 to 190 MB with a dropped initdb.
    expect(external_memory / 2 ** 20).toBeLessThan(64);
  });

  it("runs initdb once for all of them, and they stay separate", async () => {
    const dir = root();
    const [a, b] = await Promise.all([
      open(join(dir, "a")),
      open(join(dir, "b")),
    ]);
    const c = await open(join(dir, "c"));
    expect(workers().size).toBe(4); // initdb's and the three hosts
    await a.query("CREATE TABLE mine (id int)");
    for (const other of [b, c]) {
      await expect(other.query("SELECT * FROM mine")).rejects.toThrow(
        /does not exist/,
      );
    }
  });

  it("creates the others although the first one failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = root();
    await writeFile(join(dir, "file"), "");
    const broken = initDataDir(join(dir, "file", "db"));
    const fine = initDataDir(join(dir, "fine"));
    await expect(broken).rejects.toThrow();
    await fine;
    expect(isInitialized(join(dir, "fine"))).toBe(true);
  });

  it("starts over on a copy that was cut short", async () => {
    const dir = root();
    const first = join(dir, "first");
    await initDataDir(first);
    const files = (
      await readdir(first, { recursive: true, withFileTypes: true })
    )
      .filter((entry) => entry.isFile())
      .map((entry) => relative(first, join(entry.parentPath, entry.name)));
    // The file that a copy in directory order would write last.
    const last = files.filter((path) => path !== "PG_VERSION").at(-1) as string;

    const second = join(dir, "second");
    await mkdir(join(second, last), { recursive: true });
    await expect(initDataDir(second)).rejects.toThrow(/EISDIR/);
    expect(isInitialized(second)).toBe(false);

    await rm(join(second, last), { recursive: true });
    const handle = await open(second);
    await handle.query("CREATE TABLE t (id int)");
  });
});
