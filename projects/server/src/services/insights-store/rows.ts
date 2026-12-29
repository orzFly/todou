import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/driver.ts";
import { activityEvidence, issueHistories } from "../../db/project-schema.ts";
import type { ActivitySource } from "../activity-calendar/membership.ts";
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

/** One row of `activity_evidence`, its instant as `microIso` text. */
export type Evidence = {
  source: ActivitySource;
  id: number;
  projectId: number;
  issueId: number;
  commentId: number | null;
  actorId: number;
  otherProjectId: number | null;
  at: string;
};

/**
 * Store these rows. All of them are one parameter, so that it is one statement
 * whatever their number, which PGlite then has at hand (T-1174).
 */
export async function putEvidence(
  tx: Db,
  rows: readonly Evidence[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into ${activityEvidence}
      (source, source_id, project_id, issue_id, comment_id, actor_id, other_project_id, at)
    select r.source, r.id, r."projectId", r."issueId", r."commentId", r."actorId",
      r."otherProjectId", r.at
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(source text, id bigint,
      "projectId" bigint, "issueId" bigint, "commentId" bigint, "actorId" bigint,
      "otherProjectId" bigint, at timestamptz)
    on conflict (source, source_id) do update set
      project_id = excluded.project_id, issue_id = excluded.issue_id,
      comment_id = excluded.comment_id, actor_id = excluded.actor_id,
      other_project_id = excluded.other_project_id, at = excluded.at
  `);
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
