import { and, asc, gt, not, sql } from "drizzle-orm";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { attachments } from "../db/project-schema.ts";
import { projects } from "../db/system-schema.ts";
import { EncodedObjectError, NotFoundError } from "../errors.ts";
import { type ProjectRow, routeInfoOf } from "./access.ts";
import { mayBeImage, measureStored } from "./image-dimensions.ts";

const BATCH = 100;
const READERS = 4;

export type BackfillReport = {
  measured: number;
  /**
   * Images whose size could not be read, and those whose object is gone or
   * is stored in a way no later read will undo.
   */
  unreadable: number;
  notImages: number;
  /** Left as they were, for the next start to try again. */
  failed: number;
};

/**
 * Measure the attachments nothing has measured yet: those uploaded before
 * sizes were kept, and direct uploads whose read failed.
 *
 * Every write is conditional on the row still being unmeasured, so a run cut
 * short is finished by the next one and two processes may run it at once.
 *
 * Aborting `signal` ends it after the batch in hand.
 */
export async function backfillDimensions(
  ctx: AppContext,
  signal: AbortSignal,
): Promise<BackfillReport> {
  const report: BackfillReport = {
    measured: 0,
    unreadable: 0,
    notImages: 0,
    failed: 0,
  };
  const byUrl = new Map<string, ProjectRow[]>();
  for (const project of await ctx.router.system().select().from(projects)) {
    const url = ctx.router.resolveProjectUrl(routeInfoOf(project));
    byUrl.set(url, [...(byUrl.get(url) ?? []), project]);
  }
  // One `perDatabase` call each, because a single one would open `max_open`
  // databases side by side while the server is taking its first requests.
  for (const group of byUrl.values()) {
    if (signal.aborted) break;
    try {
      await ctx.router.perDatabase(group, routeInfoOf, (db) =>
        backfillDatabase(ctx, db, signal, report),
      );
    } catch (cause) {
      const slugs = group.map((project) => project.slug).join(", ");
      console.error(`attachment sizes: backfill of ${slugs} failed`, cause);
    }
  }
  return report;
}

async function backfillDatabase(
  ctx: AppContext,
  db: Db,
  signal: AbortSignal,
  report: BackfillReport,
): Promise<void> {
  let after = 0;
  while (!signal.aborted) {
    const rows = await db
      .select({
        id: attachments.id,
        filename: attachments.filename,
        contentType: attachments.contentType,
        size: attachments.size,
        storageKey: attachments.storageKey,
      })
      .from(attachments)
      .where(and(gt(attachments.id, after), not(attachments.measured)))
      .orderBy(asc(attachments.id))
      .limit(BATCH);
    const last = rows.at(-1);
    if (last === undefined) return;
    // Past the rows that fail as well, which stay unmeasured and would
    // otherwise come back in every batch.
    after = last.id;

    const found: Found[] = [];
    const queue = rows.values();
    await Promise.all(
      Array.from({ length: READERS }, async () => {
        for (const row of queue) {
          const result = await measureRow(ctx, row, report);
          if (result !== null) found.push(result);
        }
      }),
    );
    if (found.length > 0) await store(db, found);
  }
}

type Found = { id: number; width: number | null; height: number | null };

async function measureRow(
  ctx: AppContext,
  row: {
    id: number;
    filename: string;
    contentType: string;
    size: number;
    storageKey: string;
  },
  report: BackfillReport,
): Promise<Found | null> {
  const nothing = { id: row.id, width: null, height: null };
  if (!mayBeImage(row.contentType, row.filename)) {
    report.notImages++;
    return nothing;
  }
  try {
    const size = await measureStored(ctx.storage, row.storageKey, row.size);
    if (size !== null) {
      report.measured++;
      return { id: row.id, ...size };
    }
  } catch (cause) {
    if (
      !(cause instanceof NotFoundError || cause instanceof EncodedObjectError)
    ) {
      report.failed++;
      console.error(
        `attachment sizes: ${row.storageKey} (attachment ${row.id}) was not read`,
        cause,
      );
      return null;
    }
  }
  report.unreadable++;
  return nothing;
}

async function store(db: Db, found: Found[]): Promise<void> {
  const values = found.map(
    (f) => sql`(${f.id}::bigint, ${f.width}::integer, ${f.height}::integer)`,
  );
  await db.execute(sql`
    update ${attachments}
    set width = found.width, height = found.height, measured = true
    from (values ${sql.join(values, sql`, `)}) as found(id, width, height)
    where ${attachments.id} = found.id and not ${attachments.measured}
  `);
}

/** The run `serve` starts; it logs instead of rejecting. */
export async function runDimensionBackfill(ctx: AppContext): Promise<void> {
  const { signal } = ctx.shutdown;
  try {
    const report = await backfillDimensions(ctx, signal);
    const rows = Object.values(report).reduce((sum, n) => sum + n, 0);
    if (rows === 0 || signal.aborted) return;
    console.log(
      `attachment sizes: ${report.measured} image(s) measured, ` +
        `${report.unreadable} without a readable size, ` +
        `${report.failed} failed; ${report.notImages} other file(s) skipped`,
    );
  } catch (err) {
    console.error("attachment sizes: backfill failed", err);
  }
}
