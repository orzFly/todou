import { desc, inArray } from "drizzle-orm";
import type { Db } from "../db/driver.ts";
import { refFormats } from "../db/project-schema.ts";

/**
 * The internal reference prefix in force right now: the newest ref_formats
 * row, null (= "#") when there is none.
 *
 * No time comparison, because there is no clock to compare against — the
 * rows are stamped by the project database and the question is asked by the
 * application, so a row stamped δ ahead of the application would otherwise
 * go unnoticed for δ after the switch (T-360).
 *
 * That holds only while no writer stamps a future effective_from, which is
 * what both of them do today: creating a project copies its created_at
 * (`projects.ts`), and switching the format takes the database's own now
 * (`reference-config.ts`). Scheduling a switch for a later instant would
 * break it, and this would have to go back to comparing.
 */
export async function currentRefPrefix(
  db: Db,
  projectId: number,
): Promise<string | null> {
  return (await currentRefPrefixes(db, [projectId])).get(projectId) ?? null;
}

/**
 * The same for several projects of one database, by id. A project that has
 * never named a prefix is absent from the map.
 */
export async function currentRefPrefixes(
  db: Db,
  projectIds: readonly number[],
): Promise<Map<number, string | null>> {
  const rows = await db
    .selectDistinctOn([refFormats.projectId], {
      projectId: refFormats.projectId,
      prefix: refFormats.prefix,
    })
    .from(refFormats)
    .where(inArray(refFormats.projectId, [...projectIds]))
    .orderBy(
      refFormats.projectId,
      desc(refFormats.effectiveFrom),
      desc(refFormats.id),
    );
  return new Map(rows.map((row) => [row.projectId, row.prefix]));
}
