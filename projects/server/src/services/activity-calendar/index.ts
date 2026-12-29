import {
  type ActivityCalendarQuery,
  type ActivityCalendarResponse,
  type ActivityCard,
  type Status,
  withProgress,
} from "@todou/shared";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { UserRow } from "../../auth/pat.ts";
import type { AppContext } from "../../bootstrap.ts";
import type { Db } from "../../db/driver.ts";
import { microIso } from "../../db/micro-iso.ts";
import { issueMoves, projects, users } from "../../db/system-schema.ts";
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
import { authorHiddenCondition } from "../cross-references.ts";
import { currentPrefixes } from "../reference-directory.ts";
import { resolveVisibleUser } from "../users.ts";
import { type ActivityBucketPlan, buildActivityBuckets } from "./buckets.ts";
import {
  activityCalendarScopeHash,
  paginateActivityCalendar,
} from "./cursor.ts";
import {
  activityActorPredicate,
  activityCommentEvidence,
  activityEventPredicate,
  activityMalformedEventPredicate,
  activityRevisionEvidence,
} from "./evidence-sql.ts";
import {
  type ActivityEvidenceSource,
  activityLegacyRevisionBoundaryPredicate,
  activityLiveCandidatePredicate,
  activityMembershipPredicate,
} from "./membership-sql.ts";
import { OneAtATime } from "./one-at-a-time.ts";

type Scope = { type: "project" | "user"; id: number };
type Candidate = ActivityCard & { project_id: number };
type MoveHead = {
  issue_id: number;
  project_id: number;
  number: number;
  event_id: number;
  token: string | null;
  legacy: boolean;
};
type LegacyMove = {
  token: string;
  project_id: number;
  number: number | null;
  state: string;
  finished_at: string | null;
};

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

const latestMoves = (projectIds: readonly number[]) => sql`
  select distinct on (issue_id) issue_id, id, payload
  from issue_events where project_id in (${idList(projectIds)}) and type = 'moved_in'
  order by issue_id, id desc`;

/** Only move identities, read once before system prefetch and again in snapshot. */
async function moveHeads(
  db: Db,
  projectIds: readonly number[],
): Promise<MoveHead[]> {
  return rowsFrom(
    await db.execute(sql`
    with latest_moves as (${latestMoves(projectIds)})
    select i.id as issue_id, i.project_id, i.number, m.id as event_id,
      m.payload ->> 'move_token' as token,
      not (m.payload ? 'activity_imported_max_ids') as legacy
    from issues i join latest_moves m on m.issue_id = i.id
    where i.project_id in (${idList(projectIds)})
      and ${activityLiveCandidatePredicate({ deletedAt: sql`i.deleted_at`, movedAt: sql`i.moved_at` })}
    order by i.id
  `),
  ).map((row) => ({
    issue_id: Number(row.issue_id),
    project_id: Number(row.project_id),
    number: Number(row.number),
    event_id: Number(row.event_id),
    token: typeof row.token === "string" ? row.token : null,
    legacy: row.legacy === true,
  }));
}

async function legacyMoves(
  ctx: AppContext,
  projectIds: readonly number[],
  heads: MoveHead[],
): Promise<LegacyMove[]> {
  const tokens = heads
    .filter((head) => head.legacy && head.token !== null)
    .map((head) => head.token as string);
  if (tokens.length === 0) return [];
  // Never acquire the system handle while a project transaction is open:
  // shared PGlite has one connection, so that would wait on its own snapshot.
  const rows = await ctx.router
    .system()
    .select({
      token: issueMoves.moveToken,
      project_id: issueMoves.toProjectId,
      number: issueMoves.toNumber,
      state: issueMoves.state,
      finished_at: microIso(issueMoves.finishedAt),
    })
    .from(issueMoves)
    .where(
      and(
        inArray(issueMoves.toProjectId, [...projectIds]),
        inArray(issueMoves.moveToken, tokens),
        eq(issueMoves.state, "done"),
      ),
    );
  return rows;
}

