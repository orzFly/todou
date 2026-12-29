import { and, eq, getTableColumns, is, sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Db } from "../../db/driver.ts";
import { microIso } from "../../db/micro-iso.ts";
import {
  activityEvidence,
  comments,
  issueEvents,
  issues,
  revisions,
} from "../../db/project-schema.ts";
import {
  ACTIVITY_EVENT_TYPES,
  authorKeptTo,
  countsAsActivity,
} from "../activity-calendar/evidence.ts";
import {
  historyOf,
  putEvidence,
  putHistories,
  REPLAY_EVENT_TYPES,
} from "./rows.ts";

/**
 * The only ways to write an event, a comment or a revision, and to delete one
 * (T-1226): each keeps what the insights are counted from in step, in the same
 * transaction. `insights-writes.guard.test.ts` refuses a write that goes past
 * them. Moving a card does, in `move/`, and works the card out afresh after.
 *
 * What is written now is taken to have happened in the project its card is in.
 * That is not looked into, as every write would pay for it. The check would
 * leave out a row its clock dates before its card, and one on a card that a
 * version before v0.6 moved here without saying what it copied; it corrects
 * those if there ever are any.
 */

type EventInsert = typeof issueEvents.$inferInsert;
type EventRow = typeof issueEvents.$inferSelect;
type CommentInsert = typeof comments.$inferInsert;
type CommentRow = typeof comments.$inferSelect;
export type RevisionInput = Omit<
  typeof revisions.$inferInsert,
  "id" | "createdAt"
> & {
  /** The card it is an edit on, its own body or one of its comments. */
  issueId: number;
};

const REPLAYED: ReadonlySet<string> = new Set(REPLAY_EVENT_TYPES);
const KEPT: ReadonlySet<string> = new Set([
  ...ACTIVITY_EVENT_TYPES,
  ...REPLAY_EVENT_TYPES,
]);

/** In the caller's transaction, or in one of its own where there is none. */
function atomically<T>(db: Db, write: (tx: Db) => Promise<T>): Promise<T> {
  return is(db, PgTransaction) ? write(db) : db.transaction(write);
}

/**
 * Insert events and return them as stored. `ts` is `created_at` as text: a
 * Date holds milliseconds only, and entries that share one are exactly what a
 * cursor has to be able to tell apart.
 *
 * Callers write the event first and the card's new status after it, so a change
 * of status is replayed to where the last of these events says it went, and not
 * to where the card's row still says it is.
 */
export async function insertEvents(
  db: Db,
  rows: EventInsert[],
): Promise<Array<EventRow & { ts: string }>> {
  if (rows.length === 0) return [];
  const columns = {
    ...getTableColumns(issueEvents),
    ts: microIso(issueEvents.createdAt),
  };
  // The rest, references above all, are nothing the insights look at.
  if (!rows.some((row) => KEPT.has(row.type))) {
    return db.insert(issueEvents).values(rows).returning(columns);
  }
  return atomically(db, async (tx) => {
    const events = await tx.insert(issueEvents).values(rows).returning(columns);
    await putEvidence(
      tx,
      events
        .filter((event) => countsAsActivity(event.type, event.payload))
        .map((event) => ({
          source: "event",
          id: event.id,
          projectId: event.projectId,
          issueId: event.issueId,
          commentId: null,
          actorId: event.actorId,
          otherProjectId: authorKeptTo(event.type, event.payload),
          at: event.ts,
        })),
    );
    const statuses = new Map<number, number | undefined>();
    for (const event of [...events].sort((a, b) => a.id - b.id)) {
      if (!REPLAYED.has(event.type)) continue;
      statuses.set(
        event.issueId,
        statusAfter(event) ?? statuses.get(event.issueId),
      );
    }
    for (const [issueId, statusId] of statuses) {
      await replay(tx, issueId, statusId);
    }
    return events;
  });
}

