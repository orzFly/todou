import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import type { Issue } from "@todou/shared";
import { clsx } from "clsx";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useState,
} from "react";
import { issueTitleText } from "@/components/shared/issue-title.tsx";
import { PinnedEdge } from "@/components/shared/pinned-edge.tsx";
import {
  CompactIssueIdentity,
  IssueReturnLink,
} from "@/components/shared/return-link.tsx";
import { STICKY_CAP } from "@/components/shared/sticky-cap.ts";
import { SM_UP } from "@/lib/breakpoints.ts";
import type { Collection } from "@/lib/layout.ts";
import { smoothly } from "@/lib/smoothly.ts";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";

/**
 * How much of the heading is still below the header when the mirror takes its
 * place. Nothing is drawn in its last pixels, 11 of them at the most: they are
 * the room under its last line. Waiting for those to go as well left a stretch
 * of scrolling with no title and no ✕ anywhere (T-1016).
 */
const HEADING_SPENT = 12;

/**
 * The title mirror, which appears once the real heading has scrolled away and
 * reserves no space until it does.
 *
 * It holds a copy of the back control too (T-461): the real one travels with
 * the heading and leaves with it, so without this copy a reader who has
 * scrolled has nothing to go back with. Not on a phone, where the header's own
 * nav keeps a back control pinned at every scroll position and a second one
 * here would put two arrows on screen at once.
 */
export function IssueReturnRow({
  slug,
  issue,
  watchTarget,
  rowRef,
  mirror,
  controls,
  close,
  backTo = null,
  edgeRef,
}: {
  slug: string;
  issue: Issue;
  watchTarget: RefObject<HTMLElement | null>;
  /**
   * Measure the inner row, which keeps its height even when the wide-screen
   * host takes no space, so timeline jumps still clear the title mirror.
   */
  rowRef?: RefObject<HTMLDivElement | null>;
  /**
   * A control at the row's right edge that mirrors one further up the page
   * (the reveal eye).
   */
  mirror?: ReactNode;
  /**
   * Controls the row carries for a reader who has scrolled (T-800): on a
   * phone, Status and Details.
   *
   * Both of these and `mirror` sit outside the `aria-hidden` half. That half
   * is a copy of the heading and the back link, which the document still
   * holds; a control here is reached here, so it has to be in the tree a
   * screen reader reads and the keyboard tabs through.
   */
  controls?: ReactNode;
  /**
   * The ✕ of a card beside its collection, at the row's far end
   * (T-936). The heading carries no back control then, so neither does its
   * mirror.
   */
  close?: ReactNode;
  /** Where the mirror's back control goes, as the heading's (T-936). */
  backTo?: Collection | null;
  /** The fade under the row, whose strength the timeline has a say in. */
  edgeRef?: RefObject<HTMLDivElement | null>;
}) {
  const headerHeight = useHeaderHeight();
  const carriesBack = useMediaQuery(SM_UP) && close === undefined;
  const [shown, setShown] = useState(false);

  // From the header's real foot, where the row's own place is a pixel up under
  // it: that pixel of the heading is behind the header, and out of sight.
  const spentAt = headerHeight + BORDER_OVERLAP + HEADING_SPENT;
  useEffect(() => {
    const target = watchTarget.current;
    if (target === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setShown(!entry.isIntersecting),
      { rootMargin: `-${spentAt}px 0px 0px 0px`, threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [spentAt, watchTarget]);

  const state = shown ? "shown" : "hidden";
  const row = (
    // Zero-height at every width since T-461 moved the back control out: with
    // nothing left that is visible before the heading scrolls, a reserved row
    // was 2.5rem of blank pushing the card down on arrival.
    // Under the header wherever the header is: it follows the visual
    // viewport's top and, on a phone, slides away on scroll (T-585).
    <div
      data-header-follow=""
      data-makes-room="gone"
      className={clsx(
        "sticky top-[calc(var(--row-top)+var(--orz-vv-top,0px)-var(--orz-header-hide,0px))] z-30 -mx-2 h-0",
        STICKY_CAP,
      )}
      style={{ "--row-top": `${headerHeight}px` } as CSSProperties}
    >
      <div
        ref={rowRef}
        data-testid="issue-return-row"
        data-state={state}
        // Shown, the row and all in it take the pointer as the page does, and
        // set nothing of their own: `pointer-events: auto` in here would keep
        // them live under an open menu, whose layer takes the page off the
        // pointer by what `<body>` hands down. A tap on the title that was
        // only to close the menu then scrolled the page to its top (T-1128).
        className={clsx(
          "todou-issue-return-row relative flex items-center",
          !shown && "pointer-events-none",
        )}
      >
        <div
          aria-hidden
          // Opacity leaves a button tabbable: without this the reveal eye and
          // the back copy would sit in the tab order of a bar nobody can see.
          // Fading rather than unmounting is what makes the attribute
          // necessary. What `aria-hidden` costs is nothing here: everything in
          // this bar is a copy of something the document still holds further
          // up the page, reachable by tab and by screen reader whether or not
          // it is in view.
          inert={!shown}
          data-testid="floating-title-bar"
          data-state={state}
          data-vt-instant=""
          // `relative` is what the gutter copy hangs off, and it has to be
          // written rather than inherited: this half starts where the title
          // does, while the row around it is `-mx-2` with the gutter in its
          // padding. Hidden, the half is moved up, which makes a containing
          // block of its own, so without this the arrow would measure from a
          // different box in each of the two states.
          //
          // The controls beside it are as wide as they like down to its last
          // third, and past that the status is cut (T-1251).
          className="todou-issue-return-row-title relative flex min-w-[30%] flex-1 items-center"
          // On the half, never on the row: scroll-to-top is what this mirror
          // offers in place of the heading it replaced. The two controls it
          // carries go somewhere else entirely and stop the click here
          // themselves, which is the arrangement the reveal eye already used.
          onClick={() => window.scrollTo({ top: 0, behavior: smoothly() })}
        >
          {/* Where the heading's own stands, or the arrow jumps sideways as
              the two swap over (T-476). */}
          {carriesBack && (
            <IssueReturnLink
              slug={slug}
              collection={backTo}
              scale="compact"
              gutter
              mirrored
            />
          )}
          <CompactIssueIdentity
            slug={slug}
            number={issue.number}
            title={issueTitleText(issue)}
            untitled={issue.title === ""}
            className="flex-1"
          />
        </div>
        {(mirror !== undefined ||
          controls !== undefined ||
          close !== undefined) && (
          <div
            // Hidden with the row and for the same reason: a control in a
            // bar nobody can see must not be in the tab order. Outside the
            // half, so a press here is never the row's scroll to the top.
            inert={!shown}
            data-testid="issue-return-row-controls"
            data-state={state}
            data-with-close={close === undefined ? undefined : ""}
            data-vt-instant=""
            className="todou-issue-return-row-controls flex min-w-0 items-center"
          >
            {mirror}
            {controls}
            {close}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <>
      {row}
      {/* Not in the row, which stands over all else that is pinned: a strip
          under the title lies over this, and has a fade of its own. */}
      <div
        data-header-follow=""
        data-makes-room="gone"
        data-state={state}
        className="todou-issue-return-row-edge sticky top-[calc(var(--row-top)+var(--title-mirror)+var(--orz-vv-top,0px)-var(--orz-header-hide,0px))] z-5 -mx-px h-0"
        style={{ "--row-top": `${headerHeight}px` } as CSSProperties}
      >
        <PinnedEdge edgeRef={edgeRef} />
      </div>
    </>
  );
}