/** One definition feeds both SQL projections inside the same read snapshot. */
function cardDayRelation(input: {
  projectIds: readonly number[];
  actorId?: number;
  authorHidden: SQL;
  bornAt: string;
  cutoff: string;
  plan: Pick<ActivityBucketPlan, "timezone" | "fromDate" | "toDate">;
  moves: LegacyMove[];
}): SQL {
  const { projectIds, actorId, authorHidden, bornAt, cutoff, plan, moves } =
    input;
  const membership = (
    source: ActivityEvidenceSource,
    id: SQL,
    createdAt: SQL,
  ) =>
    activityMembershipPredicate({
      source,
      id,
      createdAt,
      issueCreatedAt: sql`i.created_at`,
      latestMovedInId: sql`i.move_id`,
      latestMovedInPayload: sql`i.move_payload`,
      legacyRevisionFinishedAt: sql`i.legacy_finished_at`,
    });
  const comment = activityCommentEvidence({
    id: sql`c.id`,
    issueId: sql`c.issue_id`,
    authorId: sql`c.author_id`,
    createdAt: sql`c.created_at`,
  });
  const revisionColumns = {
    id: sql`r.id`,
    subjectType: sql`r.subject_type`,
    subjectId: sql`r.subject_id`,
    actorId: sql`r.actor_id`,
    createdAt: sql`r.created_at`,
  };
  const bodyRevision = activityRevisionEvidence(revisionColumns, {
    issueId: sql`i.id`,
  });
  const commentRevision = activityRevisionEvidence(revisionColumns, {
    issueId: sql`i.id`,
    commentId: sql`c.id`,
  });
  const verifiedLegacy = activityLegacyRevisionBoundaryPredicate(
    {
      moveToken: sql`lm.token`,
      toProjectId: sql`lm.project_id`,
      toNumber: sql`lm.number`,
      state: sql`lm.state`,
      finishedAt: sql`lm.finished_at`,
    },
    {
      moveToken: sql`m.payload ->> 'move_token'`,
      projectId: sql`i.project_id`,
      number: sql`i.number`,
    },
  );
  // The id list repeats a predicate the join already implies transitively. It
  // is here to hand `revisions_subject_idx (project_id, subject_type,
  // subject_id, id)` a constant leading column: measured on PGlite 17 over 48k
  // revision rows with `enable_seqscan = off`, the join condition alone drops
  // project_id out of the Index Cond (cost 4715, 33ms) while the list keeps it
  // (cost 1694, 8.3ms). At default settings on a small table the two shapes
  // tie, which is why no test asserts the plan.
  const revisionsInGroup = sql`r.project_id = i.project_id
        and r.project_id in (${idList(projectIds)})`;
  return sql`
    with latest_moves as (${latestMoves(projectIds)}),
    legacy_moves as (
      select * from jsonb_to_recordset(${JSON.stringify(moves)}::jsonb)
      as lm(token text, project_id bigint, number bigint, state text, finished_at timestamptz)
    ), live_candidates as (
      select i.id, i.project_id, i.created_at, m.id as move_id, m.payload as move_payload,
        lm.finished_at as legacy_finished_at
      from issues i left join latest_moves m on m.issue_id = i.id
      left join legacy_moves lm on ${verifiedLegacy}
      where i.project_id in (${idList(projectIds)})
        and ${activityLiveCandidatePredicate({ deletedAt: sql`i.deleted_at`, movedAt: sql`i.moved_at` })}
    ), judged_events as materialized (
      select i.id as issue_id, i.project_id, e.created_at as occurred_at, e.type, e.payload,
        ${activityEventPredicate({ type: sql`e.type`, payload: sql`e.payload` })} as included
      from live_candidates i join issue_events e on e.issue_id = i.id and e.project_id = i.project_id
      where ${activityActorPredicate(sql`e.actor_id`, actorId)}
        and not ${authorHidden}
        and ${membership("events", sql`e.id`, sql`e.created_at`)}
        and e.created_at >= ${localDateBoundarySql(sql`${plan.fromDate}`, plan.timezone, { earliest: true })}
        and e.created_at < ${localDateBoundarySql(sql`${plan.toDate}`, plan.timezone, { earliest: true })}
        and e.created_at >= ${bornAt}::timestamptz and e.created_at < ${cutoff}::timestamptz
    ), event_candidates as (
      -- What counts is well formed, so only the rest is looked over again:
      -- the looking is most of what a calendar costs.
      select issue_id, project_id, occurred_at, type, included,
        case when included then false
          else ${activityMalformedEventPredicate({ type: sql`type`, payload: sql`payload` })} end as malformed
      from judged_events
    ), activity_evidence as (
      select issue_id, occurred_at from event_candidates where included
      union all
      select ${comment.issueId}, ${comment.occurredAt}
      from live_candidates i join comments c on c.issue_id = i.id and c.project_id = i.project_id
      where ${activityActorPredicate(comment.actorId, actorId)}
        and ${membership("comments", sql`c.id`, sql`c.created_at`)}
      union all
      select ${bodyRevision.issueId}, ${bodyRevision.occurredAt}
      from revisions r
      join live_candidates i on r.subject_id = i.id
      where ${revisionsInGroup}
        and r.subject_type = 'issue_body'
        and ${bodyRevision.predicate}
        and ${activityActorPredicate(bodyRevision.actorId, actorId)}
        and ${membership("revisions", sql`r.id`, sql`r.created_at`)}
      union all
      select ${commentRevision.issueId}, ${commentRevision.occurredAt}
      from revisions r
      join comments c on c.id = r.subject_id
      join live_candidates i on c.issue_id = i.id
      where c.project_id = i.project_id
        and ${revisionsInGroup}
        and r.subject_type = 'comment'
        and ${commentRevision.predicate}
        and ${activityActorPredicate(commentRevision.actorId, actorId)}
        and ${membership("revisions", sql`r.id`, sql`r.created_at`)}
    ), activity_card_days as (
      select to_char(timezone(${plan.timezone}, occurred_at), 'YYYY-MM-DD') as date,
        issue_id, max(occurred_at) as last_active_at
      from activity_evidence
      where occurred_at >= ${localDateBoundarySql(sql`${plan.fromDate}`, plan.timezone, { earliest: true })}
        and occurred_at < ${localDateBoundarySql(sql`${plan.toDate}`, plan.timezone, { earliest: true })}
        and occurred_at >= ${bornAt}::timestamptz and occurred_at < ${cutoff}::timestamptz
      group by 1, issue_id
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
  ctx: AppContext,
  db: Db,
  group: ProjectRow[],
  prefixes: Map<number, string | null>,
  input: {
    actorId?: number;
    authorHidden: SQL;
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
  for (let attempt = 0; attempt < 2; attempt++) {
    const heads = await moveHeads(db, ids);
    const moves = await legacyMoves(ctx, ids, heads);
    const result = await db.transaction(
      async (tx) => {
        const current = await moveHeads(tx, ids);
        if (JSON.stringify(current) !== JSON.stringify(heads)) return null;
        const relation = cardDayRelation({
          ...input,
          projectIds: ids,
          moves,
        });
        // The event candidate scan supplies both activity and grouped malformed
        // diagnostics. No second yearly scan, and no payload reaches JS/logs.
        const aggregateRows = rowsFrom(
          await tx.execute(sql`${relation}, annual_counts as (
            select date, count(*) as count from activity_card_days group by date
          )
          select 'day' as kind, date as key, null::bigint as project_id, count from annual_counts
          union all
          select 'malformed' as kind, type as key, project_id, count(*) as count
          from event_candidates where malformed group by project_id, type
          order by kind, project_id, key
      `),
        );
        const counts = aggregateRows
          .filter((row) => row.kind === "day")
          .map((row) => ({ date: String(row.key), count: Number(row.count) }));
        const diagnostics = aggregateRows
          .filter((row) => row.kind === "malformed")
          .map((row) => ({
            project_id: Number(row.project_id),
            type: String(row.key),
            count: Number(row.count),
          }));
        if (
          counts.some(
            (row) => !Number.isSafeInteger(row.count) || row.count < 0,
          )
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
                  moves,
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
        where d.date = ${input.day}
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
        return { counts, cards, diagnostics };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    if (result !== null) {
      for (const id of ids) {
        const events = result.diagnostics.filter(
          (row) => row.project_id === id,
        );
        if (events.length > 0)
          console.warn("activity calendar: malformed event payloads", {
            project_id: id,
            events: events.map(({ type, count }) => ({ type, count })),
          });
      }
      const missing = heads.filter(
        (head) =>
          head.legacy &&
          !moves.some(
            (move) =>
              move.token === head.token &&
              move.project_id === head.project_id &&
              move.number === head.number &&
              move.finished_at !== null,
          ),
      );
      for (const id of ids) {
        const count = missing.filter((head) => head.project_id === id).length;
        if (count > 0)
          console.warn(
            "activity calendar: unavailable legacy revision boundaries",
            { project_id: id, count },
          );
      }
      return result;
    }
  }
  throw changed();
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

async function calendar(
  ctx: AppContext,
  viewer: UserRow,
  scope: Scope,
  query: ActivityCalendarQuery,
  cutoff: string,
): Promise<ActivityCalendarResponse> {
  const readStartedAt = new Date().toISOString();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (scope.type === "user")
      await resolveVisibleUser(ctx, viewer, String(scope.id));
    const readable = await authorizedScope(ctx, viewer, scope);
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
    // An event whose author the timeline keeps from this viewer cannot count
    // as that author's here (T-1055). A project's own calendar names nobody.
    // `readable` leaves a card-scoped project out, so nothing in one counts
    // as readable, which is the stricter of the two answers.
    const authorHidden =
      scope.type === "user"
        ? authorHiddenCondition({ ids: new Set(ids) }, viewer.id, {
            type: sql`e.type`,
            payload: sql`e.payload`,
            actorId: sql`e.actor_id`,
          })
        : sql`false`;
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
            value: await groupSnapshot(ctx, db, group, prefixes, {
              actorId: scope.type === "user" ? scope.id : undefined,
              authorHidden,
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

const runs = new WeakMap<AppContext, OneAtATime<ActivityCalendarResponse>>();

/** The calendar as of when its run starts, which may be after another's. */
function nextCalendar(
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
  return shared.run(JSON.stringify([viewer, scope, query]), () =>
    calendar(ctx, viewer, scope, query, new Date().toISOString()),
  );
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
