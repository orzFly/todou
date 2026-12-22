import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeRouter } from "./helpers.ts";
import { createTestDatabase } from "./postgres-database.ts";

// Set TODOU_TEST_POSTGRES_URL to run this against a real server. PGlite has no
// pool: only here does a statement after the eviction meet pg's own refusal,
// "Cannot use a pool after calling end on the pool".
const adminUrl = process.env.TODOU_TEST_POSTGRES_URL;

describe.skipIf(!adminUrl)("evicted postgres project databases", () => {
  it("serve a kept Db again, and evict without waiting for its queries", async () => {
    const first = await createTestDatabase(adminUrl ?? "", "todou_evict");
    const second = await createTestDatabase(adminUrl ?? "", "todou_evict");
    const { router } = await makeRouter("dedicated", { maxOpen: 1 });
    const at = (id: number, url: string) => ({
      id,
      slug: `p${id}`,
      database_url: url,
    });
    try {
      const db = await router.forProject(at(1, first.url));
      await db.transaction(async (tx) => {
        await tx.execute(sql`create table t (id int)`);
        // Resolves while the transaction is open, so it did not queue behind
        // the pool the transaction runs in.
        await router.forProject(at(2, second.url));
        await tx.execute(sql`insert into t values (1)`);
      });
      await router.forProject(at(2, second.url));
      await expect
        .poll(() => router.openHandleCount(), { timeout: 5_000 })
        .toBe(1);
      const stored = await db.select({ id: sql<number>`id` }).from(sql`t`);
      expect(stored).toEqual([{ id: 1 }]);
    } finally {
      await router.close();
      await first.drop();
      await second.drop();
    }
  });
});
