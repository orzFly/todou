import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  is,
  type SQL,
} from "drizzle-orm";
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
  type ActivitySource,
  type MovedIn,
  membership,
} from "../activity-calendar/membership.ts";
import {
  byCard,
  dropEvidence,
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
  const insert = (tx: Db) =>
    tx
      .insert(issueEvents)
      .values(rows)
      .returning({
        ...getTableColumns(issueEvents),
        ts: microIso(issueEvents.createdAt),
      });
  // The rest, references above all, are nothing the insights look at.
  if (!rows.some((row) => KEPT.has(row.type))) return insert(db);
  return atomically(db, async (tx) => {
    const events = await insert(tx);
    await keep(
      tx,
      "event",
      events
        .filter((event) => countsAsActivity(event.type, event.payload))
        .map((event) => ({
          id: event.id,
          otherProjectId: authorKeptTo(event.type, event.payload),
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
    const written = await tx.insert(comments).values(rows).returning();
    await keep(
      tx,
      "comment",
      written.map(({ id }) => ({ id })),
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
      .returning({ id: revisions.id });
    if (!row) throw new Error("revision insert returned no row");
    await keep(tx, "revision", [
      {
        id: row.id,
        issueId,
        commentId: input.subjectType === "comment" ? input.subjectId : null,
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

/** Where a change of status went; undefined for any other event. */
function statusAfter(event: EventRow): number | undefined {
  if (!["closed", "reopened", "status_changed"].includes(event.type)) return;
  const { to } = event.payload as { to?: { id?: unknown } | null };
  return typeof to?.id === "number" ? to.id : undefined;
}

async function keep(
  tx: Db,
  source: ActivitySource,
  keys: Parameters<typeof putEvidence>[2],
): Promise<void> {
  const doubtful = await putEvidence(tx, source, keys);
  for (const [issueId, rows] of byCard(doubtful)) {
    await dropStrangers(
      tx,
      source,
      issueId,
      rows.map((row) => row.id),
    );
  }
}

/**
 * What is written now is written after the card moved here, so nearly all of it
 * stays. Dropped is what `membership` would not let the check keep: a card
 * whose move did not record what it copied, a clock that was set back.
 */
async function dropStrangers(
  tx: Db,
  source: ActivitySource,
  issueId: number,
  ids: number[],
): Promise<void> {
  const [card] = await tx
    .select({
      projectId: issues.projectId,
      createdAt: microIso(issues.createdAt),
    })
    .from(issues)
    .where(eq(issues.id, issueId));
  if (!card) return;
  const belongs = membership({
    createdAt: card.createdAt,
    movedIn: await latestMovedIn(tx, card.projectId, issueId),
    // Moves without a record of what they copied are older than this server,
    // so the ones there are have ended.
    finishedAt: "",
  });
  const rows = await tx
    .select({
      id: activityEvidence.sourceId,
      at: microIso(activityEvidence.at),
    })
    .from(activityEvidence)
    .where(
      and(
        eq(activityEvidence.source, source),
        inArray(activityEvidence.sourceId, ids),
      ),
    );
  await dropEvidence(
    tx,
    source,
    rows.filter((row) => !belongs(source, row.id, row.at)).map((row) => row.id),
  );
}

async function latestMovedIn(
  tx: Db,
  projectId: number,
  issueId: number,
): Promise<MovedIn | null> {
  const rows = await tx
    .select({ id: issueEvents.id, payload: issueEvents.payload })
    .from(issueEvents)
    .where(
      and(
        eq(issueEvents.type, "moved_in"),
        eq(issueEvents.projectId, projectId),
        eq(issueEvents.issueId, issueId),
      ),
    )
    .orderBy(asc(issueEvents.id));
  return rows.at(-1) ?? null;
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
    .where(ofHistory(card.projectId, [issueId]));
  await putHistories(tx, [
    historyOf({ ...card, statusId: statusId ?? card.statusId }, events),
  ]);
}

function ofHistory(projectId: number, issueIds: number[]): SQL {
  return and(
    eq(issueEvents.projectId, projectId),
    inArray(issueEvents.issueId, issueIds),
    inArray(issueEvents.type, [...REPLAY_EVENT_TYPES]),
  ) as SQL;
}
