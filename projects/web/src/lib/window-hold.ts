import { releaseHold } from "@orz/ui/hooks/scroll-insets";
import type { AnyRouter } from "@tanstack/react-router";

/** Inputs that hand the page to the reader; the set `@orz/ui`'s landing hold uses. */
const READER_INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"];

/**
 * Put the window back where the reader left the page on this history entry,
 * and keep it there while the page goes on arriving, until their first input
 * or until the entry is another one (T-1005, T-1139). Ends by itself with
 * `letGo`, or by the returned function without it.
 *
 * `put` scrolls the window; it runs at once and again on every change of the
 * page's size. `stands` says whether the entry still names the place.
 */
export function holdWindow(
  router: Pick<AnyRouter, "history" | "subscribe">,
  {
    put,
    stands,
    letGo,
  }: { put: () => void; stands: () => boolean; letGo: () => void },
): () => void {
  // One hold on the page at a time; the end hold of a card that opened
  // here before would put the window back on the end.
  releaseHold();
  put();
  const controller = new AbortController();
  // The page goes on growing after the first placement: the units above a
  // card's first pass, highlighted code, images, the attachment list.
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(put);
  observer?.observe(document.body);
  // The router puts the window at the top, or on the address's hash, once
  // its render lands; in the same emit, so the frame between never paints.
  const stopRendered = router.subscribe("onRendered", put);
  // A page's sticky header registers its inset after the layout effects.
  let frame = requestAnimationFrame(() => {
    frame = 0;
    put();
  });
  const index = router.history.location.state.__TSR_index;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer?.disconnect();
    stopRendered();
    if (frame !== 0) cancelAnimationFrame(frame);
    controller.abort();
    stopEntry();
  };
  const end = () => {
    if (stopped) return;
    stop();
    letGo();
  };
  // By what the entry says as well as by its index: an address opened from
  // outside the page makes an entry without state, which the router counts
  // as index 0, the same as the one a page opened in a new tab is on. The
  // reader touches nothing in the page on that way, so no input lets the
  // hold go either (T-1129).
  const stopEntry = router.history.subscribe(() => {
    if (router.history.location.state.__TSR_index !== index || !stands()) end();
  });
  // Firefox fires no event for the address the page is already on: the
  // window scrolls, and the entry has lost its state.
  if (window.history.state !== null) {
    window.addEventListener(
      "scroll",
      () => {
        if (window.history.state === null) end();
      },
      { passive: true, signal: controller.signal },
    );
  }
  for (const type of READER_INPUTS) {
    window.addEventListener(type, end, {
      capture: true,
      passive: true,
      signal: controller.signal,
    });
  }
  return stop;
}
