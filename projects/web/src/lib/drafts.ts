/**
 * Text a reader has typed but not sent, kept in this browser's
 * `localStorage` so a reload or a closed tab does not take it (T-800). A
 * comment box keeps its draft per card, a question card its unsubmitted
 * answers per question comment.
 *
 * Each value is stored with the moment it was last written. One left alone
 * for longer than `MAX_AGE` is deleted the next time it is read rather than
 * kept for ever: a draft nobody came back to in a month is not one anybody
 * is coming back to.
 *
 * Storage that is missing, full or refused (private browsing, a policy) and
 * a value that does not parse are all "no draft": a draft is a convenience,
 * and nothing it fails to do may break the box it belongs to.
 */

/** How long a draft lasts unread and unwritten. */
export const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

type Stored<T> = { v: 1; at: number; value: T };

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** A comment box's key: by the card's id, which a rename or move keeps. */
export const commentDraftKey = (issueId: number) =>
  `todou:draft:v1:comment:${issueId}`;

/** A question card's key: by the comment that asked. */
export const questionsDraftKey = (commentId: number) =>
  `todou:draft:v1:questions:${commentId}`;

export function readDraft<T>(key: string, now = Date.now()): T | null {
  const store = storage();
  if (store === null) return null;
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: Stored<T>;
  try {
    parsed = JSON.parse(raw) as Stored<T>;
  } catch {
    dropDraft(key);
    return null;
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.v !== 1 ||
    typeof parsed.at !== "number" ||
    !("value" in parsed)
  ) {
    dropDraft(key);
    return null;
  }
  if (now - parsed.at > MAX_AGE) {
    dropDraft(key);
    return null;
  }
  return parsed.value;
}

export function writeDraft<T>(key: string, value: T, now = Date.now()): void {
  const store = storage();
  if (store === null) return;
  const stored: Stored<T> = { v: 1, at: now, value };
  try {
    store.setItem(key, JSON.stringify(stored));
  } catch {
    // Full or refused: the draft lives on in the box until it is sent.
  }
}

export function dropDraft(key: string): void {
  const store = storage();
  if (store === null) return;
  try {
    store.removeItem(key);
  } catch {
    // Refused: a stale draft is dropped again on its next read.
  }
}
