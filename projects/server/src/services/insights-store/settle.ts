import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbContext } from "../../bootstrap.ts";
import type { Db } from "../../db/driver.ts";
import { microIso } from "../../db/micro-iso.ts";
import {
  activityEvidence,
  comments,
  issueEvents,
  issueHistories,
  issues,
  revisions,
} from "../../db/project-schema.ts";
import { issueMoves } from "../../db/system-schema.ts";
import {
  ACTIVITY_EVENT_TYPES,
  authorKeptTo,
  judgeActivity,
} from "../activity-calendar/evidence.ts";
import {
  type ActivitySource,
  isLegacyMove,
  legacyFinishedAt,
  type MovedIn,
  type MoveRecord,
  membership,
} from "../activity-calendar/membership.ts";
import {
  byCard,
  dropEvidence,
  type EvidenceKey,
  historyOf,
  putEvidence,
  putHistories,
  REPLAY_EVENT_TYPES,
} from "./rows.ts";

export type Settled = {
  /** The cards whose rows were not what their history says. */
  corrected: number[];
  /** The cards somebody was writing to, left as they were. */
  busy: number[];
  /** Events of a kind that counts whose payload does not, by kind. */
  malformed: Map<string, number>;
  /** Cards moved here before moves recorded what they copied, by a move whose end is not on record. */
  unfinishedMoves: number;
};

