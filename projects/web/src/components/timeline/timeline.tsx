import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import {
  formatTimestamp,
  useTimestampOptions,
} from "@orz/ui/components/timestamp";
import {
  isHoldingTarget,
  landAtBottom,
  releaseHold,
  useOwnHold,
} from "@orz/ui/hooks/scroll-insets";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import type { TimelineComment, TimelineItem } from "@todou/shared";
import { enumValue, isAction, settlementsByComment } from "@todou/shared";
import { clsx } from "clsx";
import { MessagesSquareIcon } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { projectsQuery } from "@/api/queries.ts";
import {
  mergeFolded,
  needsHead,
  remainingCount,
  shouldFollowBottom,
  useTimelineHead,
  useTimelineTail,
} from "@/api/timeline.ts";
import {
  CommentSkeleton,
  EventRowSkeleton,
  TimelineSkeleton,
} from "@/components/page-skeleton.tsx";
import {
  CommentItem,
  type Viewer,
} from "@/components/timeline/comment-item.tsx";
import { EventGroup } from "@/components/timeline/event-group.tsx";
import { EventRow } from "@/components/timeline/event-row.tsx";
import { FoldBlock } from "@/components/timeline/fold-block.tsx";
import {
  groupTimelineSides,
  hiddenRunKey,
  type RenderUnit,
} from "@/components/timeline/group-events.ts";
import { HiddenBlock } from "@/components/timeline/hidden-block.tsx";
import { NewMessages } from "@/components/timeline/new-messages.tsx";
import { useRevealedRuns } from "@/components/timeline/revealed-runs.tsx";
import {
  type Run,
  type RunUnit,
  runsOf,
  shownAt,
} from "@/components/timeline/runs.ts";
import { SpecVersionCard } from "@/components/timeline/spec-version-card.tsx";
import { TimelineSettlementsProvider } from "@/components/timeline/timeline-answers.tsx";
import {
  RunHead,
  type RunPlace,
  RunPlaceContext,
  UNDER_SENTENCE,
} from "@/components/timeline/timeline-run.tsx";
import { useCardPlace } from "@/components/timeline/use-card-place.ts";
import {
  readingAnchor,
  restoreAnchor,
  useKeepReading,
} from "@/components/timeline/use-keep-reading.ts";
import { usePlaceAcrossWidths } from "@/components/timeline/use-place-across-widths.ts";
import { useQuestionLanding } from "@/components/timeline/use-question-landing.ts";
import { useRunHeads } from "@/components/timeline/use-run-heads.ts";
import { useTimelineAnchor } from "@/components/timeline/use-timeline-anchor.ts";
import { useReportSettled } from "@/lib/card-transition.ts";
import { hasInHand, inHandOf, useKeyboardPlace } from "@/lib/in-hand.ts";
import { isQuestionLandingHash } from "@/lib/question-landing.ts";
import { parseTimelineAnchor } from "@/lib/timeline-anchors.ts";
import { useHeaderHeight } from "@/lib/use-header-height.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/** Units the first render draws, counted up from the bottom (T-602). */
const FIRST_PASS_UNITS = 6;
/** The longest idle period browsers grant, for where there are none. */
const IDLE_BUDGET_MS = 50;

/** A unit's place among the units of its run (T-1161). */
type InRun = {
  /** `null` for one that says itself who did it. */
  place: RunPlace | null;
  /**
   * What the line that joins the units of a run meets here: an icon, or a
   * card in its way. None where a unit is all there is to its run.
   */
  mark?: "icon" | "card";
  /** The strip of its run may stand over it. */
  headed?: boolean;
  starts?: boolean;
  ends?: boolean;
  /** The next one stands as close as the next in a run does. */
  close?: boolean;
};

const ALONE: InRun = { place: null };

/** A comment is a card; everything else that is done is a row with an icon. */
const markOf = (unit: RunUnit | undefined): "icon" | "card" => {
  const item =
    unit?.kind === "pending"
      ? unit.comment
      : unit?.kind === "item"
        ? unit.item
        : null;
  return item?.type === "comment" && !isAction(item) ? "card" : "icon";
};

/**
 * What the box round a unit says of its run, for the room after it and for
 * the line that goes through it (`src/css/timeline-run.css`).
 */
