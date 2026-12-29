import {
  type ActivityCalendarQuery,
  type ActivityCalendarResponse,
  type ActivityCard,
  type Status,
  withProgress,
} from "@todou/shared";
import { eq, type SQL, sql } from "drizzle-orm";
import type { UserRow } from "../../auth/pat.ts";
import type { AppContext } from "../../bootstrap.ts";
import type { Db } from "../../db/driver.ts";
import { microIso } from "../../db/micro-iso.ts";
import { activityEvidence } from "../../db/project-schema.ts";
import { projects, users } from "../../db/system-schema.ts";
import { ConflictError } from "../../errors.ts";
import {
  accessibleProjectRows,
  authorizeProjects,
  type ProjectRow,
  requireCapability,
  routeInfoOf,
} from "../access.ts";
import { PREVIEW_SOURCE_CHARS, previewOf } from "../body-preview.ts";
import { localDateBoundarySql, rowsFrom } from "../calendar.ts";
import { turnsOf } from "../insights-store/turns.ts";
import { ensureFilled, isFilled } from "../insights-store/upkeep.ts";
import { currentPrefixes } from "../reference-directory.ts";
import { resolveVisibleUser } from "../users.ts";
import { type ActivityBucketPlan, buildActivityBuckets } from "./buckets.ts";
import {
  activityCalendarScopeHash,
  paginateActivityCalendar,
} from "./cursor.ts";
import { activityLiveCandidatePredicate } from "./membership.ts";
import { OneAtATime } from "./one-at-a-time.ts";

type Scope = { type: "project" | "user"; id: number };
type Candidate = ActivityCard & { project_id: number };
/** Whose calendar it is, for whom, and what that viewer may read. */
type Person = { id: number; viewerId: number; readable: readonly number[] };

function changed(): ConflictError {
  return new ConflictError("activity changed; restart the calendar", {
    reason: "activity_changed",
    restart: true,
  });
}

