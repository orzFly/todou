import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/**
 * A timestamp rendered at postgres's full microsecond precision. The
 * driver's Dates only hold milliseconds, so cursors and the merge order are
 * built from this text form instead (fixed-width, so lexicographic order is
 * chronological).
 */
export function microIso(at: AnyPgColumn | SQL): SQL<string> {
  return sql<string>`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}
