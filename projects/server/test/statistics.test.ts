import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "../src/bootstrap.ts";
import { type DbHandle, openDb } from "../src/db/driver.ts";
import { refreshStatistics } from "../src/db/statistics.ts";
import {
  refreshOldStatistics,
  STATISTICS_INTERVAL_MS,
} from "../src/services/housekeeping.ts";

const open: DbHandle[] = [];
afterEach(async () => {
  for (const handle of open.splice(0)) await handle.close();
});

async function database(): Promise<DbHandle> {
  const handle = await openDb("pglite://memory/statistics");
  open.push(handle);
  await handle.query('create table "Odd name" (id integer primary key)');
  await handle.query(
    'insert into "Odd name" select g from generate_series(1, 3000) g',
  );
  return handle;
}

/** How many rows the planner takes the table to have; -1 is never told. */
async function taken(handle: DbHandle): Promise<number> {
  const { rows } = (await handle.query(
    "select reltuples::int as n from pg_class where relname = 'Odd name'",
  )) as { rows: { n: number }[] };
  return rows[0]?.n ?? Number.NaN;
}

describe("refreshStatistics (T-1172)", () => {
  it("tells the planner how large a table is, which PGlite does not", async () => {
    const handle = await database();
    expect(await taken(handle)).toBe(-1);
    await refreshStatistics(handle);
    expect(await taken(handle)).toBe(3000);
  });

  it("leaves PostgreSQL to its own autovacuum", async () => {
    const query = vi.fn();
    await refreshStatistics({ kind: "postgres", query });
    expect(query).not.toHaveBeenCalled();
  });
});

describe("refreshOldStatistics", () => {
  it("runs once a day, the opening of the database being the first time", async () => {
    const handle = await database();
    const ctx = { router: { systemHandle: () => handle } } as AppContext;
    const start = 1_000_000;
    expect(await refreshOldStatistics(ctx, start)).toBe(false);
    expect(
      await refreshOldStatistics(ctx, start + STATISTICS_INTERVAL_MS - 1),
    ).toBe(false);
    expect(await taken(handle)).toBe(-1);
    expect(
      await refreshOldStatistics(ctx, start + STATISTICS_INTERVAL_MS),
    ).toBe(true);
    expect(await taken(handle)).toBe(3000);
    expect(
      await refreshOldStatistics(ctx, start + STATISTICS_INTERVAL_MS + 1),
    ).toBe(false);
  });
});
