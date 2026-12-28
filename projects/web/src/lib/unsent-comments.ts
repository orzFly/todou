import type { CommentKind } from "@todou/shared";
import { useCallback, useSyncExternalStore } from "react";
import {
  draftKeys,
  dropDraft,
  readDraft,
  unsentCommentKey,
  writeDraft,
} from "@/lib/drafts.ts";
import type { FailureMessage } from "@/lib/failure-toast.ts";

/**
 * Comments that were sent and are not on their card (T-1231, T-1238): the ones
 * on their way, and the ones that did not get there. The box is emptied as a
 * comment leaves it, so this holds the only copy of the words.
 *
 * Each is kept in the browser under a key of its own, from before its request
 * goes out until its card shows it or the reader throws it away: a reload in
 * between is one no browser on iOS asks about. A key of its own, and not the
 * box's draft, because that has one place for each card, which another tab on
 * the card writes over.
 */
export type UnsentComment = {
  id: string;
  /** What a box holds to send it again. */
  text: string;
  /** While it is on its way: what the server was sent. */
  sent?: Sent;
  /** Why it is not on the card; `detail` in the words of what refused it. */
  refused?: Refusal;
};

export type Sent = {
  body: string;
  kind: CommentKind;
  at: string;
  /** The newest comment the page knew of on the card; null if it knew none. */
  after: number | null;
};

export type Refusal = { message: FailureMessage; detail: string | null };

/**
 * A card, as its unsent comments are kept: by its id, or by its address where
 * there is no id, and then for as long as the page lives.
 */
export type UnsentCard = number | string;

export const unsentCard = (
  slug: string,
  issueNumber: number,
  issueId: number | undefined,
): UnsentCard => issueId ?? `${slug}/${issueNumber}`;

type Flight = { row: number; landed: () => void };

/** What this page is sending, with the number of its row in the timeline. */
const flying = new Map<string, Flight>();
/** What the browser would not keep, which lives as long as the page. */
const loose = new Map<string, { card: UnsentCard; entry: UnsentComment }>();
/** What was refused on this page and no box has been given back yet. */
const returned = new Set<string>();
/** What this page is finding out the fate of. */
const settling = new Set<string>();

const listeners = new Set<() => void>();
const tell = () => {
  for (const notify of listeners) notify();
};

let made = 0;
/** Sorts as they were made. */
function newId(): string {
  made += 1;
  const nth = (made % 1296).toString(36).padStart(2, "0");
  const tag = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
  return `${Date.now().toString(36)}${nth}-${tag}`;
}
let rows = 0;

function put(card: UnsentCard, entry: UnsentComment): void {
  const { id, ...kept } = entry;
  if (typeof card === "number" && writeDraft(unsentCommentKey(card, id), kept))
    loose.delete(id);
  else loose.set(id, { card, entry });
  tell();
}

/** It is on the card, or the reader is done with it. */
export function dropUnsent(card: UnsentCard, id: string): void {
  loose.delete(id);
  returned.delete(id);
  if (typeof card === "number") dropDraft(unsentCommentKey(card, id));
  tell();
}