export async function insertComments(
  db: Db,
  rows: CommentInsert[],
): Promise<CommentRow[]> {
  if (rows.length === 0) return [];
  return atomically(db, async (tx) => {
    const written = await tx
      .insert(comments)
      .values(rows)
      .returning({
        ...getTableColumns(comments),
        ts: microIso(comments.createdAt),
      });
    await putEvidence(
      tx,
      written.map((comment) => ({
        source: "comment",
        id: comment.id,
        projectId: comment.projectId,
        issueId: comment.issueId,
        commentId: comment.id,
        actorId: comment.authorId,
        otherProjectId: null,
        at: comment.ts,
      })),
    );
    return written;
  });
}

/**
 * Record one content-changing edit: the caller has already established
 * that the new text differs and passes the superseded (pre-edit) body.
 * Runs on the caller's transaction so the snapshot and the content update
 * commit together.
 */
export async function recordRevision(
  db: Db,
  { issueId, ...input }: RevisionInput,
): Promise<void> {
  await atomically(db, async (tx) => {
    const [row] = await tx
      .insert(revisions)
      .values(input)
      .returning({
        id: revisions.id,
        ts: microIso(revisions.createdAt),
      });
    if (!row) throw new Error("revision insert returned no row");
    await putEvidence(tx, [
      {
        source: "revision",
        id: row.id,
        projectId: input.projectId,
        issueId,
        commentId: input.subjectType === "comment" ? input.subjectId : null,
        actorId: input.actorId,
        otherProjectId: null,
        at: row.ts,
      },
    ]);
  });
}

/**
 * Delete a comment for good, with its revisions, which have no foreign key to
 * it. An event that went with it, a question answered, stays.
 */
export async function forgetComment(
  db: Db,
  comment: { id: number; issueId: number; projectId: number },
): Promise<void> {
  await atomically(db, async (tx) => {
    await tx
      .delete(activityEvidence)
      .where(
        and(
          eq(activityEvidence.issueId, comment.issueId),
          eq(activityEvidence.commentId, comment.id),
        ),
      );
    await tx.delete(comments).where(eq(comments.id, comment.id));
    await tx
      .delete(revisions)
      .where(
        and(
          eq(revisions.projectId, comment.projectId),
          eq(revisions.subjectType, "comment"),
          eq(revisions.subjectId, comment.id),
        ),
      );
  });
}

// Written out rather than given as parameters, which would take longer to hand
// over than the events take to read.
const isReplayed = sql.raw(
  `type in (${REPLAY_EVENT_TYPES.map((type) => `'${type}'`).join(", ")})`,
);

/** Where a change of status went; undefined for any other event. */
function statusAfter(event: EventRow): number | undefined {
  if (!["closed", "reopened", "status_changed"].includes(event.type)) return;
  const { to } = event.payload as { to?: { id?: unknown } | null };
  return typeof to?.id === "number" ? to.id : undefined;
}

/** Work one card's history out again and store it. */
async function replay(
  tx: Db,
  issueId: number,
  statusId: number | undefined,
): Promise<void> {
  // The lock and the events are two statements on purpose. Two changes of
  // status at once would each miss the other's event; whoever waits here reads
  // the events after the other has committed.
  const [card] = await tx
    .select({
      id: issues.id,
      projectId: issues.projectId,
      createdAt: issues.createdAt,
      statusId: issues.statusId,
      movedAt: issues.movedAt,
    })
    .from(issues)
    .where(eq(issues.id, issueId))
    .for("no key update");
  if (!card || card.movedAt !== null) return;
  const events = await tx
    .select({
      id: issueEvents.id,
      type: issueEvents.type,
      payload: issueEvents.payload,
      createdAt: issueEvents.createdAt,
    })
    .from(issueEvents)
    .where(
      and(
        eq(issueEvents.issueId, issueId),
        eq(issueEvents.projectId, card.projectId),
        isReplayed,
      ),
    );
  await putHistories(tx, [
    historyOf({ ...card, statusId: statusId ?? card.statusId }, events),
  ]);
}