const idList = (ids: readonly number[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

/** One definition feeds both SQL projections inside the same read snapshot. */
function cardDayRelation(input: {
  projectIds: readonly number[];
  person?: Person;
  bornAt: string;
  cutoff: string;
  plan: Pick<ActivityBucketPlan, "timezone" | "fromDate" | "toDate">;
}): SQL {
  const { projectIds, person, bornAt, cutoff, plan } = input;
  // An event whose author the timeline keeps from this viewer cannot count as
  // that author's here (T-1055), which is `authorHiddenCondition` for the one
  // kind of evidence it is about. A project's own calendar names nobody.
  const byPerson =
    person === undefined
      ? sql``
      : sql`and e.actor_id = ${person.id}
        and (e.other_project_id is null or e.actor_id = ${person.viewerId}
          or e.other_project_id in (${idList(person.readable)}))`;
  const startOf = (date: string) =>
    localDateBoundarySql(sql`${date}`, plan.timezone, { earliest: true });
  return sql`
    with activity_card_days as (
      select timezone(${plan.timezone}, e.at)::date as date,
        e.issue_id, max(e.at) as last_active_at
      from ${activityEvidence} e
      join issues i on i.id = e.issue_id and i.project_id = e.project_id
      where e.project_id in (${idList(projectIds)})
        and ${activityLiveCandidatePredicate({ deletedAt: sql`i.deleted_at`, movedAt: sql`i.moved_at` })}
        ${byPerson}
        and e.at >= ${startOf(plan.fromDate)} and e.at < ${startOf(plan.toDate)}
        and e.at >= ${bornAt}::timestamptz and e.at < ${cutoff}::timestamptz
      group by 1, e.issue_id
    )`;
}

/**
 * The window that is enough to find the cards of one day: that day, and one on
 * either side of it, since a clock set back across midnight has an hour of the
 * day before after the day has begun.
 */
function aroundDay(
  plan: ActivityBucketPlan,
  day: string,
): Pick<ActivityBucketPlan, "timezone" | "fromDate" | "toDate"> {
  const at = (days: number) =>
    new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const from = at(-1);
  const to = at(2);
  return {
    timezone: plan.timezone,
    fromDate: from > plan.fromDate ? from : plan.fromDate,
    toDate: to < plan.toDate ? to : plan.toDate,
  };
}

async function groupSnapshot(
  db: Db,
  group: ProjectRow[],
  prefixes: Map<number, string | null>,
  input: {
    person?: Person;
    bornAt: string;
    cutoff: string;
    plan: ActivityBucketPlan;
    day?: string;
  },
): Promise<{
  counts: Array<{ date: string; count: number }>;
  cards: Candidate[];
}> {
  const { plan } = input;
  const ids = group.map((project) => project.id);
  const byId = new Map(group.map((project) => [project.id, project]));
  return db.transaction(
    async (tx) => {
      const relation = cardDayRelation({ ...input, projectIds: ids });
      const counts = rowsFrom(
        await tx.execute(sql`${relation}, annual_counts as (
            select date, count(*) as count from activity_card_days group by date
          )
          select to_char(date, 'YYYY-MM-DD') as date, count from annual_counts
      `),
      ).map((row) => ({ date: String(row.date), count: Number(row.count) }));
      if (
        counts.some((row) => !Number.isSafeInteger(row.count) || row.count < 0)
      )
        throw new Error("activity count exceeds the response range");
      // A new column goes on the end of this projection, never into its
      // prefix: test/activity-calendar-postgres.test.ts matches the leading
      // text to hang its snapshot barrier on the selection statement.
      const selected =
        input.day === undefined
          ? []
          : rowsFrom(
              await tx.execute(sql`${cardDayRelation({
                ...input,
                plan: aroundDay(plan, input.day),
                projectIds: ids,
              })}
        select d.issue_id, i.number, i.title,
          to_char(d.last_active_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as last_active_at,
          json_build_object('id', s.id, 'name', s.name, 'category', s.category,
            'color', s.color, 'position', s.position, 'is_default', s.is_default,
            'remind_once', s.remind_once) as status,
          i.project_id,
          case when i.title = '' then left(i.body, ${sql.raw(String(PREVIEW_SOURCE_CHARS))}) end as preview_source,
          (select json_agg(json_build_object('id', o.id, 'category', o.category, 'position', o.position))
            from statuses o where o.project_id = i.project_id) as project_statuses
        from activity_card_days d join issues i on i.id = d.issue_id
        join statuses s on s.id = i.status_id and s.project_id = i.project_id
        where d.date = ${input.day}::date
      `),
            );
      const cards = selected.map((row): Candidate => {
        const projectId = Number(row.project_id);
        const project = byId.get(projectId);
        if (project === undefined)
          throw new Error("activity card left its group");
        const status = row.status as ActivityCard["status"];
        const all = withProgress(
          row.project_statuses as Array<
            Pick<Status, "id" | "category" | "position">
          >,
        );
        return {
          project_id: projectId,
          project: {
            id: projectId,
            slug: project.slug,
            name: project.name,
            issue_prefix: prefixes.get(projectId) ?? null,
          },
          issue_id: Number(row.issue_id),
          number: Number(row.number),
          title: String(row.title),
          body_preview: previewOf(
            String(row.title),
            row.preview_source == null ? null : String(row.preview_source),
          ),
          status: {
            ...status,
            progress: all.find((s) => s.id === status.id)?.progress,
          },
          last_active_at: String(row.last_active_at),
          url: `/projects/${encodeURIComponent(project.slug)}/issues/${Number(row.number)}`,
        };
      });
      return { counts, cards };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function authorizedScope(
  ctx: AppContext,
  viewer: UserRow,
  scope: Scope,
): Promise<ProjectRow[]> {
  if (scope.type === "project") {
    return [
      (await requireCapability(ctx, viewer, String(scope.id), "insights.read"))
        .project,
    ];
  }
  const rows = await accessibleProjectRows(ctx, viewer);
  return (await authorizeProjects(ctx, viewer, rows, "insights.read")).sort(
    (a, b) => a.id - b.id,
  );
}

/** What has to be filled in before there is an answer (T-1226). */
type Unfilled = { unfilled: ProjectRow[] };

async function calendar(
  ctx: AppContext,
  viewer: UserRow,
  scope: Scope,
  query: ActivityCalendarQuery,
  cutoff: string,
): Promise<ActivityCalendarResponse | Unfilled> {
  const readStartedAt = new Date().toISOString();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (scope.type === "user")
      await resolveVisibleUser(ctx, viewer, String(scope.id));
    const readable = await authorizedScope(ctx, viewer, scope);
    const unfilled = readable.filter((project) => !isFilled(ctx, project));
    if (unfilled.length > 0) return { unfilled };
    const ids = readable.map((project) => project.id);
    const system = ctx.router.system();
    const bornRows =
      scope.type === "project"
        ? await system
            .select({ at: microIso(projects.createdAt) })
            .from(projects)
            .where(eq(projects.id, scope.id))
        : await system
            .select({ at: microIso(users.createdAt) })
            .from(users)
            .where(eq(users.id, scope.id));
    const bornAt = bornRows[0]?.at;
    if (typeof bornAt !== "string")
      throw new Error("calendar subject birth is unavailable");
    const plan = await buildActivityBuckets(system, {
      fromDate: query.from,
      toDate: query.to,
      timezone: query.tz,
      cutoff,
      bornAt,
      day: query.day,
    });
    const prefixes =
      ids.length > 0
        ? await currentPrefixes(system, ids)
        : new Map<number, string | null>();
    // `readable` leaves a card-scoped project out, so nothing in one counts
    // as readable, which is the stricter of the two answers.
    const person =
      scope.type === "user"
        ? { id: scope.id, viewerId: viewer.id, readable: ids }
        : undefined;
    const counts = new Map<string, number>();
    const cards: Candidate[] = [];
    // Settle every group before surfacing the first failure. `perDatabase`
    // does not cancel its siblings, so letting one rejection out early leaves
    // the others' repeatable-read transactions running past the response —
    // and on inline PGlite, closing a handle under an open transaction wedges
    // the event loop instead of raising.
    const settled = await ctx.router.perDatabase(
      readable,
      routeInfoOf,
      async (db, group) => {
        try {
          return {
            ok: true as const,
            value: await groupSnapshot(db, group, prefixes, {
              person,
              bornAt,
              cutoff,
              plan,
              day: query.day,
            }),
          };
        } catch (cause) {
          return { ok: false as const, cause };
        }
      },
    );
    const failed = settled.find((group) => !group.ok);
    if (failed !== undefined && !failed.ok) throw failed.cause;
    const results = settled.flatMap((group) => (group.ok ? [group.value] : []));
    for (const result of results) {
      for (const row of result.counts)
        counts.set(row.date, (counts.get(row.date) ?? 0) + row.count);
      cards.push(...result.cards);
    }
    // Canonical ids survive aliases/renames. Subject visibility is independent
    // of viewer scope, so it must be checked even when that scope is unchanged.
    if (scope.type === "user")
      await resolveVisibleUser(ctx, viewer, String(scope.id));
    const current = await authorizedScope(ctx, viewer, scope);
    if (
      activityCalendarScopeHash(current.map((project) => project.id)) !==
      activityCalendarScopeHash(ids)
    ) {
      if (attempt === 0) continue;
      throw changed();
    }
    const days = plan.days.map((day) => {
      if (day.state !== "recorded") return day;
      const count = counts.get(day.date) ?? 0;
      if (!Number.isSafeInteger(count))
        throw new Error("activity count exceeds the response range");
      return { ...day, count };
    });
    let selection: ActivityCalendarResponse["selection"] = null;
    if (query.day !== undefined) {
      const page = paginateActivityCalendar(
        cards,
        ids,
        {
          viewer_id: viewer.id,
          scope,
          from: query.from,
          to: query.to,
          day: query.day,
          tz: plan.timezone,
          limit: query.limit,
        },
        query.after,
      );
      if (page.total !== (counts.get(query.day) ?? 0))
        throw new Error("activity selection differs from its snapshot count");
      selection = {
        date: query.day,
        ...page,
        items: page.items.map(({ project_id: _projectId, ...card }) => card),
      };
    }
    return {
      from: query.from,
      to: query.to,
      timezone: plan.timezone,
      cutoff,
      read_started_at: readStartedAt,
      read_finished_at: new Date().toISOString(),
      days,
      selection,
    };
  }
  throw changed();
}

const runs = new WeakMap<
  AppContext,
  OneAtATime<ActivityCalendarResponse | Unfilled>
>();

/** The calendar as of when its run starts, which may be after another's. */
async function nextCalendar(
  ctx: AppContext,
  viewer: UserRow,
  scope: Scope,
  query: ActivityCalendarQuery,
): Promise<ActivityCalendarResponse> {
  let shared = runs.get(ctx);
  if (shared === undefined) {
    shared = new OneAtATime();
    runs.set(ctx, shared);
  }
  // The whole account, since what it may read is decided from this very row.
  const key = JSON.stringify([viewer, scope, query]);
  for (;;) {
    const answer = await shared.run(key, () =>
      turnsOf(ctx).take(viewer.id, () =>
        calendar(ctx, viewer, scope, query, new Date().toISOString()),
      ),
    );
    if (!("unfilled" in answer)) return answer;
    // Not while it is this account's turn: a large project takes seconds.
    for (const project of answer.unfilled) await ensureFilled(ctx, project);
  }
}

export async function getProjectActivityCalendar(
  ctx: AppContext,
  viewer: UserRow,
  ref: string,
  query: ActivityCalendarQuery,
): Promise<ActivityCalendarResponse> {
  const { project } = await requireCapability(
    ctx,
    viewer,
    ref,
    "insights.read",
  );
  return nextCalendar(ctx, viewer, { type: "project", id: project.id }, query);
}

export async function getUserActivityCalendar(
  ctx: AppContext,
  viewer: UserRow,
  ref: string,
  query: ActivityCalendarQuery,
): Promise<ActivityCalendarResponse> {
  const subject = await resolveVisibleUser(ctx, viewer, ref);
  return nextCalendar(ctx, viewer, { type: "user", id: subject.id }, query);
}
