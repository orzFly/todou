/**
 * The changes to cards that this page has drawn and the server has not yet
 * answered, in the order they were made (T-1120).
 *
 * One change alone needs no more than a snapshot to go back to. Two at once
 * do: the first one's snapshot is older than the second, so going back to it
 * takes the second off the screen as well, and a read answered between the
 * two shows the card without the one still on its way. So a change that is
 * refused is taken out from under the ones made after it, and what a write
 * or the change feed would read again waits until every change is answered.
 */

import { notifyManager, type QueryClient } from "@tanstack/react-query";
import type { Label, Status, UserRef } from "@todou/shared";
import type { Invalidation } from "@/api/useUserEvents.ts";

/** One change to one card, or to every card of a selection (T-707, T-775). */
export type CardChange = {
  slug: string;
  issueNumbers: readonly number[];
  change:
    | { kind: "status"; status: Status }
    | { kind: "label"; label: Label; add: boolean }
    | { kind: "assignee"; user: UserRef; add: boolean };
};

export type DrawnChange = {
  what: CardChange;
  /** Writes the change into the cache as it stands; returns what undoes it. */
  draw: () => () => void;
  undraw: () => void;
  answered: boolean;
};

type Log = {
  drawn: DrawnChange[];
  held: Invalidation[];
  /** The last write under way to each place, by `afterEarlier`'s names. */
  tails: Map<string, Promise<unknown>>;
};

const logs = new WeakMap<QueryClient, Log>();

function logOf(client: QueryClient): Log {
  let log = logs.get(client);
  if (log === undefined) {
    log = { drawn: [], held: [], tails: new Map() };
    logs.set(client, log);
  }
  return log;
}

const waiting = (log: Log | undefined) =>
  (log?.drawn ?? []).filter((change) => !change.answered);

/** Puts a change on the screen ahead of the server. */
export function drawChange(
  client: QueryClient,
  what: CardChange,
  draw: DrawnChange["draw"],
): DrawnChange {
  // One notification for every page written (T-959). Each write notifies in a
  // task of its own, and a board would draw the change once for each.
  const undraw = notifyManager.batch(draw);
  const change = { what, draw, undraw, answered: false };
  logOf(client).drawn.push(change);
  return change;
}

/** Takes back a change the server refused, and only that one. */
export function undrawChange(client: QueryClient, change: DrawnChange): void {
  const { drawn } = logOf(client);
  const at = drawn.indexOf(change);
  if (at === -1) return;
  const [, ...later] = drawn.splice(at);
  notifyManager.batch(() => {
    change.undraw();
    // Each of these covered up a state that held the refused change.
    for (const next of later) next.undraw = next.draw();
  });
  drawn.push(...later);
}

/**
 * Notes that the server has answered `change`, which leaves `stale` to be
 * read again. Returns the reads to make now: none while another change is
 * still out, since the answer would not have it.
 */
export function settleChange(
  client: QueryClient,
  change: DrawnChange | undefined,
  stale: readonly Invalidation[],
): Invalidation[] {
  const log = logOf(client);
  log.held.push(...stale);
  if (change !== undefined) change.answered = true;
  if (waiting(log).length > 0) return [];
  log.drawn = [];
  return log.held.splice(0);
}

/** What a drawn change is drawn on, by the first part of the key. */
const DRAWN_ON: readonly unknown[] = ["issues", "issue", "inbox"];

/**
 * Whether a read the change feed asks for has to wait for a change still on
 * its way. One that does is made when the last of them is answered.
 */
export function holdRead(client: QueryClient, read: Invalidation): boolean {
  const log = logs.get(client);
  if (log === undefined || waiting(log).length === 0) return false;
  if (!DRAWN_ON.includes(read.key[0])) return false;
  log.held.push(read);
  return true;
}

/** Whether a label or a person ticked on this card is still on its way. */
export const isTickWaiting = (
  client: QueryClient,
  slug: string,
  issueNumber: number,
): boolean =>
  waiting(logs.get(client)).some(
    ({ what }) =>
      what.change.kind !== "status" &&
      what.slug === slug &&
      what.issueNumbers.includes(issueNumber),
  );

/**
 * Sends a write once the earlier ones to the same places are answered. Two
 * requests under way at once may reach the server in either order, which only
 * matters where one takes back what the other did.
 */
export function afterEarlier<T>(
  client: QueryClient,
  places: readonly string[],
  send: () => Promise<T>,
): Promise<T> {
  const { tails } = logOf(client);
  const earlier = places.flatMap((place) => tails.get(place) ?? []);
  const sent =
    earlier.length === 0 ? send() : Promise.allSettled(earlier).then(send);
  for (const place of places) tails.set(place, sent);
  const done = () => {
    for (const place of places) {
      if (tails.get(place) === sent) tails.delete(place);
    }
  };
  sent.then(done, done);
  return sent;
}
