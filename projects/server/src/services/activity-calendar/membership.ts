import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

export type ActivitySource = "event" | "comment" | "revision";

/** moving_since is still readable; moved_at is the permanent tombstone. */
export function activityLiveCandidatePredicate(columns: {
  deletedAt: SQLWrapper;
  movedAt: SQLWrapper;
}): SQL {
  return sql`(${columns.deletedAt} IS NULL AND ${columns.movedAt} IS NULL)`;
}

/** The card's latest `moved_in`: the greatest id, never the latest time. */
export type MovedIn = { id: number; payload: unknown };

type Payload = Record<string, unknown>;

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;

const MANIFEST = "activity_imported_max_ids";

/** Written before moves recorded what they had copied (`copyIssueTree`). */
export function isLegacyMove(payload: unknown): boolean {
  return isObject(payload) && !Object.hasOwn(payload, MANIFEST);
}

/** The highest id copied from each table; null where nothing was. */
type Manifest = Record<ActivitySource, number | null>;

/**
 * All three fields or nothing. Missing, null and a number mean three different
 * things, and a manifest that is malformed or of a later version never falls
 * back to the rules for a move without one.
 */
function manifestOf(payload: Payload): Manifest | null {
  const raw = payload[MANIFEST];
  if (!isObject(raw) || raw.v !== 1) return null;
  const { events, comments, revisions } = raw;
  const isMax = (value: unknown): value is number | null =>
    value === null || isId(value);
  return isMax(events) && isMax(comments) && isMax(revisions)
    ? { event: events, comment: comments, revision: revisions }
    : null;
}

/**
 * The highest comment id a legacy move copied, 0 for none, or null when its map
 * does not say. The map is source id to TARGET id.
 */
function legacyCommentMax(payload: Payload): number | null {
  const map = isObject(payload.id_map) ? payload.id_map.comments : undefined;
  if (!isObject(map)) return null;
  let max = 0;
  for (const [from, to] of Object.entries(map)) {
    if (!/^[1-9][0-9]*$/.test(from) || !isId(to)) return null;
    max = Math.max(max, to);
  }
  return max;
}

/**
 * Whether a row happened to the card in the project it is in now, rather than
 * before it moved here. Rows that were copied keep their times, so a copied one
 * and a new one can be of the same microsecond: ids decide, table by table.
 *
 * Instants are `microIso` text, which orders as time does.
 */
export function membership(card: {
  createdAt: string;
  movedIn: MovedIn | null;
  /** From `legacyFinishedAt`; only a legacy move is asked for it. */
  finishedAt: string | null;
}): (source: ActivitySource, id: number, at: string) => boolean {
  const { createdAt, movedIn, finishedAt } = card;
  if (movedIn === null) return (_source, _id, at) => at >= createdAt;
  const { payload } = movedIn;
  if (!isObject(payload)) return () => false;
  if (!isLegacyMove(payload)) {
    const manifest = manifestOf(payload);
    if (manifest === null) return () => false;
    return (source, id) =>
      id > (manifest[source] ?? 0) && (source !== "event" || id > movedIn.id);
  }
  const commentMax = legacyCommentMax(payload);
  return (source, id, at) => {
    if (source === "event") return id > movedIn.id;
    if (source === "comment") return commentMax !== null && id > commentMax;
    // Leaves out what was written between the copy and the end of the move,
    // which cannot be told from what was copied.
    return finishedAt !== null && at > finishedAt;
  };
}

/** A finished move, as the system database's `issue_moves` has it. */
export type MoveRecord = {
  token: string;
  projectId: number;
  number: number | null;
  state: string;
  finishedAt: string | null;
};

/** When a legacy move of this card ended, if its record bears that out. */
export function legacyFinishedAt(
  records: readonly MoveRecord[],
  card: { projectId: number; number: number; movedIn: MovedIn | null },
): string | null {
  const payload = card.movedIn?.payload;
  if (!isLegacyMove(payload)) return null;
  const record = records.find(
    (move) =>
      move.token === (payload as Payload).move_token &&
      move.projectId === card.projectId &&
      move.number === card.number &&
      move.state === "done",
  );
  return record?.finishedAt ?? null;
}
