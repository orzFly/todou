/**
 * The wait a card's opening and closing transition holds its new screen for
 * (T-962), so the switch of layout is drawn once, finished.
 *
 * Between the browser capturing the old screen and the update callback
 * returning, nothing is painted: the reader goes on seeing the screen as it
 * was before the click. The update returns once the page it switched to says
 * it stands where it will stay — the card on its landing, the collection back
 * in place — or once `SETTLE_LIMIT_MS` has passed since the move began.
 *
 * And until the old screen is captured, no other commit may change the DOM:
 * closing a card rewrites the collection's history entry, and each rewrite
 * loads the address again, which without this commits the switch of layout
 * before the capture and leaves the transition nothing to play.
 */

import { useCallback, useRef } from "react";

/** How long a move holds the screen at most, from the click. */
export const SETTLE_LIMIT_MS = 400;

/** What the transition waits for: the card opened, or the collection returned to. */
export type SettleKind = "card" | "collection";

type Wait = { done: Promise<void>; finish: () => void };

function holdFor(ms: number, onFinish: (wait: Wait) => void): Wait {
  let resolve!: () => void;
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait: Wait = {
    done,
    finish: () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      onFinish(wait);
      resolve();
    },
  };
  timer = setTimeout(wait.finish, ms);
  return wait;
}

let settle: (Wait & { kind: SettleKind }) | null = null;
let capture: Wait | null = null;

/**
 * A move with a transition begins: wait for `kind` to report. Any earlier
 * wait ends here, so a second click never stands behind the first.
 */
export function expectSettle(kind: SettleKind): void {
  settle?.finish();
  capture?.finish();
  settle = {
    ...holdFor(SETTLE_LIMIT_MS, (wait) => {
      if (settle?.done === wait.done) settle = null;
    }),
    kind,
  };
  capture = holdFor(SETTLE_LIMIT_MS, (wait) => {
    if (capture?.done === wait.done) capture = null;
  });
}

/** The page of `kind` stands where it will stay. */
export function reportSettled(kind: SettleKind): void {
  if (settle?.kind === kind) settle.finish();
}

/** A move is waiting for its page to report. */
export function awaitingSettle(): boolean {
  return settle !== null;
}

/** Ends when the move's page has reported, at the limit, or at once with no move. */
export function settled(): Promise<void> {
  return settle?.done ?? Promise.resolve();
}

/** The move's update has been called: the browser has its old screen. */
export function markCaptured(): void {
  capture?.finish();
}

/** Ends once the old screen of a move is captured, at the limit, or at once with no move. */
export function afterCapture(): Promise<void> {
  return capture?.done ?? Promise.resolve();
}

/**
 * `reportSettled(kind)` for a page that reports once, the first time it is
 * placed: a report made later, for its own reasons, would end the wait of a
 * move it has nothing to do with.
 */
export function useReportSettled(kind: SettleKind): () => void {
  const reported = useRef(false);
  return useCallback(() => {
    if (reported.current) return;
    reported.current = true;
    reportSettled(kind);
  }, [kind]);
}
