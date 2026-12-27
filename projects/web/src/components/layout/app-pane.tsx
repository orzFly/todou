import { Pane, PaneGroup } from "@orz/ui/components/pane";
import {
  DelayedSkeleton,
  DelayedSkeletonProvider,
  Skeleton,
} from "@orz/ui/components/skeleton";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { useQuery } from "@tanstack/react-query";
import { CatchBoundary, useRouter } from "@tanstack/react-router";
import { clsx } from "clsx";
import {
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { projectQuery } from "@/api/queries.ts";
import { VersionFooter } from "@/components/footer.tsx";
import { HomeSidebar } from "@/components/home/home-sidebar.tsx";
import { PlacesSheet } from "@/components/home/places-sheet.tsx";
import { InboxPanel } from "@/components/inbox/inbox-panel.tsx";
import { placeAboveLines } from "@/components/issue/above-line.ts";
import {
  InboxSkeleton,
  listSkeletonKind,
  PageSkeleton,
} from "@/components/page-skeleton.tsx";
import { reportSettled } from "@/lib/card-transition.ts";
import {
  useInboxTab,
  useListSearch,
  useWaitingListSearch,
} from "@/lib/collection-view.ts";
import { useColumnScrollbar } from "@/lib/column-scrollbar.ts";
import { statusOf } from "@/lib/http-status.ts";
import {
  type Collection,
  coversCollection,
  type Layout,
  useOpenCard,
} from "@/lib/layout.ts";
import { COLUMN_W } from "@/lib/layout-width.ts";
import type { PaneHost } from "@/lib/pane-host.ts";
import { useSkinShell } from "@/lib/skin-shell.ts";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";
import { BoardPage } from "@/pages/board.tsx";
import { ProjectIssueListPage, TrashView } from "@/pages/issue-list.tsx";
import { ProjectMissing } from "@/pages/project-layout.tsx";

/**
 * The shell's pane (T-904, T-936): the sidebar and a collection, beside
 * whatever `<main>` shows, or waiting undrawn under a card alone (T-965).
 * Named apart from orz's `Pane`, which draws each of its columns.
 *
 * It belongs to the shell rather than to a page, so opening a card from the
 * collection, moving from one card to the next and closing the card again
 * all leave the collection mounted, with its filters and where it was
 * scrolled. The window scrolls the card, as it always has; the pane stays
 * under the header and each of its columns scrolls on its own.
 *
 * `ready` is whether the account is known. Until it is, the pane holds its
 * shape and asks for nothing, as the page beside it does (T-265).
 */
export function AppPane({
  ready,
  layout,
  hidden = false,
}: {
  ready: boolean;
  layout: Layout;
  hidden?: boolean;
}) {
  const headerHeight = useHeaderHeight();
  const shell = useSkinShell();
  // For a skin: the board runs to the window's right edge here as it does in
  // `<main>` on its own. Not under a card in its place, which hides it.
  const fillsViewport =
    layout.collection?.kind === "board" && !coversCollection(layout);
  return (
    <PaneGroup
      data-header-follow=""
      data-pane=""
      data-fills-viewport={fillsViewport ? "" : undefined}
      className={clsx("sticky self-start", hidden ? "hidden" : "flex")}
      style={{
        top: belowHeader(headerHeight),
        // Tucked under the header's border at rest as well as pinned. Resting
        // on the header's edge, a pixel below where it pins, the whole pane
        // rose that pixel as the page began to scroll (T-931).
        marginTop: -BORDER_OVERLAP,
        // A pixel short of the window's foot. The window's scroll range rounds
        // the page's height to a whole pixel, so scrolled to its end a page
        // can stop up to half a pixel short of the foot, and it would push a
        // pane that reached the foot up by as much.
        height: `calc(100dvh - ${headerHeight + BORDER_OVERLAP}px)`,
      }}
    >
      {/* A wait of its own: a page arriving beside it shows the page's. */}
      <DelayedSkeletonProvider>
        {layout.sidebar ? (
          <Pane
            variant="sidebar"
            data-vt="sidebar"
            className="flex shrink-0 flex-col"
            style={{ width: shell.sidebarWidth }}
          >
            {ready ? (
              <>
                <HomeSidebar
                  className="flex min-h-0 flex-1 flex-col"
                  scrollerClassName="todou-home-sidebar-places min-h-0 flex-1 overflow-y-auto overscroll-contain"
                />
                <VersionFooter className="todou-app-pane-footer shrink-0" />
              </>
            ) : (
              <SidebarSkeleton />
            )}
          </Pane>
        ) : null}
        {layout.collection === null ? null : (
          <CollectionColumn
            key={collectionKey(layout.collection)}
            ready={ready}
            collection={layout.collection}
            layout={layout}
          />
        )}
      </DelayedSkeletonProvider>
    </PaneGroup>
  );
}

function collectionKey(collection: Collection): string {
  return collection.kind === "inbox"
    ? "inbox"
    : `${collection.kind}:${collection.slug}`;
}

/**
 * The collection's column: as wide as the pane leaves it while it is
 * browsed, a column of its own once a card stands beside it. The board is
 * always as wide as it can be.
 */
function CollectionColumn({
  ready,
  collection,
  layout,
}: {
  ready: boolean;
  collection: Collection;
  layout: Layout;
}) {
  const board = collection.kind === "board";
  const beside = layout.card === "beside";
  const scrollbar = useColumnScrollbar(ready && !board, { atWindow: !beside });
  const scroller = scrollbar.viewport;
  const current = useOpenCard();
  const { contentMaxWidth } = useSkinShell();
  usePinnedRow(scroller, beside);
  useReportUncovered(coversCollection(layout));
  const pane = useMemo<PaneHost>(
    () => ({ scroller, current }),
    [scroller, current],
  );
  // The places are a sheet away where the card has taken their room.
  const lead = layout.sidebar ? undefined : <PlacesSheet />;
  const content = ready ? (
    collection.kind === "inbox" ? (
      <Suspense fallback={<CollectionSkeleton collection={collection} />}>
        <InboxCollection pane={pane} lead={lead} />
      </Suspense>
    ) : (
      <ProjectCollection slug={collection.slug} board={board}>
        <Suspense fallback={<CollectionSkeleton collection={collection} />}>
          {collection.kind === "list" ? (
            <ListCollection slug={collection.slug} pane={pane} lead={lead} />
          ) : (
            <BoardPage slug={collection.slug} pane={pane} />
          )}
        </Suspense>
      </ProjectCollection>
    )
  ) : (
    <CollectionSkeleton collection={collection} />
  );
  return (
    // The pane's column, which the scrollbar is drawn in, and in it the one
    // that scrolls.
    <div
      ref={scrollbar.slot}
      data-vt="collection"
      className={clsx(
        // Down by the pixel the group is tucked under the header and by the
        // one its seam takes, which would be hidden there.
        "relative min-w-0 flex-col md:mt-0.5",
        beside ? "todou-app-pane-column--joined shrink-0" : "flex-1",
        // The sidebar stays beside such a card, so only the collection goes.
        layout.card === "framed" ? "hidden" : "flex",
      )}
      style={beside ? { width: COLUMN_W } : undefined}
    >
      <div
        ref={scroller}
        data-pane-collection={collection.kind}
        className={clsx(
          "todou-app-pane min-h-0 flex-1 overscroll-contain",
          board
            ? "todou-app-pane--collection-board flex flex-col overflow-auto"
            : ["overflow-y-auto", scrollbar.className],
          beside && "todou-app-pane--joined",
        )}
      >
        {board ? (
          content
        ) : (
          // As wide as a page's content beside the sidebar, `<main>`'s less
          // the column's side padding, and centred in it; the scrollbar stays
          // at the pane's edge. Unlimited beside the card, and there either
          // way, so the collection is the same elements when a card opens or
          // closes. The top padding is this layer's rather than the column's:
          // a sticky element pins inside its scroller's padding, so the list's
          // toolbar would pin that far below the column's top edge, and the
          // rows scrolled past would show above it (T-979).
          <div
            className="todou-app-pane-content mx-auto w-full"
            style={
              beside || contentMaxWidth === Number.POSITIVE_INFINITY
                ? undefined
                : { maxWidth: contentMaxWidth - 32 }
            }
          >
            {content}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Keep the row a card opens from, or the row of the card closing, at the
 * height it stood at while the collection changes width under it (T-936).
 * Narrowed to a column the rows wrap again, and every row above the one the
 * reader just clicked would push it down out of their sight.
 *
 * Measured as the router sets off, before anything has moved; put back in
 * the commit that changes the width, which runs inside the view transition's
 * update, so its new picture already has the row where it was.
 *
 * The inbox lets the closing card's row go in that same commit (T-994). The
 * row after it then takes its place, and is kept at its height, so the rows
 * under it close up and those above it stay where the reader left them.
 *
 * Before the row is kept, every row's labels are settled on the line they
 * take at the new width (T-1008).
 */
function usePinnedRow(
  scroller: RefObject<HTMLElement | null>,
  beside: boolean,
) {
  const router = useRouter();
  const pinned = useRef<Pinned | null>(null);
  const wasBeside = useRef(beside);
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        pinned.current = null;
        const root = scroller.current;
        if (root === null) return;
        const row = rowOpening(root, toLocation.pathname) ?? rowOpen(root);
        const id = row?.dataset.returnId;
        if (row === null || id === undefined) return;
        const rows = [
          ...root.querySelectorAll<HTMLElement>("[data-return-id]"),
        ];
        const at = rows.indexOf(row);
        const after = at === -1 ? undefined : rows[at + 1];
        const before = at > 0 ? rows[at - 1] : undefined;
        pinned.current = {
          id,
          top: row.getBoundingClientRect().top,
          after: after?.dataset.returnId ?? null,
          before:
            before?.dataset.returnId === undefined
              ? null
              : {
                  id: before.dataset.returnId,
                  top: before.getBoundingClientRect().top,
                },
        };
      }),
    [router, scroller],
  );
  useLayoutEffect(() => {
    const closed = wasBeside.current && !beside;
    wasBeside.current = beside;
    settleColumn(scroller.current, pinned);
    // The collection is back where the card left it: a transition closing
    // the card can draw it now (T-962).
    if (closed) reportSettled("collection");
  }, [beside, scroller]);
}

/**
 * The collection under a card alone is drawn again where it was left, with
 * nothing to put back: a transition closing the card can draw it as soon as
 * it is (T-962, T-965). Mounted afresh, as on a narrow window, the return
 * view reports instead, once it has put the collection back.
 */
function useReportUncovered(covered: boolean) {
  const wasCovered = useRef(covered);
  useLayoutEffect(() => {
    const uncovered = wasCovered.current && !covered;
    wasCovered.current = covered;
    if (uncovered) reportSettled("collection");
  }, [covered]);
}

/** A row as it stood when the router set off, and its neighbours. */
export type Pinned = {
  id: string;
  top: number;
  /** The row after it, or `null` at the end. */
  after: string | null;
  /** The row before it, or `null` at the start. */
  before: { id: string; top: number } | null;
};

/**
 * The row to keep where it was, and at what height: the pinned row itself;
 * where it is gone, the row after it, which has taken its place; at the end,
 * the row before it, at its own height. Exported pure for tests.
 */
export function pinTarget(
  root: HTMLElement | null,
  pinned: Pinned | null,
): { row: HTMLElement; top: number } | null {
  if (pinned === null || root === null) return null;
  const find = (id: string) =>
    root.querySelector<HTMLElement>(`[data-return-id="${CSS.escape(id)}"]`);
  const row = find(pinned.id);
  if (row !== null) return { row, top: pinned.top };
  const after = pinned.after === null ? null : find(pinned.after);
  if (after !== null) return { row: after, top: pinned.top };
  if (pinned.before !== null) {
    const before = find(pinned.before.id);
    if (before !== null) return { row: before, top: pinned.before.top };
  }
  return null;
}

/**
 * The labels first: their observer only calls back once the view transition
 * has taken its new picture, and a row above the kept one that grows or
 * shrinks then moves it off its height. Exported for tests.
 */
export function settleColumn(
  root: HTMLElement | null,
  pinned: RefObject<Pinned | null>,
) {
  if (root !== null) placeAboveLines(root);
  pinRow(root, pinned);
}

function pinRow(root: HTMLElement | null, pinned: RefObject<Pinned | null>) {
  const target = pinTarget(root, pinned.current);
  pinned.current = null;
  if (target === null || root === null) return;
  root.scrollTop += target.row.getBoundingClientRect().top - target.top;
}

/** The row whose link the router is following. */
function rowOpening(root: HTMLElement, pathname: string): HTMLElement | null {
  for (const link of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (link.pathname === pathname) {
      return link.closest<HTMLElement>("[data-return-id]");
    }
  }
  return null;
}

/** The row of the card open beside the collection. */
function rowOpen(root: HTMLElement): HTMLElement | null {
  return (
    root
      .querySelector('a[aria-current="page"]')
      ?.closest<HTMLElement>("[data-return-id]") ?? null
  );
}

// Lands the notice, a groove of its own, where the settings page's lands:
// `<main>` has `px-4 pt-3` in `shell.css`; the list's column has no padding at
// its top and the board's none at all, like `<main>` under a page that fills
// the viewport.
const LIST_MARGIN = "mt-3";
const BOARD_MARGIN = "mx-4 mt-3";

function missingFrom(className: string) {
  return function Missing({ error }: { error: Error }) {
    if (statusOf(error) !== 404) throw error;
    return <ProjectMissing className={className} />;
  };
}

// Module-level: `CatchBoundary` uses these as an element type, so a function
// made during render would remount the page it draws on every re-render.
const MissingFromList = missingFrom(LIST_MARGIN);
const MissingFromBoard = missingFrom(BOARD_MARGIN);

/**
 * A missing project, answered in the pane (T-985): the pane sits outside the
 * project route's error boundary, and that route answers in `<main>`, hidden
 * while a collection is browsed. Both answers count, whichever lands first:
 * the project's cold 404, which also stands in for the trash's own read
 * failure, and a read's 404 thrown ahead of it, which only the boundary sees.
 */
function ProjectCollection({
  slug,
  board,
  children,
}: {
  slug: string;
  board: boolean;
  children: ReactNode;
}) {
  // `ProjectLayout`'s own condition for throwing a 404, so the pane and the
  // route call the project missing at the same moment.
  const project = useQuery(projectQuery(slug));
  if (project.data === undefined && statusOf(project.error) === 404) {
    return <ProjectMissing className={board ? BOARD_MARGIN : LIST_MARGIN} />;
  }
  return (
    <CatchBoundary
      getResetKey={() => slug}
      errorComponent={board ? MissingFromBoard : MissingFromList}
    >
      {children}
    </CatchBoundary>
  );
}

function InboxCollection({ pane, lead }: { pane: PaneHost; lead: ReactNode }) {
  const tab = useInboxTab();
  return <InboxPanel pane={pane} tab={tab} lead={lead} />;
}

/**
 * The list or its trash, which are one route (T-145); two components, as
 * `IssueListPage` keeps them, so toggling the trash does not change the
 * number of hooks either one calls.
 */
function ListCollection({
  slug,
  pane,
  lead,
}: {
  slug: string;
  pane: PaneHost;
  lead: ReactNode;
}) {
  const search = useListSearch(slug);
  return search.deleted ? (
    <TrashView slug={slug} search={search} pane={pane} lead={lead} />
  ) : (
    <ProjectIssueListPage slug={slug} search={search} pane={pane} lead={lead} />
  );
}

function CollectionSkeleton({ collection }: { collection: Collection }) {
  switch (collection.kind) {
    case "inbox":
      return <InboxSkeleton />;
    case "list":
      return <ListCollectionSkeleton slug={collection.slug} />;
    case "board":
      return <PageSkeleton kind="board" />;
  }
}

function ListCollectionSkeleton({ slug }: { slug: string }) {
  return <PageSkeleton kind={listSkeletonKind(useWaitingListSearch(slug))} />;
}

const SIDEBAR_ROWS = ["a", "b", "c", "d", "e", "f"];

function SidebarSkeleton() {
  return (
    <DelayedSkeleton className="todou-app-pane-loading shrink-0">
      {SIDEBAR_ROWS.map((id) => (
        <div
          key={id}
          className="todou-home-sidebar-loading-row flex items-center"
        >
          <Skeleton className="size-5 shrink-0" />
          <Skeleton className="h-4 flex-1" />
        </div>
      ))}
    </DelayedSkeleton>
  );
}
