import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/driver.ts";
import {
  activityEvidence,
  comments,
  issueEvents,
  issueHistories,
  issues,
  revisions,
} from "../../db/project-schema.ts";
import type { ActivitySource } from "../activity-calendar/membership.ts";
import { rowsFrom } from "../calendar.ts";
import {
  type ReplayEvent,
  type ReplayIssue,
  replayIssue,
} from "../insights/replay.ts";
import { storePoints } from "./points.ts";

/** The events a card's history is replayed from, and no others. */
export const REPLAY_EVENT_TYPES = [
  "opened",
  "closed",
  "reopened",
  "status_changed",
  "deleted",
  "restored",
  "moved_in",
] as const;

export function byCard<T extends { issueId: number }>(
  rows: readonly T[],
): Map<number, T[]> {
  const cards = new Map<number, T[]>();
  for (const row of rows) {
    const own = cards.get(row.issueId);
    if (own === undefined) cards.set(row.issueId, [row]);
    else own.push(row);
  }
  return cards;
}

/** A row to be kept as evidence; everything else is copied from the source. */
export type EvidenceKey = {
  id: number;
  /** Asked for on revisions alone, which name their subject and not the card. */
  issueId?: number;
  commentId?: number | null;
  /** `authorKeptTo`, of an event. */
  otherProjectId?: number | null;
};

const SOURCES: Record<ActivitySource, SQL> = {
  event: sql`select 'event', e.id, e.project_id, e.issue_id, null::bigint, e.actor_id, k.other, e.created_at
    from keys k join ${issueEvents} e on e.id = k.id
    join ${issues} i on i.id = e.issue_id and i.moved_at is null`,
  comment: sql`select 'comment', e.id, e.project_id, e.issue_id, e.id, e.author_id, null::bigint, e.created_at
    from keys k join ${comments} e on e.id = k.id
    join ${issues} i on i.id = e.issue_id and i.moved_at is null`,
  revision: sql`select 'revision', e.id, e.project_id, k.issue, k.comment, e.actor_id, null::bigint, e.created_at
    from keys k join ${revisions} e on e.id = k.id
    join ${issues} i on i.id = k.issue and i.moved_at is null`,
};

/**
 * Keep these rows of one source table as evidence. They are copied inside the
 * database, so that the instant keeps its microseconds. A card that has moved
 * away keeps none.
 *
 * Returns the ones whose card moved into this project, or is dated after them:
 * whether those belong here is for `membership` to say.
 */
export async function putEvidence(
  tx: Db,
  source: ActivitySource,
  keys: readonly EvidenceKey[],
): Promise<Array<{ id: number; issueId: number }>> {
  if (keys.length === 0) return [];
  const given = keys.map((key) => ({
    id: key.id,
    issue: key.issueId,
    comment: key.commentId,
    other: key.otherProjectId,
  }));
  const rows = rowsFrom(
    await tx.execute(sql`
    with keys as (
      select * from jsonb_to_recordset(${JSON.stringify(given)}::jsonb)
        as given(id bigint, issue bigint, comment bigint, other bigint)
    )
    insert into ${activityEvidence} as kept
      (source, source_id, project_id, issue_id, comment_id, actor_id, other_project_id, at)
    ${SOURCES[source]}
    on conflict (source, source_id) do update set
      project_id = excluded.project_id, issue_id = excluded.issue_id,
      comment_id = excluded.comment_id, actor_id = excluded.actor_id,
      other_project_id = excluded.other_project_id, at = excluded.at
    returning kept.source_id, kept.issue_id,
      exists (select 1 from ${issueEvents} m where m.type = 'moved_in'
        and m.project_id = kept.project_id and m.issue_id = kept.issue_id)
      or kept.at < (select i.created_at from ${issues} i where i.id = kept.issue_id)
        as doubtful
  `),
  );
  return rows
    .filter((row) => row.doubtful === true)
    .map((row) => ({
      id: Number(row.source_id),
      issueId: Number(row.issue_id),
    }));
}

export async function dropEvidence(
  tx: Db,
  source: ActivitySource,
  ids: readonly number[],
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .delete(activityEvidence)
    .where(
      and(
        eq(activityEvidence.source, source),
        inArray(activityEvidence.sourceId, [...ids]),
      ),
    );
}

export function historyOf(
  issue: ReplayIssue & { projectId: number },
  events: ReplayEvent[],
): typeof issueHistories.$inferInsert {
  return {
    issueId: issue.id,
    projectId: issue.projectId,
    points: storePoints(replayIssue(issue, events).points),
  };
}

export async function putHistories(
  tx: Db,
  rows: Array<typeof issueHistories.$inferInsert>,
): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .insert(issueHistories)
    .values(rows)
    .onConflictDoUpdate({
      target: issueHistories.issueId,
      set: {
        projectId: sql`excluded.project_id`,
        points: sql`excluded.points`,
      },
    });
}
