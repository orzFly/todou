import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbRouter } from "../src/db/router.ts";
import { makeRouter } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

const driver = vi.hoisted(() => ({
  opens: [] as string[],
  closes: [] as string[],
  closeGates: new Map<string, Promise<void>>(),
  openGates: new Map<string, Promise<void>>(),
  queryGates: new Map<string, Promise<void>>(),
  failingMigrations: new Set<string>(),
  failingCloses: new Set<string>(),
  openingNow: 0,
  openingPeak: 0,
}));

// A fake driver rather than real handles: the eviction policy only reads urls
// and the pin table, the interleaving B3 needs is "B finishes a whole pass
// while A is still parked inside close()", and a file-backed PGlite costs
// ~1.8s per instance to open.
vi.mock("../src/db/driver.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/db/driver.ts")>();
  return {
    ...actual,
    openDb: async (url: string) => {
      driver.opens.push(url);
      // A real open always yields; without this two racing callers would not
      // overlap and the single-flight case below could not fail.
      driver.openingNow += 1;
      driver.openingPeak = Math.max(driver.openingPeak, driver.openingNow);
      await new Promise((resolve) => setTimeout(resolve, 1));
      await driver.openGates.get(url);
      driver.openingNow -= 1;
      let closed = false;
      const query = async () => {
        await driver.queryGates.get(url);
        if (closed) throw new Error("statement on a closed handle");
        return { rows: [] };
      };
      return {
        db: {
          transaction: (run: (tx: unknown) => Promise<unknown>) =>
            run({ execute: query }),
        } as never,
        kind: "pglite" as const,
        url,
        query,
        migrate: async () => {
          if (driver.failingMigrations.delete(url)) throw new Error("no luck");
        },
        close: async () => {
          closed = true;
          driver.closes.push(url);
          await driver.closeGates.get(url);
          if (driver.failingCloses.has(url)) throw new Error("close failed");
        },
      };
    },
  };
});

const openRouters: DbRouter[] = [];

async function open(...args: Parameters<typeof makeRouter>) {
  const made = await makeRouter(...args);
  openRouters.push(made.router);
  return made;
}

beforeEach(() => {
  driver.opens.length = 0;
  driver.closes.length = 0;
  driver.closeGates.clear();
  driver.openGates.clear();
  driver.queryGates.clear();
  driver.failingMigrations.clear();
  driver.failingCloses.clear();
  driver.openingPeak = 0;
});

afterEach(async () => {
  for (const router of openRouters.splice(0)) {
    await router.close();
  }
});

const project = (id: number) => ({ id, slug: `p${id}`, database_url: null });
const routeOf = (p: ReturnType<typeof project>) => p;
const urlOf = (router: DbRouter, id: number) =>
  router.resolveProjectUrl(project(id));

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** A task body that holds its group's handle until `release` is opened. */
function holdVia(router: DbRouter, id: number) {
  const entered = gate();
  const release = gate();
  const task = router.perDatabase([project(id)], routeOf, async () => {
    entered.open();
    await release.wait;
    return id;
  });
  return { entered, release, task };
}

// The fake driver never creates these directories; the templates point into a
// temp dir anyway so that a broken mock writes there and not into the repo.
const perProject = (dir: string) => `pglite://${dir}/p\${project.id}`;