function read(card: UnsentCard): UnsentComment[] {
  const found = new Map<string, UnsentComment>();
  if (typeof card === "number") {
    const prefix = unsentCommentKey(card, "");
    for (const key of draftKeys(prefix)) {
      const kept = readDraft<Omit<UnsentComment, "id">>(key);
      if (typeof kept?.text !== "string") continue;
      const id = key.slice(prefix.length);
      found.set(id, { ...kept, id });
    }
  }
  for (const [id, { card: at, entry }] of loose)
    if (at === card) found.set(id, entry);
  return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

const lockName = (id: string) => `todou:unsent:${id}`;

/** Held for as long as a page is sending it, which a page that dies lets go. */
function holdLock(id: string): () => void {
  let landed = () => {};
  const flight = new Promise<void>((resolve) => {
    landed = resolve;
  });
  // An http origin has none.
  void navigator.locks?.request(lockName(id), () => flight).catch(() => {});
  return landed;
}

/** Runs `act` once no page is sending it. */
async function alone(id: string, act: () => Promise<void>): Promise<void> {
  let asked = false;
  const once = () => {
    asked = true;
    return act();
  };
  try {
    await navigator.locks?.request(lockName(id), once);
  } catch {
    // Refused, as locks are where storage is.
  }
  if (!asked) await once();
}

/** Keeps a comment that is about to be sent; its id. */
export function sendUnsent(card: UnsentCard, text: string, sent: Sent): string {
  const id = newId();
  // Before it is written down, where another tab asks for the lock.
  const landed = holdLock(id);
  rows += 1;
  flying.set(id, { row: rows, landed });
  put(card, { id, text, sent });
  return id;
}

/** The card shows it. */
export function landUnsent(card: UnsentCard, id: string): void {
  const flight = flying.get(id);
  flying.delete(id);
  dropUnsent(card, id);
  flight?.landed();
}

/** It did not get there. */
export function refuseUnsent(
  card: UnsentCard,
  id: string,
  refused: Refusal,
): void {
  const flight = flying.get(id);
  flying.delete(id);
  const entry = read(card).find((one) => one.id === id);
  if (entry !== undefined) {
    returned.add(id);
    put(card, { id, text: entry.text, refused });
  }
  flight?.landed();
}

/** What a box still holds of a submission that failed, kept as its own. */
export function keepUnsent(
  card: UnsentCard,
  text: string,
  refused: Refusal,
): UnsentComment {
  const entry = { id: newId(), text, refused };
  put(card, entry);
  return entry;
}

/** Thrown away, and wanted after all. */
export const restoreUnsent = put;

/** Whether `id` came back on this page and no box has been offered it. */
export const takeReturned = (id: string): boolean => returned.delete(id);

/** Whether the page has something of the card's that a reload would take. */
export const isLoose = (card: UnsentCard): boolean =>
  [...loose.values()].some((one) => one.card === card);

/**
 * The comments a page was sending as it went away. The request may have gone
 * through all the same, so `onCard` says whether the card has it; where it does
 * not, it is one that did not get there.
 */
export function settleUnsent(
  card: UnsentCard,
  onCard: (sent: Sent) => Promise<boolean>,
): void {
  for (const { id, sent } of read(card)) {
    if (sent === undefined || flying.has(id) || settling.has(id)) continue;
    settling.add(id);
    void alone(id, async () => {
      // The page that was sending it may have been told by now.
      const now = read(card).find((one) => one.id === id);
      if (now?.sent === undefined) return;
      if (await onCard(now.sent)) dropUnsent(card, id);
      else
        refuseUnsent(card, id, {
          message: `Couldn't send the ${now.sent.kind}`,
          detail: null,
        });
    }).finally(() => settling.delete(id));
  }
}

export type Unsent = {
  /** On their way from this page. */
  sending: (UnsentComment & { sent: Sent; row: number })[];
  /** Not on their way. */
  waiting: UnsentComment[];
  /** Which are on their way from a page that is gone, or from another tab. */
  unsure: string;
};

const NONE: Unsent = { sending: [], waiting: [], unsure: "" };
let last: { card: UnsentCard; all: string; unsent: Unsent } | undefined;

/** What is unsent on `card`: the same object for as long as nothing changes. */
export function unsentOn(card: UnsentCard): Unsent {
  const entries = read(card);
  if (entries.length === 0) return NONE;
  const all = JSON.stringify(entries.map((e) => [flying.get(e.id)?.row, e]));
  if (last?.card === card && last.all === all) return last.unsent;
  const unsent: Unsent = { sending: [], waiting: [], unsure: "" };
  for (const entry of entries) {
    const row = flying.get(entry.id)?.row;
    if (entry.sent === undefined) unsent.waiting.push(entry);
    else if (row === undefined) unsent.unsure += `${entry.id} `;
    else unsent.sending.push({ ...entry, sent: entry.sent, row });
  }
  last = { card, all, unsent };
  return unsent;
}

export function useUnsent(card: UnsentCard): Unsent {
  return useSyncExternalStore(
    useCallback((notify) => {
      listeners.add(notify);
      // Another tab on the card.
      window.addEventListener("storage", notify);
      return () => {
        listeners.delete(notify);
        window.removeEventListener("storage", notify);
      };
    }, []),
    () => unsentOn(card),
  );
}