type Evidence = {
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
 * Work these cards of one project out from their events, comments and
 * revisions, and set their stored rows right where they differ. One piece of
 * code fills old data in and checks new data against it (T-1226).
 *
 * It holds the cards it is on, and passes over any that somebody is writing to:
 * it never waits for a writer, so the two cannot stop each other. A writer
 * waits for it, whether it changes the card's row or adds a row that points at
 * it, evidence included.
 */
export async function settleCards(
  ctx: DbContext,
  db: Db,
  projectId: number,
  ids: readonly number[],
  options: { reportOnly?: boolean } = {},
): Promise<Settled> {
  const records = await legacyMoves(ctx, db, projectId, ids);
  return db.transaction((tx) =>
    settleIn(tx, projectId, ids, records, options.reportOnly ?? false),
  );
}

/**
 * The same for a card that was just copied here, within the move's own
 * transaction and once its `moved_in` is written.
 */
export async function settleMovedCard(
  tx: Db,
  projectId: number,
  issueId: number,
): Promise<void> {
  await settleIn(tx, projectId, [issueId], [], false);
}

/** `column = any(ids)`: one parameter however many there are. */
const among = (column: AnyPgColumn, ids: readonly number[]): SQL =>
  sql`${column} = any(${`{${ids.join(",")}}`}::bigint[])`;

/**
 * The ends of the moves that did not record what they copied. Read before the
 * project's transaction: with one shared PGlite connection, asking the system
 * database inside it would wait for itself.
 */
async function legacyMoves(
  ctx: DbContext,
  db: Db,
  projectId: number,
  ids: readonly number[],
): Promise<MoveRecord[]> {
  const heads = await db
    .select({
      token: sql<string | null>`${issueEvents.payload} ->> 'move_token'`,
    })
    .from(issueEvents)
    .where(
      and(
        eq(issueEvents.type, "moved_in"),
        eq(issueEvents.projectId, projectId),
        among(issueEvents.issueId, ids),
        sql`not (${issueEvents.payload} ? 'activity_imported_max_ids')`,
      ),
    );
  const tokens = heads.flatMap(({ token }) => (token === null ? [] : [token]));
  if (tokens.length === 0) return [];
  return ctx.router
    .system()
    .select({
      token: issueMoves.moveToken,
      projectId: issueMoves.toProjectId,
      number: issueMoves.toNumber,
      state: issueMoves.state,
      finishedAt: microIso(issueMoves.finishedAt),
    })
    .from(issueMoves)
    .where(
      and(
        eq(issueMoves.toProjectId, projectId),
        inArray(issueMoves.moveToken, tokens),
      ),
    );
}

async function settleIn(
  tx: Db,
  projectId: number,
  ids: readonly number[],
  records: readonly MoveRecord[],
  reportOnly: boolean,
): Promise<Settled> {
  const settled: Settled = {
    corrected: [],
    busy: [],
    malformed: new Map(),
    unfinishedMoves: 0,
  };
  const cards = await tx
    .select({
      id: issues.id,
      projectId: issues.projectId,
      number: issues.number,
      createdAt: issues.createdAt,
      born: microIso(issues.createdAt),
      statusId: issues.statusId,
      movedAt: issues.movedAt,
    })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), among(issues.id, ids)))
    .for("update", { skipLocked: true });
  if (cards.length < ids.length) {
    const held = new Set(cards.map((card) => card.id));
    const all = await tx
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.projectId, projectId), among(issues.id, ids)));
    settled.busy = all.map(({ id }) => id).filter((id) => !held.has(id));
  }
  if (cards.length === 0) return settled;

  // Statement by statement from here on: with the cards held, nothing of theirs
  // can commit in between.
  const held = cards.map((card) => card.id);
  const events = byCard(
    await tx
      .select({
        id: issueEvents.id,
        issueId: issueEvents.issueId,
        actorId: issueEvents.actorId,
        type: issueEvents.type,
        payload: issueEvents.payload,
        createdAt: issueEvents.createdAt,
        at: microIso(issueEvents.createdAt),
      })
      .from(issueEvents)
      .where(
        and(
          eq(issueEvents.projectId, projectId),
          among(issueEvents.issueId, held),
          inArray(sql`${issueEvents.type}`, [
            ...new Set([...ACTIVITY_EVENT_TYPES, ...REPLAY_EVENT_TYPES]),
          ]),
        ),
      ),
  );
  const said = await tx
    .select({
      id: comments.id,
      issueId: comments.issueId,
      actorId: comments.authorId,
      at: microIso(comments.createdAt),
    })
    .from(comments)
    .where(
      and(eq(comments.projectId, projectId), among(comments.issueId, held)),
    );
  const edits = await revisionsOf(tx, projectId, held, said);
  const commentsOf = byCard(said);
  const editsOf = byCard(edits);
  const kept = byCard(await storedEvidence(tx, held));
  const histories = new Map(
    (
      await tx
        .select()
        .from(issueHistories)
        .where(among(issueHistories.issueId, held))
    ).map((row) => [row.issueId, row]),
  );

  const wrong: Evidence[] = [];
  const missing: Evidence[] = [];
  const replayed: Array<typeof issueHistories.$inferInsert> = [];
  const gone: number[] = [];
  for (const card of cards) {
    const own = events.get(card.id) ?? [];
    const due: Evidence[] = [];
    // A card that moved away has left its numbers behind along with the rest.
    if (card.movedAt === null) {
      const movedIn = own.reduce<MovedIn | null>(
        (latest, event) =>
          event.type === "moved_in" && event.id > (latest?.id ?? 0)
            ? event
            : latest,
        null,
      );
      const finishedAt = legacyFinishedAt(records, { ...card, movedIn });
      if (movedIn && finishedAt === null && isLegacyMove(movedIn.payload)) {
        settled.unfinishedMoves++;
      }
      const belongs = membership({ createdAt: card.born, movedIn, finishedAt });
      for (const event of own) {
        if (!belongs("event", event.id, event.at)) continue;
        const verdict = judgeActivity(event.type, event.payload);
        if (verdict === "malformed") {
          const { malformed } = settled;
          malformed.set(event.type, (malformed.get(event.type) ?? 0) + 1);
        }
        if (verdict !== "counts") continue;
        due.push({
          source: "event",
          id: event.id,
          projectId,
          issueId: card.id,
          commentId: null,
          actorId: event.actorId,
          otherProjectId: authorKeptTo(event.type, event.payload),
          at: event.at,
        });
      }
      for (const comment of commentsOf.get(card.id) ?? []) {
        if (!belongs("comment", comment.id, comment.at)) continue;
        due.push({
          ...comment,
          source: "comment",
          projectId,
          commentId: comment.id,
          otherProjectId: null,
        });
      }
      for (const edit of editsOf.get(card.id) ?? []) {
        if (!belongs("revision", edit.id, edit.at)) continue;
        due.push({
          ...edit,
          source: "revision",
          projectId,
          otherProjectId: null,
        });
      }
    }

    const difference = compare(kept.get(card.id) ?? [], due);
    wrong.push(...difference.wrong);
    missing.push(...difference.missing);
    const before = histories.get(card.id);
    let replays = false;
    if (card.movedAt !== null) {
      replays = before !== undefined;
      if (replays) gone.push(card.id);
    } else {
      const replayTypes: readonly string[] = REPLAY_EVENT_TYPES;
      const after = historyOf(
        card,
        own.filter((event) => replayTypes.includes(event.type)),
      );
      replays =
        before?.projectId !== after.projectId ||
        JSON.stringify(before.points) !== JSON.stringify(after.points);
      if (replays) replayed.push(after);
    }
    if (difference.wrong.length + difference.missing.length > 0 || replays) {
      settled.corrected.push(card.id);
    }
  }
  if (reportOnly) return settled;

  for (const source of ["event", "comment", "revision"] as const) {
    const of = (rows: Evidence[]) =>
      rows.filter((row) => row.source === source);
    await dropEvidence(
      tx,
      source,
      of(wrong).map((row) => row.id),
    );
    await putEvidence(tx, source, of(missing) satisfies EvidenceKey[]);
  }
  if (gone.length > 0) {
    await tx
      .delete(issueHistories)
      .where(inArray(issueHistories.issueId, gone));
  }
  await putHistories(tx, replayed);
  return settled;
}

