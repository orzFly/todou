import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rowsFrom } from "../src/services/calendar.ts";
import {
  addUserWithToken,
  makeTestApp,
  type PlacementMode,
  type TestApp,
} from "./helpers.ts";
import { createTestDatabase, type TestDatabase } from "./postgres-database.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * Concurrent creations by one person against a limit (T-660). PGlite has a
 * single connection, so there the requests queue whether or not the account
 * row is locked, and the default suite cannot tell the lock is there. Skipped
 * unless TODOU_TEST_POSTGRES_URL points at a server, whose role needs
 * CREATEDB: the limit is deployment-wide, so each placement gets a database
 * of its own rather than imposing a limit on every other suite using that URL.
 *
 *   TODOU_TEST_POSTGRES_URL=postgres://postgres:pg@127.0.0.1:54329/postgres \
 *     pnpm --filter @todou/server exec vitest run test/project-creation-postgres.test.ts
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;
const PLACEMENTS: PlacementMode[] = ["shared", "dedicated"];
const RACERS = 5;

describe.skipIf(!PG_URL).each(PLACEMENTS)(
  "a project limit under concurrent creations (%s)",
  (placement) => {
    let database: TestDatabase | undefined;
    let t: TestApp;

    beforeAll(async () => {
      if (!PG_URL) throw new Error("TODOU_TEST_POSTGRES_URL is unset");
      database = await createTestDatabase(PG_URL, "project_creation");
      t = await makeTestApp(placement, { systemUrl: database.url });
    });

    afterAll(async () => {
      await t?.cleanup();
      await database?.drop();
    });

    /** Sessions of this database waiting on a lock right now. */
    const waiting = async (): Promise<number> => {
      const result = await t.ctx.router
        .system()
        .execute(
          sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
      return Number(rowsFrom(result)[0]?.n);
    };

    it("lets exactly one of five through at a limit of one", async () => {
      const admin = await addUserWithToken(t.ctx, "root", {
        instanceAdmin: true,
      });
      const person = await addUserWithToken(t.ctx, "alice");
      const set = await t.app.request("/api/admin/project-creation", {
        method: "PUT",
        headers: { "content-type": "application/json", ...admin.headers },
        body: JSON.stringify({ who: "everyone", per_user_limit: 1 }),
      });
      expect(set.status).toBe(200);

      // The barrier comes from outside the app: firing requests together
      // leaves it to timing whether any of them count before another
      // commits, and a short transaction can win that race every time with
      // the lock removed. Holding inserts into `projects` back parks every
      // creation at its insert, after it has counted: with the lock, one is
      // parked there and the rest wait for it before they count; without,
      // all of them have counted nothing.
      const system = t.ctx.router.system();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let acquired!: () => void;
      const locked = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      const holder = system.transaction(async (tx) => {
        await tx.execute(sql`lock table projects in share mode`);
        acquired();
        await held;
      });
      await locked;

      const racing = Promise.all(
        Array.from({ length: RACERS }, (_, i) =>
          t.app.request("/api/projects", {
            method: "POST",
            headers: { "content-type": "application/json", ...person.headers },
            body: JSON.stringify({ slug: `race-${i}`, name: `race ${i}` }),
          }),
        ),
      );
      try {
        const deadline = Date.now() + 10_000;
        while ((await waiting()) < RACERS) {
          if (Date.now() > deadline) {
            throw new Error("the creations never all reached the barrier");
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      } finally {
        release();
        await holder;
      }
      const results = await racing;

      const statuses = results.map((res) => res.status).sort();
      expect(statuses).toEqual([201, 403, 403, 403, 403]);
      for (const res of results.filter((r) => r.status === 403)) {
        expect((await json(res)).error.code).toBe("project_limit_reached");
      }
    });
  },
);
