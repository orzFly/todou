import { cn } from "@orz/ui";
import { Pane } from "@orz/ui/components/pane";
import {
  DelayedSkeleton,
  DelayedSkeletonProvider,
  Skeleton,
} from "@orz/ui/components/skeleton";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { useRouterState } from "@tanstack/react-router";
import { Suspense, useMemo, useRef, useState } from "react";
import { HomeSidebar } from "@/components/home/home-sidebar.tsx";
import { InboxPanel } from "@/components/inbox/inbox-panel.tsx";
import { InboxSkeleton } from "@/components/page-skeleton.tsx";
import { useReturnOrigin } from "@/components/shared/return-context.tsx";
import { TAILWIND_XL_UP } from "@/lib/breakpoints.ts";
import { HOME_ROUTE, useDockCard } from "@/lib/dock-history.ts";
import { INBOX_TABS, type InboxTab } from "@/lib/return-view.ts";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";

/** The two columns' widths, which the page beside them is laid out around. */
const LEFT_FULL = "w-60";
const LEFT_STRIP = "w-14";
const MIDDLE = "w-[26rem]";

/**
 * The home page's dock (T-904): the left column of places and the inbox,
 * beside whatever the shell's `<main>` shows: nothing on home, the card or
 * its spec opened from here.
 *
 * It belongs to the shell rather than to a page, so moving from one card to
 * the next leaves it mounted and the inbox where it was scrolled. The window
 * scrolls the page, as it always has; the dock stays under the header and
 * each of its columns scrolls on its own.
 *
 * `ready` is whether the account is known. Until it is, the dock holds its
 * shape and asks for nothing, as the page beside it does (T-265).
 */
export function Dock({ ready }: { ready: boolean }) {
  const headerHeight = useHeaderHeight();
  const full = useMediaQuery(TAILWIND_XL_UP);
  return (
    <div
      data-header-follow=""
      data-dock=""
      className="sticky flex self-start"
      style={{
        top: belowHeader(headerHeight),
        // Tucked under the header's border at rest as well as pinned. Resting
        // on the header's edge, a pixel below where it pins, the whole dock
        // rose that pixel as the page began to scroll (T-931).
        marginTop: -BORDER_OVERLAP,
        // A pixel short of the window's foot. The window's scroll range rounds
        // the page's height to a whole pixel, so scrolled to its end a page
        // can stop up to half a pixel short of the foot, and it would push a
        // dock that reached the foot up by as much.
        height: `calc(100dvh - ${headerHeight + BORDER_OVERLAP}px)`,
      }}
    >
      {/* A wait of its own: a page arriving beside it shows the page's. */}
      <DelayedSkeletonProvider>
        <Suspense fallback={<DockSkeleton full={full} />}>
          {ready ? <DockColumns full={full} /> : <DockSkeleton full={full} />}
        </Suspense>
      </DelayedSkeletonProvider>
    </div>
  );
}

/**
 * The inbox's tab. Home's address names it; beside a card, whose address
 * does not, it is the one home last named, or after a reload the one the
 * card's entry was opened from (T-407's origin).
 */
function useDockTab(): InboxTab {
  const homeTab = useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest?.routeId !== HOME_ROUTE) return null;
      const asked = (deepest.search as { tab?: unknown }).tab;
      return INBOX_TABS.find((key) => key === asked) ?? "all";
    },
  });
  const origin = useReturnOrigin();
  const [kept, setKept] = useState<InboxTab>(
    () =>
      homeTab ??
      (origin?.target.kind === "inbox" ? origin.tab : undefined) ??
      "all",
  );
  if (homeTab !== null && homeTab !== kept) setKept(homeTab);
  return homeTab ?? kept;
}

function DockColumns({ full }: { full: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const current = useDockCard();
  const tab = useDockTab();
  const dock = useMemo(() => ({ scroller, current, tab }), [current, tab]);
  return (
    <>
      <Pane
        purpose="sidebar"
        className={cn("flex shrink-0 flex-col", full ? LEFT_FULL : LEFT_STRIP)}
      >
        <HomeSidebar
          variant={full ? "full" : "strip"}
          inboxCurrent
          className="flex min-h-0 flex-1 flex-col"
          scrollerClassName={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain pt-6 pb-4",
            full ? "px-2" : "px-1",
          )}
        />
      </Pane>
      <div
        ref={scroller}
        data-dock-inbox=""
        className={cn(
          "shrink-0 overflow-y-auto overscroll-contain px-2 pt-4 pb-6",
          MIDDLE,
        )}
      >
        <InboxPanel dock={dock} />
      </div>
    </>
  );
}

const SIDEBAR_ROWS = ["a", "b", "c", "d", "e", "f"];

function DockSkeleton({ full }: { full: boolean }) {
  return (
    <>
      <DelayedSkeleton
        className={cn(
          "shrink-0 space-y-3 pt-6",
          full ? cn(LEFT_FULL, "px-5") : cn(LEFT_STRIP, "px-4.5"),
        )}
      >
        {SIDEBAR_ROWS.map((id) => (
          <div key={id} className="flex h-5 items-center gap-2">
            <Skeleton className="size-5 shrink-0" />
            {full && <Skeleton className="h-4 flex-1" />}
          </div>
        ))}
      </DelayedSkeleton>
      <div className={cn("shrink-0 px-2 pt-4", MIDDLE)}>
        <InboxSkeleton />
      </div>
    </>
  );
}
