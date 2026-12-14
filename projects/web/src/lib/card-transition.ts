/**
 * The wait a card's opening and closing transition holds its new screen for
 * (T-962), so the switch of layout is drawn once, finished.
 *
 * Between the browser capturing the old screen and the update callback
 * returning, nothing is painted: the reader goes on seeing the screen as it
 * was before the click. Opening a card, the update first waits for the reads
 * the opening sent (T-971), so the card commits with its data rather than as
 * a skeleton that fills in and moves afterwards. Then it returns once the page
 * it switched to says it stands where it will stay — the card on its landing,
 * the collection back in place. Both waits share one `SETTLE_LIMIT_MS` from
 * the moment the move began.
 *
 * Rendering the card is not inside the limit. It runs as one task, which no
 * timer can cut short: a card whose reads came back in time is drawn whole,
 * however long that takes, and switches later than the limit — but once.
 *
 * And until the old screen is captured, no other commit may change the DOM:
 * closing a card rewrites the collection's history entry, and each rewrite
 * loads the address again, which without this commits the switch of layout
 * before the capture and leaves the transition nothing to play.
 */

import { useCallback, useRef } from "react";

/**
 * How long a move waits at most, from its start, for its reads and then for
 * its page to report; the time spent rendering the page is not counted.
 */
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

let settle: (Wait & { kind: SettleKind; ready?: Promise<void> }) | null = null;
let capture: Wait | null = null;

/**
 * A move with a transition begins: wait for `kind` to report, and before the
 * page renders, for `ready` — the reads the page needs to land. Any earlier
 * wait ends here, so a second click never stands behind the first.
 */
export function expectSettle(kind: SettleKind, ready?: Promise<unknown>): void {
  settle?.finish();
  capture?.finish();
  settle = {
    ...holdFor(SETTLE_LIMIT_MS, (wait) => {
      if (settle?.done === wait.done) settle = null;
    }),
    kind,
    // A failed read holds nothing up: the page renders its error as it would
    // have without the wait.
    ready: ready?.then(
      () => {},
      () => {},
    ),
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

/** The router, as far as its commits go. */
export type CommitHost = {
  startViewTransition: (update: () => Promise<void>) => unknown;
  /** Puts the window at the top once the page has rendered; the router's own. */
  _scroll: { next: boolean };
};

/**
 * Every commit of the router goes through here. One that plays a card's
 * transition renders once the reads its move sent are in, and holds its new
 * screen until the page it switched to reports where it stands; and while such
 * a transition has started but its old screen is not captured yet, every other
 * commit waits, so the capture is of the screen the reader is looking at.
 */
export function holdCommits(host: CommitHost): void {
  const start = host.startViewTransition;
  host.startViewTransition = async (update) => {
    await afterCapture();
    // Called while the router is still deciding means no transition plays:
    // the browser only ever calls a transition's update later, after capture.
    let deciding = true;
    const done = start(async () => {
      if (deciding) return update();
      if (settle?.kind === "card") topBeforeRender(host._scroll);
      markCaptured();
      const wait = settled();
      const ready = settle?.ready;
      if (ready !== undefined) await Promise.race([ready, wait]);
      await update();
      await wait;
    });
    deciding = false;
    return done;
  };
}

/**
 * The router puts the window at the top once a page has rendered, and a card
 * whose data is already in lands in that same commit: the router's top would
 * undo the landing. Opening a card, the top comes first instead, behind the
 * captured old screen, and the router's own is skipped. Not where the address
 * names a place in the page, which the router does not put at the top either.
 */
function topBeforeRender(scroll: { next: boolean }): void {
  if (!scroll.next || window.location.hash !== "") return;
  scroll.next = false;
  window.scrollTo(0, 0);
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
