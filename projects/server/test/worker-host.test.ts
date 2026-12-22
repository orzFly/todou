import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db/driver.ts";
import { WorkerPgliteClient } from "../src/db/worker-client.ts";
import { countStatements, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * The worker-thread PGlite host (database.projects.workers = true): the
 * full API flow must behave identically to the inline host, including
 * drizzle transactions.
 */
describe("worker-hosted pglite", () => {
  let t: TestApp;
  let cookie: string;
  let workerizedId = 0;
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp("dedicated", { workers: true });
    cookie = await t.login();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("runs the full issue flow through a worker-hosted database", async () => {
    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug: "workerized", name: "Workerized" }),
    });
    expect(created.status).toBe(201);
    workerizedId = ((await json(created)) as { id: number }).id;

    // Transactional path: issue numbering + opened event.
    const issue = await json(
      await t.app.request("/api/projects/workerized/issues", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ title: "born in a worker" }),
      }),
    );
    expect(issue.number).toBe(1);

    const comment = await t.app.request(
      "/api/projects/workerized/issues/1/comments",
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ body: "hello from the other thread" }),
      },
    );
    expect(comment.status).toBe(201);

    const timeline = await json(
      await t.app.request("/api/projects/workerized/issues/1/timeline", {
        headers: { cookie },
      }),
    );
    expect(timeline.items.map((i: { type: string }) => i.type)).toEqual([
      "event",
      "comment",
    ]);

    // Concurrent transactional writes stay consistent.
    const burst = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const res = await t.app.request("/api/projects/workerized/issues", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ title: `burst ${i}` }),
        });
        return json(res);
      }),
    );
    const numbers = burst.map((b: { number: number }) => b.number);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("searches through a worker-hosted database", async () => {
    // The worker builds its own PGlite instance, so it needs pg_trgm linked
    // in separately from the two sites in driver.ts (T-141) — miss it and
    // migration 0010's CREATE EXTENSION fails on this path alone, which is
    // the one the acme deployment runs on.
    const res = await t.app.request(
      `/api/projects/workerized/search?q=${encodeURIComponent("other thread")}`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(200);
    const { items } = await json(res);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("comment");
  });

  it("parallelizes across two project databases (smoke benchmark)", async () => {
    for (const slug of ["bench-a", "bench-b"]) {
      await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name: slug }),
      });
    }
    const start = performance.now();
    await Promise.all(
      ["bench-a", "bench-b"].flatMap((slug) =>
        Array.from({ length: 20 }, (_, i) =>
          t.app.request(`/api/projects/${slug}/issues`, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ title: `bench ${i}` }),
          }),
        ),
      ),
    );
    const elapsed = performance.now() - start;
    // Informational only — no flaky assertions on timing.
    console.info(
      `worker host: 40 issue creations across 2 project dbs in ${elapsed.toFixed(0)}ms`,
    );
    expect(elapsed).toBeGreaterThan(0);
  });

  it("taps statements on a worker-hosted project database", async () => {
    // The tap is installed on the drizzle side while WorkerPgliteClient only
    // swaps out the client, so this guards the day someone gives the worker
    // path a drizzle instance of its own.
    const projectUrl = t.ctx.router.resolveProjectUrl({
      id: workerizedId,
      slug: "workerized",
      database_url: null,
    });
    const log = await countStatements(t, async () => {
      await t.app.request("/api/projects/workerized/issues/1/timeline", {
        headers: { cookie },
      });
    });
    expect(log.byUrl[projectUrl]).toBeGreaterThan(0);
    expect(projectUrl).not.toBe(t.ctx.config.database.system);
  });
});

describe("a database made while the server runs", () => {
  it("leaves nothing of initdb in the worker that keeps it open", async () => {
    const query = vi.spyOn(WorkerPgliteClient.prototype, "query");
    const dir = join(testTmpDir("todou-new-db-"), "db");
    const handle = await openDb(`pglite://${dir}`, { workerHost: true });
    try {
      await handle.query("SELECT 1");
      const host = query.mock.contexts.at(-1) as WorkerPgliteClient;
      const { external_memory } = await host.thread.getHeapStatistics();
      // 25 MB for an existing database, 140 to 190 MB with a dropped initdb.
      expect(external_memory / 2 ** 20).toBeLessThan(64);
    } finally {
      query.mockRestore();
      await handle.close();
    }
  });
});
