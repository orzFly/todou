import { setImmediate as turn } from "node:timers/promises";
import type { DbHandle } from "./driver.ts";

/**
 * Tell the query planner how large the tables are. PostgreSQL finds out by
 * itself as they grow; PGlite has no autovacuum, and there the planner goes on
 * believing what it was told first. It took 96 thousand events for 13 thousand
 * and went over them in nested loops for the activity calendar: a hundred
 * seconds, on the thread that answers every request, in place of one (T-1172).
 *
 * A table at a time, so that requests are answered in between.
 */
export async function refreshStatistics(
  handle: Pick<DbHandle, "kind" | "query">,
): Promise<void> {
  if (handle.kind !== "pglite") return;
  const { rows } = (await handle.query(
    "select format('%I.%I', schemaname, relname) as name from pg_stat_user_tables order by 1",
  )) as { rows: { name: string }[] };
  for (const { name } of rows) {
    await handle.query(`analyze ${name}`);
    await turn();
  }
}