const unitBox = (
  { mark, headed, starts, ends, close }: InRun,
  behind?: boolean,
) => ({
  // A filled unit still behind its placeholder: laid out at full width, so
  // nothing inside it has to measure itself again when it is revealed, yet
  // taking no height.
  className: behind
    ? "invisible h-0 overflow-clip"
    : "todou-timeline-unit relative",
  "data-run-mark": mark,
  "data-run-headed": headed ? "" : undefined,
  "data-run-starts": starts ? "" : undefined,
  "data-run-ends": ends ? "" : undefined,
  "data-close": close ? "" : undefined,
});

/** Null while the skeleton or a whole-timeline failure stands in for the list. */
function endOnScreen(list: HTMLElement | null): boolean | null {
  return list === null
    ? null
    : shouldFollowBottom(
        list.getBoundingClientRect().bottom,
        window.innerHeight,
      );
}

/**
 * Has the browser forget where it had the page before that got shorter. Given
 * room again, Chromium takes the page back down to there, for as long as nothing
 * has scrolled it since; so something does, there and back.
 */
function forgetPlace(): void {
  if (!CSS.supports("overflow-anchor", "none")) return;
  window.scrollBy(0, -1);
  window.scrollBy(0, 1);
}

/** The key a unit renders under, and its identity across fills. */
function unitKey(unit: RenderUnit): string {
  if (unit.kind === "item") return `${unit.item.type}-${unit.item.id}`;
  if (unit.kind === "hidden") return hiddenRunKey(unit);
  return `group-${unit.events[0]?.id}`;
}

