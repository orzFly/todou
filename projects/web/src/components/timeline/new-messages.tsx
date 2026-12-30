import { Button } from "@orz/ui/components/button";
import { coveredFor } from "@orz/ui/hooks/scroll-insets";
import {
  VIEWPORT_CHROME_EVENT,
  viewportStrips,
} from "@orz/ui/hooks/viewport-chrome";
import { ArrowDownIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { inHandOf } from "@/lib/in-hand.ts";

/** Between the button and what it keeps off. */
const GAP = 8;
/** What is typed or scrolled goes on until it has been quiet for so long. */
const QUIET_MS = 100;

/** A phone's button for a comment, which floats over the page as well. */
const OPENER = ":not([inert]) > [data-composer-opener]";

type Strip = { top: number; foot: number };

/**
 * How far down something at `own` has to go, up where that is negative, to be
 * in `room` and off all of `taken`: the shortest way. Null with no room for it.
 */
export function wayOff(
  own: Strip,
  taken: readonly Strip[],
  room: Strip,
): number | null {
  const height = own.foot - own.top;
  const isFree = (top: number) =>
    top >= room.top &&
    top + height <= room.foot &&
    taken.every((one) => top + height <= one.top || top >= one.foot);
  const ways = [
    Math.min(own.top, room.foot - height),
    ...taken.flatMap(({ top, foot }) => [top - GAP - height, foot + GAP]),
  ]
    .filter(isFree)
    .map((top) => top - own.top);
  return ways.length === 0
    ? null
    : ways.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
}

/** The line the caret is on. A range in an empty one has no box of its own. */
function lineWritten(): Strip | null {
  const selection = window.getSelection();
  const at = selection?.focusNode;
  if (!selection || !at || selection.rangeCount === 0) return null;
  const box =
    selection.getRangeAt(0).getClientRects()[0] ??
    (at instanceof Element ? at : at.parentElement)?.getBoundingClientRect();
  return box === undefined ? null : { top: box.top, foot: box.bottom };
}

/**
 * Says that something new is at the end of the timeline, and goes there. It
 * floats over the page, and keeps off what the reader has in hand there: what
 * is written in the middle of a comment was under it (T-1311).
 */
export function NewMessages({
  page,
  onGo,
}: {
  page: () => Element | null;
  onGo: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const look = () => {
      const [el, pill, around] = [box.current, button.current, page()];
      // Under the mouse it stays: a press is on its way.
      if (!el || !pill || !around || pill.matches(":hover")) return;
      el.style.removeProperty("translate");
      const { left, right, top, bottom } = pill.getBoundingClientRect();
      const own = { top, foot: bottom };
      const { layout, shown, port } = viewportStrips();
      // A phone's keyboard leaves room for what is written and little else: it
      // waits behind that.
      if (shown.foot < layout.foot - 1) return;
      const covered = coveredFor(el);
      const room = {
        top: port.top + covered.top,
        foot: port.foot - covered.bottom,
      };
      const comment = document.querySelector(OPENER);
      const taken = [...inHandOf(around), ...(comment ? [comment] : [])]
        .filter((one) => one !== pill)
        .map((one) => one.getBoundingClientRect())
        .filter((one) => one.left < right && one.right > left)
        .map((one) => ({ top: one.top, foot: one.bottom }));
      const line = lineWritten();
      const by =
        wayOff(own, taken, room) ??
        // Taller than the window, all but the line itself has to do.
        (line === null ? null : wayOff(own, [line], room)) ??
        0;
      if (by !== 0) el.style.setProperty("translate", `0 ${by}px`);
    };
    look();
    let waiting = 0;
    const later = () => {
      window.clearTimeout(waiting);
      waiting = window.setTimeout(look, QUIET_MS);
    };
    const mounted = new AbortController();
    const { signal } = mounted;
    for (const type of ["scroll", "resize", VIEWPORT_CHROME_EVENT])
      window.addEventListener(type, later, { passive: true, signal });
    for (const type of ["focusin", "focusout", "selectionchange"])
      document.addEventListener(type, later, { signal });
    window.visualViewport?.addEventListener("resize", later, { signal });
    return () => {
      window.clearTimeout(waiting);
      mounted.abort();
    };
  }, [page]);

  return (
    <div
      ref={box}
      className="sticky bottom-36 z-10 flex h-0 items-end justify-center"
    >
      <Button
        ref={button}
        size="sm"
        className="todou-timeline-new-messages"
        onClick={onGo}
      >
        <ArrowDownIcon /> New messages
      </Button>
    </div>
  );
}
