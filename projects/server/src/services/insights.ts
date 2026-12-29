import type {
  BurnQuery,
  BurnResponse,
  CoverageReason,
  Settings,
} from "@todou/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  insightsSettings,
  issueHistories,
  issues,
  projectMeta,
  type StoredPoint,
  statuses,
} from "../db/project-schema.ts";
import { DomainError } from "../errors.ts";
import { type ProjectRow, requireCapability, routeInfoOf } from "./access.ts";
import {
  calendarProvider,
  dateValue,
  localDateBoundary,
  rowsFrom,
  validatedTimezone,
} from "./calendar.ts";
import { aggregateInsights } from "./insights/aggregate.ts";
import { buildBuckets } from "./insights/buckets.ts";
import { insightsSettingsResponse } from "./insights-settings.ts";
import { readPoints } from "./insights-store/points.ts";
import { turnsOf } from "./insights-store/turns.ts";
import { ensureFilled } from "./insights-store/upkeep.ts";
import { live } from "./trash.ts";

function validation(message: string, details?: unknown): DomainError {
  return new DomainError(400, "validation_failed", message, details);
}

function isLocalDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

async function resolveRange(
  db: Db,
  query: BurnQuery,
): Promise<{ from: Date; to: Date; timezone: string }> {
  const timezone = await validatedTimezone(db, query.tz);
  const dates = isLocalDate(query.from);
  const from = dates
    ? await localDateBoundary(db, query.from, timezone)
    : new Date(query.from);
  const to = dates
    ? await localDateBoundary(db, query.to, timezone)
    : new Date(query.to);
  if (to <= from) throw validation("to must resolve later than from");
  return { from, to, timezone };
}

type Snapshot = {
  asOf: Date;
  projectCreatedAt: Date;
  settings: Settings;
  statusRows: Array<typeof statuses.$inferSelect>;
  cards: Array<ReturnType<typeof readPoints>>;
};

/** Per-call scheduling seam; never shared between requests or app instances. */
export type InsightsReadHooks = {
  readonly afterFirstRead?: () => Promise<void>;
};

async function readSnapshot(
  db: Db,
  projectId: number,
  hooks?: InsightsReadHooks,
): Promise<Snapshot> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"),
    );
    const nowRows = rowsFrom(await tx.execute(sql`select now() as as_of`));
    const statusRows = await tx
      .select()
      .from(statuses)
      .where(eq(statuses.projectId, projectId))
      .orderBy(asc(statuses.position), asc(statuses.id));
    // Pause after the first data read so another connection can commit before
    // settings, issues and events are read. One request must not mix versions.
    await hooks?.afterFirstRead?.();
    const savedRows = await tx
      .select()
      .from(insightsSettings)
      .where(eq(insightsSettings.projectId, projectId));
    const metaRows = await tx
      .select({ createdAt: projectMeta.createdAt })
      .from(projectMeta)
      .where(eq(projectMeta.projectId, projectId));
    // All of them as one value: on PGlite a row costs more to hand over than
    // to read.
    const [stored] = rowsFrom(
      await tx.execute(sql`
      select coalesce(json_agg(json_build_array(${issues.id}, ${issueHistories.points})), '[]')::text as cards
      from ${issues} left join ${issueHistories} on ${issueHistories.issueId} = ${issues.id}
      where ${and(eq(issues.projectId, projectId), live)}
    `),
    );
    const cards = JSON.parse(String(stored?.cards)) as Array<
      [issueId: number, points: StoredPoint[] | null]
    >;
    const meta = metaRows[0];
    if (!meta) throw new Error("project metadata is missing");
    return {
      asOf: dateValue(nowRows[0], "as_of"),
      projectCreatedAt: meta.createdAt,
      settings: insightsSettingsResponse(statusRows, savedRows[0]),
      statusRows,
      cards: cards.map(([issueId, points]) =>
        readPoints(issueId, points ?? []),
      ),
    };
  });
}

export async function getInsightsBurn(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  query: BurnQuery,
  hooks?: InsightsReadHooks,
): Promise<BurnResponse> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "insights.read",
  );
  await ensureFilled(ctx, project);
  // The same for whoever may ask, so those waiting for one are given one.
  return turnsOf(ctx).take(
    actor.id,
    () => burn(ctx, project, query, hooks),
    hooks === undefined ? JSON.stringify([project.id, query]) : undefined,
  );
}

async function burn(
  ctx: AppContext,
  project: ProjectRow,
  query: BurnQuery,
  hooks?: InsightsReadHooks,
): Promise<BurnResponse> {
  const db = await ctx.router.forProject(routeInfoOf(project));
  const range = await resolveRange(db, query);
  const snapshot = await readSnapshot(db, project.id, hooks);
  const bucketPlan = await buildBuckets({
    ...range,
    asOf: snapshot.asOf,
    grain: query.grain,
    calendar: calendarProvider(db),
  });
  const aggregation = aggregateInsights({
    statuses: snapshot.settings.roles,
    issues: snapshot.cards,
    buckets: bucketPlan.buckets,
    from: range.from,
    projectCreatedAt: snapshot.projectCreatedAt,
  });
  const reasons = [
    ...new Set<CoverageReason>([
      ...aggregation.reasons,
      ...aggregation.buckets.flatMap((bucket) => bucket.reasons),
    ]),
  ];
  const effectiveTo = range.to < snapshot.asOf ? range.to : snapshot.asOf;
  return {
    as_of: snapshot.asOf.toISOString(),
    from: range.from.toISOString(),
    to: effectiveTo.toISOString(),
    requested_grain: query.grain,
    resolved_grain: bucketPlan.resolvedGrain,
    timezone: range.timezone,
    settings_version: snapshot.settings.version,
    cohort: { mode: "current", count: snapshot.cards.length },
    history_coverage: {
      project_created_at: snapshot.projectCreatedAt.toISOString(),
      mode: "current_cohort",
      has_unknown: reasons.length > 0,
      reasons,
    },
    statuses: snapshot.settings.roles,
    opening: aggregation.opening,
    buckets: aggregation.buckets,
  };
}
