import type { QueryKey } from "@tanstack/react-query";
import { clsx } from "clsx";
import {
  type ComponentProps,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { GroupHeader } from "@/components/shared/group-header.tsx";
import { PinnedEdge } from "@/components/shared/pinned-edge.tsx";
import { useRegisterReturnArea } from "@/components/shared/return-context.tsx";
import type { PaneHost } from "@/lib/pane-host.ts";
import { WINDOW_REGION } from "@/lib/return-view.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { headerBottom, useHeaderHeight } from "@/lib/use-header-height.ts";
import { HOLDS_LIST, useListHold } from "@/lib/use-list-hold.ts";
import { usePinnedEdges } from "@/lib/use-pinned-edges.ts";

/**
 * Where the group heads pin: under the app header, plus the toolbar once it
 * floats. Both inputs are measured rather than named in CSS — the header gains
 * a row on narrow viewports, and no breakpoint knows how high the toolbar is
 * in a skin. Exported for tests.
 */
export function groupStickyTop(
  headerHeight: number,
  toolbarHeight: number,
  toolbarFloats: boolean,
): number {
  return headerHeight + (toolbarFloats ? toolbarHeight : 0);
}

const toolbarFloats = () => window.matchMedia("(min-width: 640px)").matches;

/**
 * The rows a reading position is remembered against (T-407), read out of the
 * DOM rather than from a query: it is the laid-out element that the sampler
 * measures, not the item, and the rows sit inside their groups, behind the
 * page's own Suspense boundary. `data-return-id` carries an issue's database
 * id; the rows come back in document order.
 */
function returnRows(
  root: HTMLElement | null,
): { id: string; element: HTMLElement }[] {
  if (root === null) return [];
  const found = root.querySelectorAll<HTMLElement>("[data-return-id]");
  return [...found].flatMap((element) => {
    const id = element.dataset.returnId;
    return id === undefined || id === "" ? [] : [{ id, element }];
  });
}

/**
 * What a project's list, its trash and the inbox all stand in (T-1141): one
 * bar, which floats over the rows but on a phone, and under it the groups of
 * rows, whose heads (`IssueListHead`) pin below the bar. It scrolls with the
 * window, or in the shell's pane, and says so to the return view.
 */
export function IssueListFrame({
  pane,
  region,
  drawnFrom,
  title,
  bar,
  className,
  children,
}: {
  /** The pane it scrolls in; with the window where left out. */
  pane?: PaneHost;
  /** What its reading position goes by in the pane. */
  region: string;
  /** What the server says that its rows are drawn from; see `useListHold`. */
  drawnFrom: readonly QueryKey[];
  /** The page's name for a screen reader, where the bar draws none. */
  title?: string;
  /** Its toolbar, or a `SelectionBar`. */
  bar: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  // Neither sticky offset here can be a constant, so the bar takes the measured
  // header height and the group heads take the sum. Summing is exact because
  // the bar pins at the header's own bottom edge; T-167's 1px strip of list
  // came from pinning it at 56 while the header ended at 57. In the pane the
  // rows scroll in its column, whose top is already below the header.
  const windowHeader = useHeaderHeight();
  const headerHeight = pane === undefined ? windowHeader : 0;
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useListHold(rootRef, drawnFrom);
  usePinnedEdges(rootRef);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const toolbar = barRef.current;
    if (!root || !toolbar) return;
    const measure = () => {
      const top = groupStickyTop(
        headerHeight,
        toolbar.getBoundingClientRect().height,
        toolbarFloats(),
      );
      root.style.setProperty("--group-sticky-top", `${top}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => {
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [headerHeight]);

  const header = useShellHeader();
  // One region for the whole page: a group is not a scrolling element of its
  // own — only its head pins.
  //
  // The offset is measured when it is asked for, not carried in a ref the
  // effect above fills: an anchor captured against one offset and restored
  // against another lands that much out (T-407).
  const scroller = pane?.scroller;
  useRegisterReturnArea({
    region: scroller === undefined ? WINDOW_REGION : region,
    element: () => scroller?.current ?? null,
    rows: () => returnRows(rootRef.current),
    inset: () =>
      groupStickyTop(
        scroller === undefined ? headerBottom(header.current) : 0,
        barRef.current?.getBoundingClientRect().height ?? 0,
        toolbarFloats(),
      ),
    axis: "y",
  });

  return (
    <div ref={rootRef} className={clsx("todou-issue-list", className)}>
      <div
        ref={barRef}
        style={{ top: headerHeight }}
        className="todou-issue-list-bar sm:sticky sm:z-30"
      >
        {title !== undefined && <h1 className="sr-only">{title}</h1>}
        {bar}
        <PinnedEdge className="max-sm:hidden" />
      </div>
      {children}
    </div>
  );
}

/**
 * A group's head, pinned under the bar while its rows go by.
 *
 * Outside the head's rounded top corners sit two transparent notches; rows
 * passing behind a pinned head show their own border and background through
 * them. The square-cornered shell carries the pin so those notches always fall
 * back to the page colour, the same backdrop the gaps between groups have
 * (T-167).
 */
export function IssueListHead(props: ComponentProps<typeof GroupHeader>) {
  return (
    <div
      data-header-follow=""
      {...HOLDS_LIST}
      className="todou-issue-list-head sticky z-20"
      style={{
        top: "calc(var(--group-sticky-top, 56px) + var(--orz-vv-top, 0px) - var(--orz-header-hide, 0px))",
      }}
    >
      <div className="todou-issue-list-head-ground">
        <GroupHeader {...props} />
      </div>
      <PinnedEdge />
    </div>
  );
}