async function revisionsOf(
  tx: Db,
  projectId: number,
  issueIds: readonly number[],
  said: ReadonlyArray<{ id: number; issueId: number }>,
) {
  // One kind of subject at a time, each a lookup in `revisions_subject_idx`.
  const read = (type: "issue_body" | "comment", ids: readonly number[]) =>
    ids.length === 0
      ? []
      : tx
          .select({
            id: revisions.id,
            subjectId: revisions.subjectId,
            actorId: revisions.actorId,
            at: microIso(revisions.createdAt),
          })
          .from(revisions)
          .where(
            and(
              eq(revisions.projectId, projectId),
              eq(revisions.subjectType, type),
              among(revisions.subjectId, ids),
            ),
          );
  const bodies = await read("issue_body", issueIds);
  const cardOf = new Map(said.map((comment) => [comment.id, comment.issueId]));
  const texts = await read("comment", [...cardOf.keys()]);
  return [
    ...bodies.map(({ subjectId, ...edit }) => ({
      ...edit,
      issueId: subjectId,
      commentId: null,
    })),
    ...texts.map(({ subjectId, ...edit }) => ({
      ...edit,
      issueId: cardOf.get(subjectId) as number,
      commentId: subjectId,
    })),
  ];
}

async function storedEvidence(
  tx: Db,
  issueIds: readonly number[],
): Promise<Evidence[]> {
  return tx
    .select({
      source: activityEvidence.source,
      id: activityEvidence.sourceId,
      projectId: activityEvidence.projectId,
      issueId: activityEvidence.issueId,
      commentId: activityEvidence.commentId,
      actorId: activityEvidence.actorId,
      otherProjectId: activityEvidence.otherProjectId,
      at: microIso(activityEvidence.at),
    })
    .from(activityEvidence)
    .where(among(activityEvidence.issueId, issueIds));
}

/** What is stored and should not be, and what should be and is not. */
function compare(
  stored: readonly Evidence[],
  due: readonly Evidence[],
): { wrong: Evidence[]; missing: Evidence[] } {
  const key = (row: Evidence) =>
    [
      row.source,
      row.id,
      row.projectId,
      row.commentId,
      row.actorId,
      row.otherProjectId,
      row.at,
    ].join(" ");
  const right = new Set(due.map(key));
  const there = new Set(stored.map(key));
  return {
    wrong: stored.filter((row) => !right.has(key(row))),
    missing: due.filter((row) => !there.has(key(row))),
  };
}