describe("handle eviction", () => {
  it("still trims to max_open, oldest first (regression watchdog)", async () => {
    // Regression watchdog: green on the parent commit too. It only says the
    // rewritten loop did not break plain LRU.
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
    });
    for (const id of [1, 2, 3, 4]) await router.forProject(project(id));
    expect(driver.closes).toEqual([urlOf(router, 1), urlOf(router, 2)]);
    expect(router.openHandleCount()).toBe(2);
  });

  it("skips an in-memory handle without giving up the round", async () => {
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      // compileUrlTemplate is a template literal in a Function body and the
      // TOML quotes it with single quotes, so the expression can only use
      // double quotes.
      urlTemplate: `pglite://\${project.id === 1 ? "memory/evict" : "${dir}/q" + project.id}`,
    });
    for (const id of [1, 2, 3, 4]) await router.forProject(project(id));
    expect(driver.closes).toEqual([urlOf(router, 2)]);
    // Three, not two: an in-memory handle can never be closed, so it holds a
    // budget slot forever. The round gives up that one candidate's slot, not
    // the rest of the scan.
    expect(router.openHandleCount()).toBe(3);
  });

  it("never evicts a pinned handle, a stale one, or one another open just returned", async () => {
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
      // Inline databases open one at a time, and the second pass below runs
      // while the first is still parked.
      workers: true,
    });
    const held = [1, 2, 3, 4].map((id) => holdVia(router, id));
    for (const h of held) await h.entered.wait; // sequential entry pins the LRU order
    // Red on the parent commit as well, but on the fixture's premise (no pins
    // at all), not on the identity check or the candidate window this case
    // guards — those two only go red when the landed implementation is broken.
    expect(router.openHandleCount()).toBe(4); // all pinned: two passes gave up
    held[0]?.release.open();
    held[1]?.release.open();
    await Promise.all([held[0]?.task, held[1]?.task]);

    const holdClose = gate();
    driver.closeGates.set(urlOf(router, 1), holdClose.wait);
    const a = router.forProject(project(5));
    await vi.waitFor(() => expect(driver.closes).toContain(urlOf(router, 1)));
    // A whole second pass runs while A is parked inside close(p1).
    await router.forProject(project(6));
    holdClose.open();
    await expect(a).resolves.toBeDefined();
    expect(driver.closes).toEqual([urlOf(router, 1), urlOf(router, 2)]);
    expect(router.openHandleCount()).toBe(4); // p3/p4 pinned + p5 + p6
    held[2]?.release.open();
    held[3]?.release.open();
    await Promise.all([held[2]?.task, held[3]?.task]);
  });

  it("counts holders per url, and reclaims the excess on the next open", async () => {
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 1,
      urlTemplate: `pglite://${dir}/b\${project.id % 3}`,
    });
    await router.forProject(project(1)); // warm b1 so both holders hit the cache
    // two concurrent requests whose groups resolve to one url — only k < N
    // ever produces this, and a boolean pin set would lose the second holder
    const a = holdVia(router, 1);
    const b = holdVia(router, 4);
    await a.entered.wait;
    await b.entered.wait;
    a.release.open();
    await a.task;
    await router.forProject(project(2)); // b2
    expect(router.openHandleCount()).toBe(2);
    expect(driver.closes).toEqual([]);
    b.release.open();
    await b.task;
    await router.forProject(project(3)); // b0: the excess is collectable now
    expect(router.openHandleCount()).toBe(1);
    expect(driver.closes).toEqual([urlOf(router, 1), urlOf(router, 2)]);
  });

  it("opens a url once when two callers race for it", async () => {
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
    });
    const [a, b] = await Promise.all([
      router.forProject(project(1)),
      router.forProject(project(1)),
    ]);
    expect(a).toBe(b);
    // PGlite does not lock its data directory, so a second instance on the
    // same one opens fine and silently corrupts it; the loser of the `set`
    // race is also dropped from the table and never closed.
    expect(driver.opens.filter((u) => u === urlOf(router, 1))).toHaveLength(1);
  });

  it("opens through the public forProject so the existing spies still fire (regression watchdog)", async () => {
    // Regression watchdog: the contract holds on the parent commit already.
    // It stands in for test/activity-calendar-access.test.ts, whose seven
    // `vi.spyOn(router, "forProject")` rely on the instance property shadowing
    // the prototype method — that file does not reach perDatabase yet, so it
    // cannot catch a pin that opens through the private path instead.
    const dir = testTmpDir("todou-router-evict-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
    });
    const spy = vi.spyOn(router, "forProject");
    await router.perDatabase(
      [project(1), project(2), project(3)],
      routeOf,
      async () => 1,
    );
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

/** Sent at once: a drizzle query on its own only starts when awaited. */
const send = (db: Awaited<ReturnType<DbRouter["forProject"]>>) =>
  db.execute(sql`select 1`).then(() => {});

const opensOf = (url: string) => driver.opens.filter((u) => u === url).length;

describe("a Db its caller keeps", () => {
  async function twoProjects() {
    const dir = testTmpDir("todou-router-lease-");
    const { router } = await open("dedicated", {
      maxOpen: 1,
      urlTemplate: perProject(dir),
      // Otherwise the queue of inline opens hides a missing wait for a close.
      workers: true,
    });
    return { router, url: urlOf(router, 1) };
  }

  it("still works after its database was evicted", async () => {
    const { router, url } = await twoProjects();
    const db = await router.forProject(project(1));
    await router.forProject(project(2));
    expect(driver.closes).toEqual([url]);
    await db.execute(sql`select 1`);
    expect(opensOf(url)).toBe(2);
  });

  it("keeps its database open while a statement runs", async () => {
    const { router, url } = await twoProjects();
    const db = await router.forProject(project(1));
    const running = gate();
    driver.queryGates.set(url, running.wait);
    const statement = send(db);
    await router.forProject(project(2));
    expect(driver.closes).toEqual([]);
    running.open();
    await statement;
  });

  it("keeps its database open between the statements of a transaction", async () => {
    const { router, url } = await twoProjects();
    const db = await router.forProject(project(1));
    const entered = gate();
    const intruder = gate();
    const transaction = db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      entered.open();
      await intruder.wait;
      await tx.execute(sql`select 2`);
    });
    await entered.wait;
    await router.forProject(project(2));
    expect(driver.closes).toEqual([]);
    intruder.open();
    await transaction;
    // The excess is closed without waiting for another open to come along.
    await vi.waitFor(() => expect(driver.closes).toEqual([url]), 5_000);
  });

  it("does not open a url again before its close has finished", async () => {
    const { router, url } = await twoProjects();
    const db = await router.forProject(project(1));
    const closing = gate();
    driver.closeGates.set(url, closing.wait);
    const other = router.forProject(project(2));
    await vi.waitFor(() => expect(driver.closes).toEqual([url]));
    const statement = send(db);
    const reader = router.forProject(project(1));
    // Long enough for an open that did not wait: the fake one takes 1 ms.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opensOf(url)).toBe(1);
    closing.open();
    await Promise.all([other, statement, reader]);
    expect(opensOf(url)).toBe(2);
  });
});

