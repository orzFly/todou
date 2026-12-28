import { holdRevealed, revealBlock } from "@orz/ui/hooks/scroll-insets";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useReportSettled } from "@/lib/card-transition.ts";
import {
  anchorElementId,
  parseTimelineAnchor,
} from "@/lib/timeline-anchors.ts";

/** What the anchor needs from the folded timeline (T-30). */
export type GapExpansion = {
  /** Items still folded between head and tail (0 = nothing left to load). */
  remaining: number;
  isExpanding: boolean;
  expand: () => void;
  /**
   * The revealed-run key holding this comment id, if a loaded run does
   * (T-281). Null when no run holds it — it may be visible already, or
   * still behind the paging gap.
   */
  hiddenRunHolding?: (commentId: number) => string | null;
  /** Open that run, so the target renders on the next pass. */
  revealRun?: (key: string) => void;
  /**
   * The collapsed block host that folded this event away (T-598), if one
   * did. Null once that host is open — the event is back in place.
   */
  foldHolding?: (eventId: number) => number | null;
  /** Open that host, putting the event back where it happened. */
  openFold?: (hostId: number) => void;
  /** Initial reads settled; a paging error is not evidence of deletion. */
  ready?: boolean;
  failed?: boolean;
};

type AnchorRequest = {
  id: number;
  onComplete: () => void;
  onUnavailable: () => void;
  onStalled: () => void;
};

/**
 * Drive `#comment-<id>` / `#event-<id>` anchors (T-38): once the target is
 * rendered, reveal it, flash a highlight, and hold it there while the rest of
 * the card loads (T-520); while it isn't, expand the
 * folded middle (T-30) one chunk at a time from the gap's head side until
 * the target's chunk is in. The anchor → element contract (anchorElementId)
 * stays as it was.
 *
 * A hidden run is the second reason a target may not be rendered (T-281),
 * and it is checked before the paging gap: the placeholder does not show
 * the ids it stands for, so a permalink followed from elsewhere would land
 * on a line that says nothing about where its target went.
 *
 * A block fold is the third (T-598): a reference or an undone edge a block
 * group absorbed has no row until its host is opened. Also checked before
 * the gap, for the same reason. Once the target lands `doneFor` stops this
 * effect, so a reader who folds the group again keeps it folded.
 *
 * The two channels chain without any coordination between them. A comment
 * that is both unloaded and hidden arrives through the gap expansion first,
 * becomes a placeholder, and is opened by the run channel on a later pass —
 * this effect has no dependency array and re-decides every render.
 *
 * Revealing needs no `stall` guard the way expanding does: a run that is
 * open stays open, so the check cannot ask for the same thing twice.
 *
 * `yieldToPlace` stands the anchor aside for the place the reader left the
 * entry at (T-1005): they followed the anchor here once, read on, and want
 * to come back to where they read to. The target it was set for counts as
 * landed, so a different one later is followed as usual.
 *
 * Returns whether an anchor is being targeted, so the caller can skip its
 * default scroll-to-bottom.
 */
export function useTimelineAnchor(
  gap: GapExpansion,
  request?: AnchorRequest,
  yieldToPlace = false,
): boolean {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const target = parseTimelineAnchor(hash ?? "");
  // A question landing names its target itself, and lands ahead of a place.
  const standAside = yieldToPlace && request === undefined;
  const doneFor = useRef<string | null>(null);
  const stall = useRef<{ key: string; remaining: number } | null>(null);
  const releaseHold = useRef<() => void>(() => {});
  // The card has landed, on its target or as near as it can get (T-962).
  const reportLanded = useReportSettled("card");

  useEffect(() => () => releaseHold.current(), []);

  // Every render re-checks after pages, hidden runs, and hash changes.
  useEffect(() => {
    if (!target) {
      releaseHold.current();
      doneFor.current = null;
      stall.current = null;
      return;
    }
    const elementId = anchorElementId(target);
    const key = `${elementId}:${request?.id ?? "direct"}`;
    if (doneFor.current === key) return;
    // A new target: the old one is no longer where the reader is headed.
    releaseHold.current();
    if (standAside) {
      doneFor.current = key;
      stall.current = null;
      return;
    }
    const el = document.getElementById(elementId);
    // A card opened again is drawn from what was read of it before, and read
    // once more meanwhile: a target that is there is landed on at once, for the
    // transition that opened the card does not wait that long (T-1177).
    if (el === null && request && (!gap.ready || gap.isExpanding)) return;
    if (el) {
      doneFor.current = key;
      // Reveal uses the existing floating-bar/composer scroll insets.
      revealBlock(el);
      // The whole card, not the timeline: the issue body and the attachment
      // list above it load late too, and push the target down just as far.
      releaseHold.current = holdRevealed(el, document.body);
      reportLanded();
      request?.onComplete();
      return;
    }
    const run =
      target.kind === "comment"
        ? (gap.hiddenRunHolding?.(target.id) ?? null)
        : null;
    const host =
      target.kind === "event" ? (gap.foldHolding?.(target.id) ?? null) : null;
    if (run !== null) {
      gap.revealRun?.(run);
    } else if (host !== null) {
      gap.openFold?.(host);
    } else if (gap.failed) {
      // Let the existing timeline Retry resume this cursor.
      stall.current = null;
      reportLanded();
    } else if (!gap.isExpanding) {
      if (gap.remaining > 0) {
        if (
          stall.current?.key === key &&
          stall.current.remaining === gap.remaining
        ) {
          if (gap.ready) {
            reportLanded();
            request?.onStalled();
          }
          return;
        }
        stall.current = { key, remaining: gap.remaining };
        gap.expand();
      } else if (gap.ready) {
        reportLanded();
        request?.onUnavailable();
      }
    }
  });

  return target !== null && !standAside;
}