export function Timeline({
  slug,
  issueNumber,
  pendingComments,
  sent = 0,
  viewer = null,
  titleEdge,
  page,
}: {
  slug: string;
  issueNumber: number;
  pendingComments: Array<{ key: number; comment: TimelineComment }>;
  /** The composer's submissions so far; each one lands on the end. */
  sent?: number;
  viewer?: Viewer | null;
  /** Where the page fades out under the pinned title (`IssueReturnRow`). */
  titleEdge?: RefObject<HTMLElement | null>;
  /** All of the card that goes by with the timeline, what is above it too. */
  page?: RefObject<HTMLElement | null>;
}) {
  // The page hands over a fresh object every render; held by value here so
  // the memoized comments see the same viewer from one fill to the next.
  const viewerId = viewer?.id;
  const viewerRole = viewer?.role;
  const stableViewer = useMemo(
    () =>
      viewerId === undefined || viewerRole === undefined
        ? null
        : { id: viewerId, role: viewerRole },
    [viewerId, viewerRole],
  );
  const tail = useTimelineTail(slug, issueNumber);
  const headEnabled = needsHead(tail.data?.pages[0]);
  const head = useTimelineHead(slug, issueNumber, headEnabled);
  const hasContent = tail.data?.pages !== undefined;
  const { replace, notice } = useReadFailure(
    [tail.error, head.error],
    hasContent,
    ["timeline", slug, issueNumber],
  );
  const retryFailed = () => {
    // Only retry failing reads: a healthy half keeps its pages and position.
    if (tail.isError) void tail.refetch();
    if (head.isFetchNextPageError) {
      void head.fetchNextPage({ cancelRefetch: false });
    } else if (head.isError) {
      void head.refetch();
    }
  };
  const anchorHash = useRouterState({ select: (s) => s.location.hash });
  const atBottomRef = useRef(true);
  const [newBelow, setNewBelow] = useState(false);
  const didInitialScroll = useRef(false);
  const blockRef = useRef<HTMLDivElement>(null);
  // Chunk-insert compensation, captured at click time (T-30): the document
  // height baseline plus the adaptive verdict — block in the upper half of
  // the viewport means the reader came up from the tail, so the tail side
  // stays glued; lower half means the head side is being read, and content
  // above the seam is naturally stable without adjustment.
  const chunkAdjust = useRef<{ base: number; compensate: boolean } | null>(
    null,
  );
  const lastScrollHeight = useRef(0);
  const prevAboveCount = useRef(0);

  const { above, below } = mergeFolded(
    headEnabled ? (head.data?.pages ?? []) : [],
    tail.data?.pages ?? [],
  );
  const totalCount = tail.data?.pages.at(-1)?.total_count ?? 0;
  const remaining =
    headEnabled && head.data ? remainingCount(totalCount, above, below) : 0;
  const items: TimelineItem[] = [...above, ...below];
  const renderedCount = items.length + pendingComments.length;
  // One source for "is there a fold block in the seam": grouping and
  // rendering answering that differently would merge a run across a gap the
  // reader can still see, or leave one split under nothing at all.
  const gap = remaining > 0;

  const headerHeight = useHeaderHeight();
  // For the day an item is on, in the zone its time is written in.
  const timestamps = useTimestampOptions();
  const { isRevealed, reveal, reportHidden } = useRevealedRuns();
  // Block folds the reader has opened (T-598), by host event id. Local
  // state is enough: the component is keyed per card, so it starts empty on
  // each one, and an id that stops being a host is simply never asked about.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const toggleFolds = useCallback((hostIds: number[], open: boolean) => {
    setOpenFolds((prev) => {
      const next = new Set(prev);
      for (const id of hostIds) {
        if (open) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);
  const projects = useQuery(projectsQuery);
  const projectId = projects.data?.find((p) => p.slug === slug)?.id;
  const {
    above: unitsAbove,
    below: unitsBelow,
    hostOf,
  } = groupTimelineSides(above, below, {
    gap,
    isRevealed,
    projectId,
    isFoldExpanded: (id) => openFolds.has(id),
  });
  // Reported upward rather than recomputed there: the section line and the
  // floating bar sit above this component, and the merged item list they
  // would have to count is this component's to own.
  const stillHidden = [...unitsAbove, ...unitsBelow].reduce(
    (n, unit) => (unit.kind === "hidden" ? n + unit.comments.length : n),
    0,
  );
  useEffect(() => {
    reportHidden(stillHidden);
  }, [stillHidden, reportHidden]);

  // The map is the settlements the loaded items carry — `above` and `below`
  // merged, not the rendered units, so a comment inside a folded run finds
  // its event once expanded. Keyed on the pages (stable between renders),
  // never on the arrays `mergeFolded` rebuilds every render.
  const settlements = useMemo(
    () =>
      settlementsByComment([
        ...(headEnabled ? (head.data?.pages ?? []) : []).flatMap(
          (p) => p.items,
        ),
        ...(tail.data?.pages ?? []).flatMap((p) => p.items),
      ]),
    [headEnabled, head.data, tail.data],
  );
  // Bottom of the document, not of the list: the composer is sticky, and
  // the document end sits below its in-flow position — so this lands with
  // the last item fully visible above the composer. Held, because the images
  // above it are still arriving and push the end away (T-527).
  const keepHold = useOwnHold();
  const scrollToBottom = useCallback(() => {
    keepHold(landAtBottom());
  }, [keepHold]);
  const questionLanding = useQuestionLanding(slug, issueNumber);
  // The card has landed: a transition opening it can draw it now (T-962).
  const reportLanded = useReportSettled("card");
  const listRef = useRef<HTMLDivElement>(null);
  const around = useCallback(() => page?.current ?? listRef.current, [page]);
  // Returning to an entry the card was read on puts the reader back where
  // they left it (T-1005).
  const cardPlace = useCardPlace({
    slug,
    issueNumber,
    listRef,
    onPlace: (place) => {
      // The scroll event the placement causes arrives only next frame, and a
      // comment arriving before it would otherwise follow the end from the
      // value a fresh card starts with.
      atBottomRef.current = place.end;
      setNewBelow(false);
      reportLanded();
    },
  });
  const timelineReady = tail.isSuccess && (!headEnabled || head.isSuccess);

  // The first load renders the units nearest the bottom, where the page
  // lands, and fills in the ones above a few at a time while the page is idle
  // (T-602): 33 markdown comments rendered in one go held the main thread for
  // 1.4 s at 4× CPU throttling. `fillFrom` is the key of the topmost rendered unit; null
  // once everything is. A landing anywhere but the bottom renders it all at
  // once, since its target may sit in the part not yet filled; a place being
  // returned to starts the first pass at its unit if that sits higher.
  const unitKeys = [...unitsAbove, ...unitsBelow].map(unitKey);
  const landsElsewhere =
    parseTimelineAnchor(anchorHash ?? "") !== null ||
    isQuestionLandingHash(anchorHash ?? "") ||
    questionLanding.ownsScroll;
  const [fillFrom, setFillFrom] = useState<string | null | undefined>(
    undefined,
  );
  const [firstPass, setFirstPass] = useState<string | null>(null);
  // A place being put back stands on its unit, which has to be drawn for
  // real by then: its placeholder is another height (T-1005).
  const placingAt =
    cardPlace.placing?.unit === undefined
      ? -1
      : unitKeys.indexOf(cardPlace.placing.unit);
  const placingDrawn =
    placingAt < 0 ||
    !fillFrom ||
    placingAt >=
      Math.max(
        unitKeys.indexOf(fillFrom),
        firstPass === null ? -1 : unitKeys.indexOf(firstPass),
      );
  if (fillFrom === undefined && hasContent) {
    const bottomPass =
      landsElsewhere || unitKeys.length <= FIRST_PASS_UNITS
        ? 0
        : unitKeys.length - FIRST_PASS_UNITS;
    const arrivedAt =
      cardPlace.arrived?.unit === undefined
        ? -1
        : unitKeys.indexOf(cardPlace.arrived.unit);
    const fromAt = arrivedAt < 0 ? bottomPass : Math.min(bottomPass, arrivedAt);
    const from = fromAt === 0 ? null : (unitKeys[fromAt] ?? null);
    setFillFrom(from);
    setFirstPass(from);
  } else if (fillFrom && (landsElsewhere || !placingDrawn)) {
    setFillFrom(null);
  }
  const fillIndex =
    fillFrom && !landsElsewhere ? Math.max(0, unitKeys.indexOf(fillFrom)) : 0;
  const unfilled = new Set(unitKeys.slice(0, fillIndex));
  // Filled units stay behind their placeholders until the last one is in, so
  // the part above the first pass changes height once, not once per fill
  // (T-690). The page's hold puts the reader back after every change, but
  // only to a whole scroll step — a CSS pixel in Chromium, a device pixel in
  // Firefox — while a unit's height is anything, so each re-landing moved
  // everything on screen by a fraction of a step, and at 175% zoom that
  // shook the page until the fill was done.
  const curtained = new Set(
    fillIndex > 0 && firstPass !== null
      ? unitKeys.slice(0, Math.max(0, unitKeys.indexOf(firstPass)))
      : [],
  );
  // Read back after each synchronous fill, which re-renders before returning.
  const fill = useRef({ keys: unitKeys, index: fillIndex });
  fill.current = { keys: unitKeys, index: fillIndex };
  // Milliseconds per unit, as the last fill measured them.
  const fillRate = useRef<number | null>(null);
  useEffect(() => {
    if (fillIndex === 0) return;
    // As many units per idle period as last time's rate says will fit, in
    // one commit: every commit lays the page out again on top of its units.
    // A slow machine gets a single unit, which at 4× CPU throttling is a
    // long task on its own already.
    const run = (timeRemaining: () => number) => {
      do {
        const count =
          fillRate.current === null
            ? 1
            : Math.max(1, Math.floor(timeRemaining() / fillRate.current));
        const next = Math.max(0, fill.current.index - count);
        // Put back in this task: the hold and `useKeepReading` catch up only
        // next frame, and an input before then lets the hold go after the
        // growth is laid out, with nothing left that measured the page before.
        const anchor = listRef.current && readingAnchor(listRef.current);
        const start = performance.now();
        flushSync(() =>
          setFillFrom(next === 0 ? null : fill.current.keys[next]),
        );
        restoreAnchor(anchor);
        fillRate.current = (performance.now() - start) / count;
      } while (fill.current.index > 0 && timeRemaining() > 0);
    };
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(
        (deadline) => run(() => deadline.timeRemaining()),
        { timeout: 500 },
      );
      return () => cancelIdleCallback(id);
    }
    // Safari has no idle callbacks: a task of its own, budgeted like one.
    const id = setTimeout(() => {
      const start = performance.now();
      run(() => IDLE_BUDGET_MS - (performance.now() - start));
    }, 0);
    return () => clearTimeout(id);
  }, [fillIndex]);
  useKeepReading(listRef, fillIndex > 0);
  const atEnd = useCallback(() => endOnScreen(listRef.current) === true, []);
  usePlaceAcrossWidths(listRef, hasContent && !replace, atEnd);
  useRunHeads(listRef, titleEdge);
  const finishQuestionLanding = (error?: "unavailable" | "stalled") => {
    // revealBlock has already moved the viewport. Do not wait for a native
    // scroll event before restoring the ordinary follow-bottom policy.
    atBottomRef.current = endOnScreen(listRef.current) ?? atBottomRef.current;
    questionLanding.finish(error);
  };

  // A #comment-/#event- anchor takes over positioning (scroll + flash,
  // expanding the folded middle as needed) — see use-timeline-anchor.ts.
  const anchorActive = useTimelineAnchor(
    {
      remaining,
      isExpanding:
        tail.isPending ||
        (headEnabled && head.isPending) ||
        head.isFetchingNextPage,
      ready: timelineReady && !tail.isFetching && !head.isFetching,
      failed: tail.isError || head.isError,
      // Anchor-driven expansion skips the compensation: the document stays
      // anchored above the seam while chunks stream in, and the final
      // scrollIntoView owns the viewport once the target renders.
      expand: () => head.fetchNextPage({ cancelRefetch: false }),
      hiddenRunHolding: (commentId) => {
        for (const unit of [...unitsAbove, ...unitsBelow]) {
          if (unit.kind !== "hidden") continue;
          if (unit.comments.some((comment) => comment.id === commentId)) {
            return hiddenRunKey(unit);
          }
        }
        return null;
      },
      revealRun: reveal,
      foldHolding: (eventId) => {
        const host = hostOf.get(eventId);
        return host === undefined || openFolds.has(host) ? null : host;
      },
      // The whole group the host sits in, so its one toggle never shows a
      // group half open.
      openFold: (hostId) => {
        for (const unit of [...unitsAbove, ...unitsBelow]) {
          if (unit.kind === "group" && unit.folded?.hosts.has(hostId)) {
            toggleFolds([...unit.folded.hosts.keys()], true);
            return;
          }
        }
        toggleFolds([hostId], true);
      },
    },
    questionLanding.anchorRequest === undefined
      ? undefined
      : {
          id: questionLanding.anchorRequest,
          onComplete: () => finishQuestionLanding(),
          onUnavailable: () => finishQuestionLanding("unavailable"),
          onStalled: () => finishQuestionLanding("stalled"),
        },
    cardPlace.yieldAnchor,
  );

  useEffect(() => {
    if (
      questionLanding.latest &&
      timelineReady &&
      !tail.isFetching &&
      !head.isFetching
    ) {
      scrollToBottom();
      didInitialScroll.current = true;
      setNewBelow(false);
      finishQuestionLanding();
    }
  });

  // Initial position: where the reader left this entry, or else the bottom
  // of the newest page (chat-style), unless an anchor target owns the
  // viewport.
  const { arrived, start: startPlacing } = cardPlace;
  useLayoutEffect(() => {
    if (!didInitialScroll.current && renderedCount > 0) {
      didInitialScroll.current = true;
      // Failed question reads release live following, but are not a successful
      // latest-position fallback when the first timeline page arrives later.
      if (
        !anchorActive &&
        !questionLanding.ownsScroll &&
        !isQuestionLandingHash(anchorHash ?? "")
      ) {
        if (arrived !== null) {
          startPlacing(arrived);
        } else {
          scrollToBottom();
          reportLanded();
        }
      }
    }
  }, [
    renderedCount,
    scrollToBottom,
    anchorActive,
    anchorHash,
    questionLanding.ownsScroll,
    reportLanded,
    arrived,
    startPlacing,
  ]);
  // A card whose timeline cannot be read has landed as far as it will.
  useLayoutEffect(() => {
    if (tail.isError) reportLanded();
  }, [tail.isError, reportLanded]);

  // Insertions above the viewport must not shift what the reader sees.
  useLayoutEffect(() => {
    const doc = document.documentElement;
    // The head mounting under an already-positioned viewport (bottom or
    // anchor) is a prepend — keep the tail side glued, unconditionally.
    if (above.length > 0 && prevAboveCount.current === 0) {
      const delta = doc.scrollHeight - lastScrollHeight.current;
      if (delta > 0) window.scrollBy(0, delta);
    }
    // Chunk insert settled — apply the verdict captured at click time.
    // Consume only once the fetch settles: the fetching-state flip commits
    // first with an unchanged document, and consuming it there would leave
    // the actual insert uncompensated.
    if (chunkAdjust.current !== null && !head.isFetchingNextPage) {
      const { base, compensate } = chunkAdjust.current;
      chunkAdjust.current = null;
      const delta = doc.scrollHeight - base;
      if (compensate && delta > 0) window.scrollBy(0, delta);
    }
    prevAboveCount.current = above.length;
    lastScrollHeight.current = doc.scrollHeight;
  });

  // New items at the END while following the bottom → keep following.
  // Keyed off the last item's identity, not the count: expanding the fold
  // also grows the count, and that must not announce "new below".
  const lastPending = pendingComments[pendingComments.length - 1];
  const lastItem = items[items.length - 1];
  const lastKey = lastPending
    ? `pending-${lastPending.key}`
    : lastItem
      ? `${lastItem.type}-${lastItem.id}`
      : null;
  const prevLastKey = useRef(lastKey);
  const inHand = useRef(false);
  useKeyboardPlace();
  useLayoutEffect(() => {
    if (prevLastKey.current === null || lastKey === prevLastKey.current) return;
    const card = around();
    inHand.current = card !== null && hasInHand(card);
    // The card may be held at its end since it opened: to rest the mouse on a
    // link is no input that lets it go. Here, before the hold is told that the
    // page has grown.
    if (inHand.current && !isHoldingTarget()) releaseHold();
  }, [lastKey, around]);
  useEffect(() => {
    if (
      !questionLanding.ownsScroll &&
      lastKey !== prevLastKey.current &&
      prevLastKey.current !== null
    ) {
      // Where the last scroll left the reader, never measured here: the item
      // that just arrived has already pushed the end of the timeline down.
      if (inHand.current) {
        // Followed, it would go from under their hands (T-1309, T-1311). No
        // scroll tells where that leaves the reader, and the item may be
        // behind the composer.
        const root = document.documentElement;
        const below = root.scrollHeight - root.clientHeight - window.scrollY;
        atBottomRef.current = endOnScreen(listRef.current) === true;
        if (below > 1) setNewBelow(true);
      } else if (atBottomRef.current) {
        // An anchor or a question still held is where the untouched reader
        // was sent, and following would yank them off it (T-520).
        if (!isHoldingTarget()) scrollToBottom();
      } else {
        setNewBelow(true);
      }
    }
    prevLastKey.current = lastKey;
  }, [lastKey, scrollToBottom, questionLanding.ownsScroll]);

  // What the reader just sent lands at the end wherever they were (T-917).
  // After the effect above: a comment arrives in the same commit as the
  // count, and that effect, reading where the last scroll left the reader,
  // may have raised New messages for it. Both updates render once, so the
  // pill never shows. The flag is set by hand because the scroll event the
  // landing causes is only dispatched next frame. Starts from the count at
  // mount, so opening a card is not taken for a send.
  const prevSent = useRef(sent);
  useEffect(() => {
    if (sent === prevSent.current) return;
    prevSent.current = sent;
    scrollToBottom();
    atBottomRef.current = true;
    setNewBelow(false);
  }, [sent, scrollToBottom]);

  // The page itself scrolls, so follow-bottom hangs off the window scroll
  // position. (Scroll-to-top no longer loads anything: the head is present
  // from the start, and the fold block is the only gap-filling affordance.)
  useEffect(() => {
    let was = window.scrollY;
    const onScroll = () => {
      const root = document.documentElement;
      const at = window.scrollY;
      // Further up, and yet as far down as it goes: an editor is often lower
      // than the comment it stands in for. What came next took it from under
      // the reader's hands without anybody following it (T-1311).
      const isShorter =
        at < was && root.scrollHeight - root.clientHeight - at < 1;
      was = at;
      const card = around();
      if (isShorter && card !== null && inHandOf(card).length > 0)
        forgetPlace();
      const atEnd = endOnScreen(listRef.current);
      if (atEnd === null) return;
      atBottomRef.current = atEnd;
      if (atEnd) setNewBelow(false);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [around]);

  const onLoadMore = useCallback(() => {
    const blockTop =
      blockRef.current?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
    chunkAdjust.current = {
      base: document.documentElement.scrollHeight,
      compensate: blockTop < window.innerHeight / 2,
    };
    // Successive clicks can outrun the isFetchingNextPage flip; without
    // this the second call cancels and re-issues the in-flight request
    // instead of piggybacking on it.
    head.fetchNextPage({ cancelRefetch: false });
  }, [head.fetchNextPage]);

  const renderItem = (item: TimelineItem, run: InRun, behind?: boolean) => {
    const type = enumValue(item.type, "timeline item type");
    return (
      <div
        key={`${type}-${item.id}`}
        data-unit={`${type}-${item.id}`}
        {...unitBox(run, behind)}
      >
        <RunPlaceContext value={run.place}>
          {item.type === "comment" ? (
            <CommentItem
              slug={slug}
              issueNumber={issueNumber}
              comment={item}
              viewer={stableViewer}
            />
          ) : item.type === "event" ? (
            <>
              <EventRow event={item} slug={slug} issueNumber={issueNumber} />
              {item.event_type === "spec_pushed" && (
                <SpecVersionCard
                  slug={slug}
                  issueNumber={issueNumber}
                  payload={item.payload}
                />
              )}
            </>
          ) : (
            <div className={clsx("todou-timeline-unknown", UNDER_SENTENCE)}>
              {`Unknown timeline item: ${type}`}
            </div>
          )}
        </RunPlaceContext>
      </div>
    );
  };

  // Merged runs (T-92) render as one collapsed row. A `#event-N` permalink
  // whose target sits inside a group must force it open — the sub-row is
  // the anchor element, and it only exists once expanded.
  const anchorTarget = parseTimelineAnchor(anchorHash ?? "");
  const anchorEventId =
    anchorTarget?.kind === "event" ? anchorTarget.id : undefined;
  // Shaped as what fills it: a comment's frame for a comment, a row for
  // everything drawn as one — an event, a merged run, a folded run of hidden
  // comments, a `/me` line.
  const placeholder = (unit: RenderUnit, key: string, run: InRun) => (
    <div key={key} {...unitBox(run)} data-unfilled>
      {unit.kind === "item" &&
      unit.item.type === "comment" &&
      !isAction(unit.item) ? (
        <CommentSkeleton />
      ) : (
        <EventRowSkeleton />
      )}
    </div>
  );
  const renderUnit = (unit: RenderUnit, run: InRun): ReactNode[] => {
    const key = unitKey(unit);
    if (unfilled.has(key)) return [placeholder(unit, key, run)];
    if (!curtained.has(key)) return [renderContent(unit, key, run)];
    // The unit keeps its own key, so revealing it does not remount it.
    return [
      placeholder(unit, `${key}-placeholder`, run),
      renderContent(unit, key, run, true),
    ];
  };
  const renderContent = (
    unit: RenderUnit,
    key: string,
    run: InRun,
    behind?: boolean,
  ) => {
    if (unit.kind === "item") return renderItem(unit.item, run, behind);
    if (unit.kind === "hidden") {
      return (
        <div key={key} data-unit={key} {...unitBox(run, behind)}>
          <HiddenBlock
            count={unit.comments.length}
            onReveal={() => reveal(key)}
          />
        </div>
      );
    }
    return (
      <div key={key} data-unit={key} {...unitBox(run, behind)}>
        <RunPlaceContext value={run.place}>
          <EventGroup
            family={unit.family}
            events={unit.events}
            slug={slug}
            issueNumber={issueNumber}
            anchorEventId={anchorEventId}
            folded={unit.folded}
            undoneBy={unit.undoneBy}
            onToggleFold={() => {
              const { folded } = unit;
              if (folded)
                toggleFolds([...folded.hosts.keys()], !folded.expanded);
            }}
          />
        </RunPlaceContext>
      </div>
    );
  };

  // The timeline is a grid of one column, a row to each thing in it, so that
  // the head of a run can lie over the rows the run takes and every unit is
  // still a child of the list (T-1161). `RunHead` says why.
  const cells: ReactNode[] = [];
  let line = 1;
  const put = (cell: ReactNode) => {
    cells.push(cell);
    line += 1;
  };
  const day = (at: string) => formatTimestamp(at, "date", timestamps);
  const putRuns = (units: readonly RunUnit[]) => {
    const runs = runsOf(units);
    // All that somebody did, in one row.
    const isRow = (run: Run | undefined) =>
      run?.author != null &&
      run.units.length === 1 &&
      markOf(run.units[0]) === "icon";
    runs.forEach((whole, r) => {
      const { author, units: items, from, to } = whole;
      const joined = author !== null && items.length > 1;
      // A comment has its author in its own head, and what they did after it
      // goes on from there. The strip only stands in for that.
      const standIn = author !== null && markOf(items[0]) === "card";
      const headed = joined && !standIn;
      const first = line;
      const headAt = cells.push(null) - 1;
      let shown = "";
      items.forEach((unit, i) => {
        const at = shownAt(unit) ?? "";
        // The head says the day, until midnight goes by.
        const dated = i > 0 && day(at) !== day(shown);
        shown = at;
        const ends = i === items.length - 1;
        const run: InRun = joined
          ? {
              place: !headed && i === 0 ? null : dated ? "datetime" : "time",
              mark: markOf(unit),
              headed: headed || i > 0,
              starts: headed && i === 0,
              ends,
              close: !ends,
            }
          : isRow(whole) && isRow(runs[r + 1])
            ? { ...ALONE, close: true }
            : ALONE;
        if (unit.kind !== "pending") {
          for (const cell of renderUnit(unit, run)) put(cell);
          return;
        }
        put(
          <div key={`pending-${unit.key}`} {...unitBox(run)}>
            <RunPlaceContext value={run.place}>
              <CommentItem
                slug={slug}
                issueNumber={issueNumber}
                comment={unit.comment}
                pending
              />
            </RunPlaceContext>
          </div>,
        );
      });
      const opens = items[0];
      if (author === null || !(headed || standIn) || opens === undefined) {
        return;
      }
      cells[headAt] = (
        <RunHead
          key={`run-${opens.kind === "pending" ? `pending-${opens.key}` : unitKey(opens)}`}
          author={author}
          from={from}
          to={to}
          rows={`${first} / ${line}`}
          standIn={standIn}
        />
      );
    });
  };

  if (replace) {
    return (
      <LoadFailure
        orientation="horizontal"
        icon={MessagesSquareIcon}
        message="Couldn't load the timeline"
        detail={replace}
        onRetry={retryFailed}
        retrying={tail.isFetching || head.isFetching}
      />
    );
  }
  if (!hasContent) return <TimelineSkeleton />;

  if (questionLanding.error) {
    put(
      <LoadFailure
        key="question-landing"
        message={
          questionLanding.error === "unavailable"
            ? "This question is no longer available."
            : "Couldn't locate questions."
        }
        onRetry={questionLanding.retry}
        detail={questionLanding.detail}
        retrying={questionLanding.retrying}
        className="mb-3"
      />,
    );
  }
  if (notice) {
    put(
      <RefreshFailure
        key="refresh-failure"
        what="the timeline"
        detail={notice}
        onRetry={retryFailed}
        retrying={tail.isFetching || head.isFetching}
        className="mb-3"
      />,
    );
  }
  if (headEnabled && head.isPending) put(<TimelineSkeleton key="head" />);
  const pending = pendingComments.map(
    ({ key, comment }): RunUnit => ({ kind: "pending", key, comment }),
  );
  // What the fold block stands for is not known, so no run goes across it.
  if (gap) {
    putRuns(unitsAbove);
    put(
      <div key="fold" ref={blockRef} className="todou-timeline-unit">
        <FoldBlock
          remaining={remaining}
          loading={head.isFetchingNextPage}
          onLoadMore={onLoadMore}
        />
      </div>,
    );
    putRuns([...unitsBelow, ...pending]);
  } else {
    putRuns([...unitsAbove, ...unitsBelow, ...pending]);
  }

  return (
    // Native scroll anchoring would fight the manual insert compensation
    // above, adjusting the viewport a second time for the same insertion. What
    // it would do for a change of width is `usePlaceAcrossWidths`.
    <TimelineSettlementsProvider settlements={settlements}>
      <div>
        <div
          ref={listRef}
          // What a strip stands over lands clear of it.
          className="todou-timeline relative grid grid-cols-[minmax(0,1fr)] [overflow-anchor:none] [&_[data-run-headed]_[id^=comment-]]:scroll-mt-15 [&_[data-run-headed]_[id^=event-]]:scroll-mt-15"
          style={
            {
              "--row-top": `${headerHeight}px`,
              // Said outright: a head finds its run by these lines.
              gridTemplateRows: `repeat(${line - 1}, auto)`,
            } as CSSProperties
          }
          data-testid="timeline-scroll"
        >
          {cells}
        </div>
        {newBelow && (
          <NewMessages
            page={around}
            onGo={() => {
              scrollToBottom();
              setNewBelow(false);
            }}
          />
        )}
      </div>
    </TimelineSettlementsProvider>
  );
}