describe("opening", () => {
  it("opens inline databases one at a time", async () => {
    const dir = testTmpDir("todou-router-queue-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
    });
    const ids = [1, 2, 3, 4, 5];
    await Promise.all(ids.map((id) => router.forProject(project(id))));
    expect(driver.openingPeak).toBe(1);
    // Each one found its predecessors idle, so the burst stayed in budget.
    expect(router.openHandleCount()).toBe(2);
  });

  it("does not hold up other projects for a PostgreSQL server that hangs", async () => {
    const { router } = await open("dedicated", {
      maxOpen: 8,
      urlTemplate: `postgres://db.internal/p\${project.id}`,
    });
    const hanging = gate();
    driver.openGates.set(urlOf(router, 1), hanging.wait);
    const stuck = router.forProject(project(1));
    await router.forProject(project(2));
    hanging.open();
    await stuck;
  });

  it("closes a database whose migration failed before opening it again", async () => {
    const dir = testTmpDir("todou-router-migrate-");
    const { router } = await open("dedicated", {
      maxOpen: 2,
      urlTemplate: perProject(dir),
    });
    const url = urlOf(router, 1);
    driver.failingMigrations.add(url);
    await expect(router.forProject(project(1))).rejects.toThrow("no luck");
    expect(driver.closes).toEqual([url]);
    expect(router.openHandleCount()).toBe(0);
    await router.forProject(project(1));
    expect(opensOf(url)).toBe(2);
  });

  it("opens a project although closing another one failed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = testTmpDir("todou-router-close-");
    const { router } = await open("dedicated", {
      maxOpen: 1,
      urlTemplate: perProject(dir),
    });
    await router.forProject(project(1));
    driver.failingCloses.add(urlOf(router, 1));
    await router.forProject(project(2));
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});

describe("closing the database of a deleted project", () => {
  async function oneProject() {
    const dir = testTmpDir("todou-router-retire-");
    const { router } = await open("dedicated", {
      maxOpen: 4,
      urlTemplate: perProject(dir),
    });
    return { router, url: urlOf(router, 1) };
  }

  it("lets a sweep that holds it finish, then refuses the Db", async () => {
    const { router, url } = await oneProject();
    const entered = gate();
    const release = gate();
    const sweep = router.perDatabase([project(1)], routeOf, async (db) => {
      entered.open();
      await release.wait;
      await db.execute(sql`select 1`);
      return db;
    });
    await entered.wait;
    const deleted = router.closeUrl(url, async () => {});
    release.open();
    const [db] = await sweep;
    await deleted;
    expect(driver.closes).toEqual([url]);
    await expect(db?.execute(sql`select 1`)).rejects.toThrow();
    expect(opensOf(url)).toBe(1);
  });

  it("keeps a new project on the same url waiting until the files are gone", async () => {
    const { router, url } = await oneProject();
    await router.forProject(project(1));
    const removing = gate();
    const deleted = router.closeUrl(url, () => removing.wait);
    await vi.waitFor(() => expect(driver.closes).toEqual([url]));
    const successor = router.forProject(project(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opensOf(url)).toBe(1);
    removing.open();
    await deleted;
    await successor;
    expect(opensOf(url)).toBe(2);
  });
});
