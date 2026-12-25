import { Button } from "@orz/ui/components/button";
import { Card } from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import { SelectionBar } from "@orz/ui/components/selection-bar";
import { Timestamp } from "@orz/ui/components/timestamp";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { usePagedAppend } from "@orz/ui/hooks/use-paged-append";
import { type Selection, useSelection } from "@orz/ui/hooks/use-selection";
import { useSweepSelect } from "@orz/ui/hooks/use-sweep-select";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type {
  IssueCounts,
  IssueListItem,
  IssueListPage as IssueListPageData,
  Label,
  Member,
  Status,
  Watcher,
} from "@todou/shared";
import { canOver, displayTitle } from "@todou/shared";
import { clsx } from "clsx";
import { ArrowLeftIcon, ListTodoIcon, Trash2Icon } from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  csvToIds,
  effectiveCategory,
  effectiveSort,
  groupFilter,
  type IssueSearch,
  isGroupedList,
  issueCountsQuery,
  issueGroupQuery,
  issuesQuery,
  listFilter,
  listParams,
  toggledById,
  useIssueAssigneesMutation,
  useIssueLabelsMutation,
  useIssueStatusMutation,
  useRestoreIssueMutation,
} from "@/api/issues.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  projectWatchersQuery,
  statusesQuery,
  useCanIfLoaded,
  useIsProjectAdmin,
} from "@/api/queries.ts";
import { CardWarmUp } from "@/components/card-warm-up.tsx";
import { BulkActions } from "@/components/issue/bulk-actions.tsx";
import {
  FilterBar,
  FilterBarParts,
  type FilterBarProps,
} from "@/components/issue/filter-bar.tsx";
import {
  ISSUE_ROWS_CARD,
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
} from "@/components/issue/issue-row.tsx";
import {
  useCanCreateLabels,
  useCreateLabel,
} from "@/components/issue/label-picker.tsx";
import { StatusHeading } from "@/components/issue/status-pill.tsx";
import {
  IssueListBodySkeleton,
  IssueListRowSkeleton,
  listSkeletonKind,
  PageSkeleton,
} from "@/components/page-skeleton.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import { GroupHeader } from "@/components/shared/group-header.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import {
  useCancelReturnRestore,
  useRegisterReturnArea,
  useRegisterReturnLane,
} from "@/components/shared/return-context.tsx";
import { useLayoutContext } from "@/lib/content-width.tsx";
import type { OpenCard, PaneHost } from "@/lib/pane-host.ts";
import { PANE_LIST_REGION, WINDOW_REGION } from "@/lib/return-view.ts";
import { groupState } from "@/lib/selection-group.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { headerBottom, useHeaderHeight } from "@/lib/use-header-height.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useReturnView } from "@/lib/use-return-view.ts";

/**
 * The list route serves two pages: the issue list and the trash (T-145).
 * They are separate components, not one with a branch, because they need
 * different hooks — a conditional inside one component would change the hook
 * count the moment `?deleted=1` is toggled.
 */
export function IssueListPage() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  const search = useSearch({ from: "/authed/projects/$slug/" });
  // The shell's pane holds the list where it is on screen (T-936).
  const inPane = useLayoutContext().collection?.kind === "list";
  if (inPane) return null;
  return search.deleted ? (
    <TrashView slug={slug} search={search} />
  ) : (
    <ProjectIssueListPage slug={slug} search={search} />
  );
}

/**
 * The rows a reading position is remembered against (T-407), read out of the
 * DOM rather than from a body's `items`. The bodies that hold those rows sit
 * behind this page's Suspense boundary and below its grouped/flat fork, so
 * nothing above them has the list — and it is the laid-out element, not the
 * item, that the sampler has to measure anyway. `data-return-id` carries an
 * issue's database id; the rows come back in document order.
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
 * How the rows link to their cards (T-936): every row says the list is where
 * its card was opened from, and in the shell's pane the row of the card open
 * beside it or in its place is current.
 */
type RowPlace = {
  current: OpenCard | null;
};
const RowPlaceContext = createContext<RowPlace>({
  current: null,
});

/** Exported for tests. */
export function ProjectIssueListPage({
  slug,
  search,
  pane,
  lead,
}: {
  slug: string;
  search: IssueSearch;
  /** In the shell's pane: the list scrolls in its column (T-936). */
  pane?: PaneHost;
  /** Ahead of the toolbar's controls. */
  lead?: ReactNode;
}) {
  const navigate = useNavigate();
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const labels = useSuspenseQuery(labelsQuery(slug));
  const members = useSuspenseQuery(membersQuery(slug));
  // Not a suspending read, and `placeholderData` is declared here rather than
  // in `issueCountsQuery`: `q` is part of this key, so under
  // `useSuspenseQuery` every keystroke suspended a component sitting above
  // this page's own boundary, the shell's boundary caught it, and the whole
  // page — search box included — was painted out for a skeleton (T-381).
  // `useSuspenseQuery` also forces `placeholderData` to undefined, so the
  // declaration would be dropped in silence if it lived in the queryOptions.
  const counts = useQuery({
    ...issueCountsQuery(slug, search),
    placeholderData: keepPreviousData,
  });
  const isAdmin = useIsProjectAdmin(slug);
  const canCreateLabels = useCanCreateLabels(slug);
  const createLabel = useCreateLabel(slug);

  const setSearch = (next: IssueSearch) =>
    navigate({
      to: "/projects/$slug",
      params: { slug },
      search: next,
      replace: true,
    });

  // What the search box holds right now. It lives here rather than inside
  // FilterBar because the rows have to narrow themselves by it while the
  // server's answer is still out (T-381).
  const [typed, setTyped] = useState(search.q ?? "");
  // The last value this page wrote into the URL, for telling our own write
  // apart from somebody else's down in the render-time sync.
  const written = useRef(search.q);
  const latest = useRef({ search, setSearch });
  useEffect(() => {
    latest.current = { search, setSearch };
  });
  // Only `typed` may restart the timer, which is why the current search and
  // the writer are read through a ref. With them in the dependency array —
  // the writer being a fresh arrow every render — a settling mutation, an SSE
  // invalidation or an arriving query pushed the write out by another 300ms,
  // and under a busy feed it never landed at all.
  useEffect(() => {
    const handle = setTimeout(() => {
      const next = typed.trim() === "" ? undefined : typed.trim();
      const { search: current, setSearch: write } = latest.current;
      if (next === current.q) return;
      written.current = next;
      write({ ...current, q: next });
    }, 300);
    return () => clearTimeout(handle);
  }, [typed]);

  // A `?q=` link or a history step has to reach the box; the debounce landing
  // must not, or a write that fires mid-word resets the box to the word as it
  // stood 300ms ago and eats whatever was typed since.
  const [lastUrlQ, setLastUrlQ] = useState(search.q);
  if (lastUrlQ !== search.q) {
    setLastUrlQ(search.q);
    if (search.q !== written.current) setTyped(search.q ?? "");
  }

  // Neither sticky offset on this page can be a constant, so the toolbar takes
  // the measured header height and the group headers take the sum. Summing is
  // exact because the toolbar now pins at the header's own bottom edge; T-167's
  // 1px strip of list came from pinning it at 56 while the header ended at 57.
  // In the pane the list scrolls in its own column, whose top is already
  // below the header.
  const windowHeader = useHeaderHeight();
  const headerHeight = pane === undefined ? windowHeader : 0;
  const rootRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // The page is its own skeleton until the counts land, with no toolbar to
  // measure; without this the effect never ran again, and the group headers
  // pinned at the 56px fallback, under the phone's 93px header (T-594).
  const toolbarMounted = counts.data !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: toolbarMounted re-runs it once the refs exist
  useLayoutEffect(() => {
    const root = rootRef.current;
    const toolbar = toolbarRef.current;
    if (!root || !toolbar) return;
    const measure = () => {
      const floats = window.matchMedia("(min-width: 640px)").matches;
      const top = groupStickyTop(
        headerHeight,
        toolbar.getBoundingClientRect().height,
        floats,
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
  }, [headerHeight, toolbarMounted]);

  const header = useShellHeader();
  // One region for the whole page: both bodies scroll with the window, and a
  // group is not a scrolling element of its own — only its header pins.
  //
  // The offset is measured when it is asked for, not carried in a ref the
  // layout effect above fills. That effect returns without measuring while
  // the page is still its own skeleton — there is no toolbar to measure yet —
  // and does not run again when the real one arrives, so a ref would still
  // read 0 for the first rows the reader scrolls past. An anchor captured
  // against 0 and restored against the real offset lands a whole toolbar out
  // (T-407).
  const scroller = pane?.scroller;
  useRegisterReturnArea({
    region: scroller === undefined ? WINDOW_REGION : PANE_LIST_REGION,
    element: () => scroller?.current ?? null,
    rows: () => returnRows(rootRef.current),
    inset: () =>
      groupStickyTop(
        scroller === undefined ? headerBottom(header.current) : 0,
        toolbarRef.current?.getBoundingClientRect().height ?? 0,
        window.matchMedia("(min-width: 640px)").matches,
      ),
    axis: "y",
  });
  const rowPlace = useMemo<RowPlace>(
    () => ({ current: pane?.current ?? null }),
    [pane?.current],
  );

  // Whether the body has real rows up rather than a skeleton. A restore that
  // measured an empty body would find nothing to anchor to, retire itself and
  // leave the reader at the top of a list they had read three pages into
  // (T-407); the bodies report when they are past their own skeletons.
  const [bodyReady, setBodyReady] = useState(false);

  // The URL is not where the effective search word lives: the debounce writes
  // `q` 300ms after the last keystroke, and leaving the page inside that
  // window drops the write entirely. A reader who types and opens a visible
  // card must come back to the list they were looking at, so the snapshot
  // takes `typed` — trimmed, empty meaning no param — over `search.q`.
  //
  // Its slot in the object is load-bearing too: targets are compared by
  // `JSON.stringify`, and a restored one arrives through `issueSearchSchema`,
  // which spells `q` first. Rebuilt in that order, the two spellings match
  // even when the URL has no `q` yet.
  const typedQ = typed.trim() === "" ? undefined : typed.trim();
  const { q: _urlQ, ...restOfSearch } = search;
  const ready = counts.data !== undefined && bodyReady;
  useReturnView({
    target: { kind: "list", slug, search: { q: typedQ, ...restOfSearch } },
    ready,
  });

  const grouped = isGroupedList(search);

  // The rows each list has on screen, by lane, for the selection to run
  // across: select-all and a shift-click range cross group boundaries.
  const [shownByLane, setShownByLane] = useState<
    ReadonlyMap<string, readonly IssueListItem[]>
  >(() => new Map());
  const reportShown = useCallback(
    (lane: string, items: readonly IssueListItem[] | null) =>
      setShownByLane((current) => {
        if ((current.get(lane) ?? null) === items) return current;
        const next = new Map(current);
        if (items === null) next.delete(lane);
        else next.set(lane, items);
        return next;
      }),
    [],
  );
  // Joined in screen order, which is the groups' order and not the order
  // their answers happened to arrive in.
  const laneOrder = (
    !grouped
      ? ["flat"]
      : counts.data === undefined
        ? []
        : groupStatuses(
            statuses.data,
            counts.data,
            csvToIds(search.status),
          ).map((status) => `status:${status.id}`)
  ).join(" ");
  const shownNumbers = useMemo(
    () =>
      laneOrder
        .split(" ")
        .flatMap((lane) => shownByLane.get(lane) ?? [])
        .map((issue) => issue.number),
    [laneOrder, shownByLane],
  );
  const selection = useSelection(shownNumbers);
  // The server refuses a status change below `issue.triage`, and status is
  // the only thing a selection does here yet.
  const canSelect = useCanIfLoaded(slug, "issue.triage");
  // Touch gets no list selection (T-732): its rows hide their boxes, and its
  // bar holds the filters alone.
  const pointerFine = useMediaQuery(POINTER_FINE);
  const bulk = canSelect && pointerFine;
  const selecting = bulk && selection.selected.length > 0;
  const sweep = useSweepSelect({
    isSelected: selection.isSelected,
    paint: selection.paint,
    parse: Number,
  });

  // Nothing upstream catches a failed counts read any more, so it is handled
  // where a failed group already is: inside the list area, with the header
  // and the toolbar left standing.
  const countsFailure = counts.isError ? (
    <LoadFailure
      orientation="vertical"
      icon={ListTodoIcon}
      message="Couldn't load the counts"
      detail={counts.error.message}
      onRetry={() => counts.refetch()}
      retrying={counts.isFetching}
      className="py-16"
    />
  ) : null;

  // Below every hook, so the branch cannot move the hook count. Reached on
  // the route's first paint and never again — `keepPreviousData` is what
  // keeps `data` from falling back to undefined once an answer has landed.
  if (counts.data === undefined) {
    return countsFailure ?? <PageSkeleton kind={listSkeletonKind(search)} />;
  }

  const filters: FilterBarProps = {
    slug,
    isAdmin,
    search,
    counts: counts.data,
    statuses: statuses.data,
    labels: labels.data,
    members: members.data,
    typed,
    onTyped: setTyped,
    onChange: setSearch,
    lead,
  };

  return (
    <div ref={rootRef} className="space-y-4">
      {/* The toolbar floats over the list on desktop (T-88); -mx/px let its
          backdrop bleed into the shell's horizontal padding. One bar, which
          is the selection's alone while anything is selected (T-778): the
          filters would act on a list the selection is about to leave, and
          the project's Mark all read would sit beside the selection's Mark
          read looking the same with a different scope. The group headers pin
          below it, measured rather than hard-coded, and it is as tall in
          both states, so they do not move as a selection starts. */}
      <div
        ref={toolbarRef}
        style={{ top: headerHeight }}
        className="todou-issue-list-bar -mx-4 sm:sticky sm:z-30"
      >
        {bulk ? (
          <SelectionBar
            size="sm"
            aria-label="Issues"
            count={selection.selected.length}
            total={shownNumbers.length}
            onSelectAll={selection.toggleAll}
            onClear={selection.clear}
            idle={<FilterBarParts {...filters} />}
          >
            <BulkActions
              slug={slug}
              statuses={statuses.data}
              issueNumbers={selection.selected}
              onMoved={selection.clear}
            />
          </SelectionBar>
        ) : (
          <FilterBar {...filters} />
        )}
      </div>
      {countsFailure}
      {/* Nothing underneath suspends any more, and this boundary stays as the
          guard rail: delete it and the next suspending read somebody adds to
          the list body escapes to the shell's boundary, which is exactly the
          failure T-381 was — the whole page painted out, the focus in the
          search box going with it. */}
      <Suspense fallback={<IssueListBodySkeleton flat={!grouped} />}>
        <RowPlaceContext.Provider value={rowPlace}>
          <ReportShownContext.Provider value={canSelect ? reportShown : null}>
            <SelectionContext.Provider value={canSelect ? selection : null}>
              {/* Once anything is selected, every row shows its box (T-732). */}
              <div
                data-selecting={selecting ? "" : undefined}
                onPointerDownCapture={
                  canSelect ? sweep.onPointerDownCapture : undefined
                }
              >
                {grouped ? (
                  <GroupedIssueList
                    slug={slug}
                    statuses={statuses.data}
                    counts={counts.data}
                    allLabels={labels.data}
                    search={search}
                    typed={typed}
                    onCreateLabel={canCreateLabels ? createLabel : undefined}
                    onReady={setBodyReady}
                  />
                ) : (
                  <FlatIssueList
                    slug={slug}
                    statuses={statuses.data}
                    allLabels={labels.data}
                    search={search}
                    typed={typed}
                    onCreateLabel={canCreateLabels ? createLabel : undefined}
                    onReady={setBodyReady}
                  />
                )}
              </div>
            </SelectionContext.Provider>
          </ReportShownContext.Provider>
        </RowPlaceContext.Provider>
      </Suspense>
      {ready && <CardWarmUp />}
    </div>
  );
}

/**
 * The trash (T-145): one flat list of what the viewer may see in there, each
 * row offering the one action that applies, to those who may take it. No
 * filter bar and no grouping — open/closed and status columns describe work
 * in progress, and nothing in here is in progress.
 *
 * Exported for tests.
 */
export function TrashView({
  slug,
  search,
  pane,
}: {
  slug: string;
  search: IssueSearch;
  /** In the shell's pane: the trash scrolls in its column (T-936). */
  pane?: PaneHost;
}) {
  // Not suspending: a failed read is this page's to say, with a Retry, rather
  // than the project route's error boundary's (T-797).
  const issues = useQuery(issuesQuery(slug, search));
  // Who may restore a card is known before the rows are drawn: a Restore that
  // came later would push the rows below it down (T-1088).
  const project = useQuery(projectQuery(slug));
  const viewerId = useQuery(meQuery).data?.id;
  const mayRestore = (issue: IssueListItem) =>
    canOver(
      project.data?.viewer_role ?? null,
      "issue.trash",
      issue.author.id === viewerId,
    );
  const restore = useRestoreIssueMutation();
  // The cards being restored, each its own request: only a card's own row
  // waits for it.
  const [restoring, setRestoring] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const refWidth = useRefColumnWidth(
    (issues.data?.items ?? []).map((issue) => ({ slug, number: issue.number })),
  );
  const rootRef = useRef<HTMLDivElement>(null);

  // Declared rather than left out, so that the trash having no Load more is a
  // decision on the page and not an omission somebody restores by hand.
  useRegisterReturnLane(null);
  const header = useShellHeader();
  // Nothing floats over this list but the shell header — there is no filter
  // toolbar here — so that is the whole inset (T-407). In the pane, not even
  // that.
  const scroller = pane?.scroller;
  useRegisterReturnArea(
    scroller === undefined
      ? {
          region: WINDOW_REGION,
          element: () => null,
          rows: () => returnRows(rootRef.current),
          inset: () => headerBottom(header.current),
          axis: "y",
        }
      : {
          region: PANE_LIST_REGION,
          element: () => scroller.current,
          rows: () => returnRows(rootRef.current),
          axis: "y",
        },
  );
  const current = pane?.current ?? null;
  // Past its skeleton once the rows are in; a failed read stays not ready,
  // so a Retry can still put the reader back.
  useReturnView({
    target: { kind: "list", slug, search },
    ready: issues.data !== undefined && !project.isPending,
  });

  if (issues.isPending || project.isPending) {
    return <PageSkeleton kind="trash" />;
  }

  const restoreRow = (issueNumber: number) => {
    setRestoring((current) => new Set(current).add(issueNumber));
    restore
      .mutateAsync({ slug, issueNumber })
      // Said by the mutation's own error toast.
      .catch(() => {})
      .finally(() =>
        setRestoring((current) => {
          const next = new Set(current);
          next.delete(issueNumber);
          return next;
        }),
      );
  };

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex h-11 items-center justify-between gap-2">
        <h1 className="todou-page-title">Trash</h1>
        <Button variant="ghost" asChild>
          {/* Exact: the list is this route with no search, and a way back is
              not the page the reader is on. */}
          <Link
            to="/projects/$slug"
            params={{ slug }}
            search={{}}
            activeOptions={{ exact: true }}
          >
            <ArrowLeftIcon />
            Back to issues
          </Link>
        </Button>
      </div>
      {issues.isError ? (
        <LoadFailure
          orientation="vertical"
          icon={Trash2Icon}
          message="Couldn't load the trash"
          detail={issues.error.message}
          onRetry={() => issues.refetch()}
          retrying={issues.isFetching}
          className="py-16"
        />
      ) : issues.data.items.length === 0 ? (
        <EmptyState
          icon={Trash2Icon}
          title="The trash is empty"
          className="py-16"
        >
          Squeaky clean 🧺
        </EmptyState>
      ) : (
        <Card className={ISSUE_ROWS_CARD}>
          <ul style={refWidthStyle(refWidth)}>
            {issues.data.items.map((issue) => (
              <IssueRow
                key={issue.id}
                slug={slug}
                issue={issue}
                from="list"
                current={
                  current?.slug === slug && current.number === issue.number
                }
                // No read state to offer in here (T-797).
                readMarker={false}
                trailing={
                  <span className="todou-issue-list-trashed ml-auto flex shrink-0 items-center">
                    {issue.deleted_at && (
                      <span className="todou-issue-list-trashed-time whitespace-nowrap">
                        deleted{" "}
                        <Timestamp value={issue.deleted_at} format="date" />
                      </span>
                    )}
                    {mayRestore(issue) && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={restoring.has(issue.number)}
                        onClick={() => restoreRow(issue.number)}
                      >
                        Restore
                      </Button>
                    )}
                  </span>
                }
              />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/**
 * How a list hands the page the rows it shows, keyed by the same lane name
 * the return driver uses. Null where the reader cannot select, which is also
 * how a list knows to leave out the checkboxes.
 */
const ReportShownContext = createContext<
  ((lane: string, items: readonly IssueListItem[] | null) => void) | null
>(null);

const SelectionContext = createContext<Selection<number> | null>(null);

function useReportShown(lane: string, items: readonly IssueListItem[]) {
  const report = useContext(ReportShownContext);
  useEffect(() => {
    report?.(lane, items);
  }, [report, lane, items]);
  // A list that leaves the screen takes its rows out of the selection.
  useEffect(() => () => report?.(lane, null), [report, lane]);
  return report !== null;
}

/**
 * The flat page query lives below the grouped/flat fork so the grouped view
 * never pays for a list page it does not render. Exported for tests, matching
 * GroupedIssueList.
 */
export function FlatIssueList({
  slug,
  statuses,
  allLabels,
  search,
  typed,
  onCreateLabel,
  onReady,
}: {
  slug: string;
  statuses: Status[];
  allLabels: Label[];
  search: IssueSearch;
  typed: string;
  onCreateLabel?: (name: string) => Promise<Label>;
  /** Whether this body is past its skeleton; see `useReturnView`'s `ready`. */
  onReady?: (ready: boolean) => void;
}) {
  const query = issuesQuery(slug, search);
  const issues = useQuery({
    ...query,
    placeholderData: keepPreviousData,
  });
  const data = issues.data;
  const hasContent = data !== undefined;
  const { replace, notice } = useReadFailure(
    [issues.isError ? issues.error : null],
    hasContent,
    query.queryKey,
  );

  // A failed read stays "not ready" on purpose: the restore keeps waiting, so
  // a reader who hits Retry still lands where they left off instead of at the
  // top of a list that finally loaded (T-407).
  useEffect(() => {
    onReady?.(hasContent);
  }, [onReady, hasContent]);

  if (replace) {
    return (
      <LoadFailure
        orientation="vertical"
        icon={ListTodoIcon}
        message="Couldn't load the issues"
        detail={replace}
        onRetry={() => issues.refetch()}
        retrying={issues.isFetching}
        className="py-16"
      />
    );
  }
  // On a key change, `keepPreviousData` is valid only while the new filter is
  // in flight. Query core drops that placeholder if the new request fails:
  // rows answered for the old filter are not content for the failed key and
  // must not survive underneath a refresh notice.
  if (!hasContent) return <IssueListBodySkeleton flat />;
  return (
    <div className="space-y-3">
      {notice && (
        <RefreshFailure
          what="the issues"
          detail={notice}
          onRetry={() => issues.refetch()}
          retrying={issues.isFetching}
        />
      )}
      <IssueList
        slug={slug}
        page={data}
        statuses={statuses}
        allLabels={allLabels}
        search={search}
        typed={typed}
        narrowing={isNarrowing(typed, search, issues.isPlaceholderData)}
        onCreateLabel={onCreateLabel}
      />
    </div>
  );
}

/**
 * The grouped default of the open view (T-88): one section per non-empty
 * open status, later pipeline stages first. Exported for tests.
 */
export function GroupedIssueList({
  slug,
  statuses,
  counts,
  allLabels,
  search,
  typed = "",
  onCreateLabel,
  onReady,
}: {
  slug: string;
  statuses: Status[];
  counts: IssueCounts;
  allLabels: Label[];
  search: IssueSearch;
  /** What the search box holds; see `narrowByTitle`. */
  typed?: string;
  onCreateLabel?: (name: string) => Promise<Label>;
  /** Whether this body is past its skeleton; see `useReturnView`'s `ready`. */
  onReady?: (ready: boolean) => void;
}) {
  const selected = csvToIds(search.status);
  const groups = groupStatuses(statuses, counts, selected);

  // Every group has to have answered before the page may put a reading
  // position back: a group still showing its skeleton has no rows to anchor
  // against, and the rows it lands afterwards push every row below it down
  // (T-407). Ids rather than a count, so a group reporting twice cannot pass
  // for two.
  const [answered, setAnswered] = useState<ReadonlySet<number>>(
    () => new Set<number>(),
  );
  const markAnswered = useCallback((statusId: number, ready: boolean) => {
    setAnswered((current) => {
      if (current.has(statusId) === ready) return current;
      const next = new Set(current);
      if (ready) next.add(statusId);
      else next.delete(statusId);
      return next;
    });
  }, []);
  const allAnswered = groups.every((status) => answered.has(status.id));
  useEffect(() => {
    onReady?.(allAnswered);
  }, [onReady, allAnswered]);

  if (groups.length === 0) {
    return <EmptyList slug={slug} search={search} />;
  }

  return (
    <div className="space-y-4">
      {groups.map((status) => (
        <IssueGroup
          key={status.id}
          slug={slug}
          status={status}
          total={counts.by_status[String(status.id)] ?? 0}
          statuses={statuses}
          allLabels={allLabels}
          search={search}
          typed={typed}
          onCreateLabel={onCreateLabel}
          onAnswered={markAnswered}
        />
      ))}
    </div>
  );
}

/**
 * The groups worth rendering: open statuses with matches, later stages
 * first, narrowed by the URL's multi-status filter. Exported for tests.
 */
export function groupStatuses(
  statuses: Status[],
  counts: IssueCounts,
  selected: number[] | undefined,
): Status[] {
  return statuses
    .filter((s) => s.category === "open")
    .filter((s) => selected === undefined || selected.includes(s.id))
    .filter((s) => (counts.by_status[String(s.id)] ?? 0) > 0)
    .sort((a, b) => b.position - a.position);
}

/**
 * Where the group headers pin: under the app header, plus the toolbar once it
 * floats. Both inputs are measured rather than named in CSS — the header gains
 * a row on narrow viewports, and the filters wrap at widths no breakpoint
 * knows. Exported for tests.
 */
export function groupStickyTop(
  headerHeight: number,
  toolbarHeight: number,
  toolbarFloats: boolean,
): number {
  return headerHeight + (toolbarFloats ? toolbarHeight : 0);
}

/**
 * The first stage of the search (T-381): the loaded rows whose title carries
 * what has been typed, computed without a request so the screen answers
 * within the frame.
 *
 * It only ever removes rows, and every row it keeps is one the server would
 * keep too — a title match satisfies the server's title-or-body match — which
 * is what lets it stand in as a preview of an answer that has not arrived.
 * The trimmed value is the one the URL gets, so a trailing space cannot empty
 * the list. Case folding is `toLowerCase` against Postgres's `ILIKE`, two
 * implementations that can disagree on some Unicode; the second stage
 * corrects the row either way, one round trip later.
 *
 * Exported for tests.
 */
export function narrowByTitle(
  items: IssueListItem[],
  typed: string,
): IssueListItem[] {
  const needle = typed.trim().toLowerCase();
  if (needle === "") return items;
  return items.filter((item) =>
    displayTitle(item).text.toLowerCase().includes(needle),
  );
}

/**
 * Whether the rows on screen are still the first stage's answer: either the
 * debounce has not written the URL yet, or it has and this list's own query
 * is still showing the previous search's rows. Past both windows the server's
 * answer is authoritative and the title filter has to stop — it would delete
 * every card the server matched on its body alone.
 */
function isNarrowing(
  typed: string,
  search: IssueSearch,
  showingPrevious: boolean,
): boolean {
  const typedQ = typed.trim() === "" ? undefined : typed.trim();
  return typedQ !== search.q || showingPrevious;
}

/**
 * What an empty list says (T-797): one a filter emptied offers to clear it,
 * keeping the category, the order and the grouping the reader chose; one
 * with nothing in it says which category has nothing.
 */
function EmptyList({ slug, search }: { slug: string; search: IssueSearch }) {
  const filtered =
    search.q !== undefined ||
    search.status !== undefined ||
    search.label !== undefined ||
    search.assignee !== undefined;
  if (filtered) {
    return (
      <EmptyState
        icon={ListTodoIcon}
        title="No issues match"
        className="py-16"
        action={
          <Button variant="outline" size="sm" asChild>
            <Link
              to="/projects/$slug"
              params={{ slug }}
              search={{
                category: search.category,
                sort: search.sort,
                order: search.order,
                group: search.group,
              }}
            >
              Clear filters
            </Link>
          </Button>
        }
      />
    );
  }
  const category = effectiveCategory(search);
  return (
    <EmptyState
      icon={ListTodoIcon}
      title={
        category === "open"
          ? "No open issues"
          : category === "closed"
            ? "No closed issues"
            : "No issues"
      }
      className="py-16"
    >
      Nothing but clean dirt 🥔
    </EmptyState>
  );
}

/**
 * The row that stands in for an empty first stage. Not "No issues match":
 * a typical search word is in 0–43% of the titles it matches cards through,
 * so an empty title filter says nothing about the answer, and claiming there
 * are none is contradicted a round trip later.
 */
const SEARCHING_ROW = "Searching…";

function IssueGroup({
  slug,
  status,
  total,
  statuses,
  allLabels,
  search,
  typed,
  onCreateLabel,
  onAnswered,
}: {
  slug: string;
  status: Status;
  total: number;
  statuses: Status[];
  allLabels: Label[];
  search: IssueSearch;
  typed: string;
  onCreateLabel?: (name: string) => Promise<Label>;
  /** Whether this group's own first page has landed; see `GroupedIssueList`. */
  onAnswered?: (statusId: number, answered: boolean) => void;
}) {
  const group = useQuery({
    ...issueGroupQuery(slug, status.id, search),
    placeholderData: keepPreviousData,
  });
  const queryClient = useQueryClient();
  const cancelRestore = useCancelReturnRestore();

  // Same guard as IssueList: pages loaded under a previous filter state
  // would mix stale rows into the group.
  const paginationKey = JSON.stringify([slug, search, status.id]);
  const paged = usePagedAppend<IssueListPageData>(paginationKey);
  const focusRequested = useRef(false);

  const items = useMemo(
    () => [
      ...(group.data?.items ?? []),
      ...paged.pages.flatMap((page) => page.items),
    ],
    [group.data, paged.pages],
  );
  const narrowing = isNarrowing(typed, search, group.isPlaceholderData);
  const shown = useMemo(
    () => (narrowing ? narrowByTitle(items, typed) : items),
    [narrowing, items, typed],
  );
  const selectable = useReportShown(`status:${status.id}`, shown);
  const selection = useContext(SelectionContext);
  const numbers = useMemo(() => shown.map((issue) => issue.number), [shown]);
  const refWidth = useRefColumnWidth(
    numbers.map((number) => ({ slug, number })),
  );
  const lastCursor =
    paged.pages.length === 0
      ? (group.data?.next_cursor ?? null)
      : (paged.pages.at(-1)?.next_cursor ?? null);
  // The optimistic move patches only the first page, so the loaded count
  // can drift by one from `total` until the server refetch settles; clamp
  // so the button never offers "Show 0 more".
  const remaining = Math.max(total - items.length, 0);

  const hasAnswered = group.data !== undefined;
  useEffect(() => {
    onAnswered?.(status.id, hasAnswered);
  }, [onAnswered, status.id, hasAnswered]);
  // Groups come and go with the status filter. One left behind as answered
  // would let the page start locating rows while a group that has just
  // remounted is still empty (T-407). Its deps are stable, so this cleanup is
  // the unmount and nothing else.
  useEffect(
    () => () => onAnswered?.(status.id, false),
    [onAnswered, status.id],
  );

  /** One more page, with none of the meaning a reader's click carries. */
  function loadNextPage() {
    if (!lastCursor) return;
    const base = issueGroupQuery(slug, status.id, search);
    paged.append(() =>
      queryClient.fetchQuery({
        ...issuesEntry([...base.queryKey, lastCursor], {
          kind: "page",
          filter: groupFilter(search, status.id, lastCursor),
        }),
        queryFn: () =>
          api.listIssues(slug, {
            status: [status.id],
            q: search.q,
            label: csvToIds(search.label),
            assignee: search.assignee,
            ...effectiveSort(search),
            cursor: lastCursor,
          }),
      }),
    );
  }

  // The reader's own control, which the restore driver's call must not be
  // mistaken for: it retires the restore, because paging past what was
  // remembered means they have taken the view over, and it arms the focus
  // hand-off T-411 owes a click — a replayed page is not a click and may not
  // move the focus.
  function loadMore() {
    // A Retry after a replayed page failed is the restore continuing, not the
    // reader taking over: cancelling there would stop the range at the page
    // that broke even though the retry succeeded (T-407).
    if (paged.error === null) cancelRestore();
    focusRequested.current = true;
    loadNextPage();
  }

  // Named by the status id, never by its name or its place in the order:
  // renaming or reordering a status must leave a snapshot written before the
  // change pointing at the same lane (T-407).
  // `paged.error` closes the lane only for the moment: the restore stays owed
  // the page, and the reader's Retry is what completes it. `exhausted` is the
  // separate question — whether a further page exists at all (T-407).
  useRegisterReturnLane({
    lane: `status:${status.id}`,
    loaded: paged.pages.length,
    canLoadMore:
      lastCursor !== null &&
      !paged.pending &&
      paged.error === null &&
      !narrowing,
    exhausted: lastCursor === null,
    loadMore: loadNextPage,
  });

  // The group's select-all box shows while a mouse is on its header row.
  const [headHover, setHeadHover] = useState(false);
  const headingId = useId();

  return (
    <section aria-labelledby={headingId}>
      {/* A card on the page's ground (orz's Surfaces, T-883). Not clipped:
          the rows' boxes hang over its left edge (T-732). */}
      <Card className={clsx(ISSUE_ROWS_CARD, "overflow-visible")}>
        {/* Outside the header's rounded top corners sit two transparent notches;
          rows passing behind a pinned header show their own border and
          background through them. The square-cornered shell carries the pin so
          those notches always fall back to the page colour, the same backdrop
          the gaps between groups have (T-167). */}
        {/* It reaches 12px left of the card too, over the boxes that hang
          off the rows' left edge, which would otherwise show beside a pinned
          header as the rows scroll under it. A pixel further on three sides,
          so the header's own edge lies on the card's: pinned, the card's edge
          has scrolled away with its top and the header has to draw its own. */}
        <div
          data-header-follow=""
          className="todou-issue-list-head sticky z-20 -mt-px -mr-px -ml-[13px]"
          style={{
            top: "calc(var(--group-sticky-top, 56px) + var(--orz-vv-top, 0px) - var(--orz-header-hide, 0px))",
          }}
        >
          <GroupHeader
            className="todou-status-heading"
            onPointerEnter={(e) => setHeadHover(e.pointerType !== "touch")}
            onPointerLeave={() => setHeadHover(false)}
          >
            {/* The dot doubles as the group's select-all, as a board column's
              does (T-768). */}
            <StatusHeading
              status={status}
              as="h2"
              id={headingId}
              select={
                selection
                  ? {
                      ...selectAllOf(selection, numbers, status.name),
                      revealed: headHover,
                    }
                  : undefined
              }
            />
            <GroupCount count={total} />
          </GroupHeader>
        </div>
        <ul style={refWidthStyle(refWidth)}>
          {group.isPending && <IssueListRowSkeleton />}
          {group.isError && (
            <li className="todou-issue-list-failure">
              <LoadFailure
                message="Couldn't load this group."
                detail={group.error.message}
                onRetry={() => group.refetch()}
                retrying={group.isFetching}
              />
            </li>
          )}
          {narrowing && shown.length === 0 && (
            <li className="todou-issue-list-empty">{SEARCHING_ROW}</li>
          )}
          <ProjectIssueRows
            slug={slug}
            items={shown}
            statuses={statuses}
            allLabels={allLabels}
            onCreateLabel={onCreateLabel}
          />
          {/* Hidden while the first stage holds the screen: this button pages
            the query for the previous search word, and the count beside it is
            counting that word's matches. Both come back with the answer. */}
          {!narrowing && lastCursor && remaining > 0 && (
            <li className="todou-issue-list-more flex items-center justify-center">
              <LoadMoreFooter
                pending={paged.pending}
                error={paged.error}
                onLoadMore={loadMore}
                focusRequested={focusRequested}
              />
              {paged.error === null && (
                <span className="todou-issue-list-more-count">
                  {remaining} more
                </span>
              )}
            </li>
          )}
        </ul>
      </Card>
    </section>
  );
}

function selectAllOf(
  selection: Selection<number>,
  numbers: readonly number[],
  name: string,
) {
  const state = groupState(new Set(selection.selected), numbers);
  return {
    checked: state === "all",
    indeterminate: state === "some",
    disabled: numbers.length === 0,
    onChange: () => selection.toggleGroup(numbers),
    label: `select every issue in ${name}`,
  };
}

/** Exported for tests (pagination state, like IssueRow). */
export function IssueList({
  slug,
  page,
  statuses,
  allLabels,
  search,
  typed = "",
  narrowing = false,
  onCreateLabel,
}: {
  slug: string;
  page: IssueListPageData;
  statuses: Status[];
  allLabels: Label[];
  search: IssueSearch;
  /** What the search box holds; see `narrowByTitle`. */
  typed?: string;
  /** Whether `page` is still the previous search word's answer. */
  narrowing?: boolean;
  onCreateLabel?: (name: string) => Promise<Label>;
}) {
  const queryClient = useQueryClient();
  const cancelRestore = useCancelReturnRestore();

  // Pages were appended under the previous filter state; keeping them would
  // mix e.g. closed rows into the open list after a category switch.
  const paginationKey = JSON.stringify([slug, search]);
  const paged = usePagedAppend<IssueListPageData>(paginationKey);
  const focusRequested = useRef(false);

  const items = useMemo(
    () => [...page.items, ...paged.pages.flatMap((next) => next.items)],
    [page.items, paged.pages],
  );
  const shown = useMemo(
    () => (narrowing ? narrowByTitle(items, typed) : items),
    [narrowing, items, typed],
  );
  const selectable = useReportShown("flat", shown);
  const refWidth = useRefColumnWidth(
    shown.map((issue) => ({ slug, number: issue.number })),
  );
  // A null next_cursor on the newest loaded page means the end was reached;
  // `??` would resurrect page 1's cursor there and Load More would re-append
  // page 2 forever.
  const lastCursor =
    paged.pages.length === 0
      ? page.next_cursor
      : (paged.pages.at(-1)?.next_cursor ?? null);

  /** One more page, with none of the meaning a reader's click carries. */
  function loadNextPage() {
    if (!lastCursor) return;
    paged.append(() =>
      queryClient.fetchQuery({
        ...issuesEntry(["issues", slug, search, lastCursor], {
          kind: "page",
          filter: listFilter(search, lastCursor),
        }),
        queryFn: () =>
          api.listIssues(slug, { ...listParams(search), cursor: lastCursor }),
      }),
    );
  }

  // The reader's own control, which the restore driver's call must not be
  // mistaken for: it retires the restore, because paging past what was
  // remembered means they have taken the view over, and it arms the focus
  // hand-off T-411 owes a click — a replayed page is not a click and may not
  // move the focus.
  function loadMore() {
    // A Retry after a replayed page failed is the restore continuing, not the
    // reader taking over: cancelling there would stop the range at the page
    // that broke even though the retry succeeded (T-407).
    if (paged.error === null) cancelRestore();
    focusRequested.current = true;
    loadNextPage();
  }

  // `paged.error` closes the lane only for the moment: the restore stays owed
  // the page, and the reader's Retry is what completes it. `exhausted` is the
  // separate question — whether a further page exists at all (T-407).
  useRegisterReturnLane({
    lane: "flat",
    loaded: paged.pages.length,
    canLoadMore:
      lastCursor !== null &&
      !paged.pending &&
      paged.error === null &&
      !narrowing,
    exhausted: lastCursor === null,
    loadMore: loadNextPage,
  });

  // Only once the server has answered may the screen say there is nothing:
  // while the first stage holds it, an empty list is a missing answer.
  if (shown.length === 0 && !narrowing) {
    return <EmptyList slug={slug} search={search} />;
  }

  return (
    <div className="space-y-3">
      {/* Not clipped, as a status group's card is not: the rows' boxes hang
          over its left edge (T-732). */}
      <Card className={clsx(ISSUE_ROWS_CARD, "overflow-visible")}>
        <ul style={refWidthStyle(refWidth)}>
          {narrowing && shown.length === 0 && (
            <li className="todou-issue-list-empty">{SEARCHING_ROW}</li>
          )}
          <ProjectIssueRows
            slug={slug}
            items={shown}
            statuses={statuses}
            allLabels={allLabels}
            onCreateLabel={onCreateLabel}
          />
        </ul>
      </Card>
      {!narrowing && lastCursor && (
        <LoadMoreFooter
          pending={paged.pending}
          error={paged.error}
          onLoadMore={loadMore}
          focusRequested={focusRequested}
        />
      )}
    </div>
  );
}

/**
 * The rows of a project list: the shared row (T-118) plus the editable meta
 * line, which is what this page adds over the inbox's read-only one. Both
 * the grouped and the flat list render through here, so the mutation wiring
 * is written once; it returns bare `<li>`s because the callers own the `<ul>`
 * (the grouped one seats skeleton and error rows in the same list).
 *
 * Exported for tests.
 */
export function ProjectIssueRows({
  slug,
  items,
  statuses,
  allLabels,
  onCreateLabel,
}: {
  slug: string;
  items: IssueListItem[];
  statuses: Status[];
  allLabels: Label[];
  onCreateLabel?: (name: string) => Promise<Label>;
}) {
  const statusMutation = useIssueStatusMutation();
  const labelsMutation = useIssueLabelsMutation();
  const assigneesMutation = useIssueAssigneesMutation();
  const statusMutate = statusMutation.mutate;
  const labelsMutate = labelsMutation.mutate;
  const assigneesMutate = assigneesMutation.mutate;
  // Already loaded by the page for the filter bar, so this never waits.
  const members = useQuery(membersQuery(slug)).data ?? NO_MEMBERS;
  // One read for the whole project, not one per row; every group shares it.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues;
  // Status, labels and assignees alike: the server refuses all three below it.
  const canTriage = useCanIfLoaded(slug, "issue.triage");

  // Every prop below has to keep its identity across a render, or the memo on
  // the row is inert. Typing in the search box re-renders this list on every
  // keystroke now (T-381), and with 210 rows loaded in one group an unmemoed
  // row cost about 4ms each — a second of blocked main thread per character.
  const onStatus = useCallback(
    (issue: IssueListItem, status: Status) =>
      statusMutate({ slug, issueNumber: issue.number, status }),
    [statusMutate, slug],
  );
  const onToggleLabel = useCallback(
    (issue: IssueListItem, label: Label) => {
      labelsMutate({
        slug,
        issueNumber: issue.number,
        labels: toggledById(issue.labels, label),
      });
    },
    [labelsMutate, slug],
  );
  const onToggleAssignee = useCallback(
    (issue: IssueListItem, userId: number) => {
      const user =
        issue.assignees.find((u) => u.id === userId) ??
        members.find((m) => m.user.id === userId)?.user;
      if (!user) return;
      assigneesMutate({
        slug,
        issueNumber: issue.number,
        assignees: toggledById(issue.assignees, user),
      });
    },
    [assigneesMutate, members, slug],
  );
  // Through a ref, so the callback keeps its identity while the selection
  // changes under it: a click re-renders the rows it flips, not all of them.
  const selection = useContext(SelectionContext);
  const place = useContext(RowPlaceContext);
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  });
  const onSelect = useCallback(
    (issue: IssueListItem, extend: boolean) =>
      selectionRef.current?.toggle(issue.number, { extend }),
    [],
  );
  return items.map((issue) => (
    <ProjectIssueRow
      key={issue.id}
      slug={slug}
      issue={issue}
      statuses={statuses}
      allLabels={allLabels}
      members={members}
      watchers={watchers?.[String(issue.number)]}
      onStatus={canTriage ? onStatus : undefined}
      onToggleLabel={canTriage ? onToggleLabel : undefined}
      onCreateLabel={onCreateLabel}
      onToggleAssignee={canTriage ? onToggleAssignee : undefined}
      selected={selection?.isSelected(issue.number) ?? false}
      onSelect={selection ? onSelect : undefined}
      current={
        place.current?.slug === slug && place.current.number === issue.number
      }
    />
  ));
}

const NO_MEMBERS: Member[] = [];

/**
 * One row, skipped entirely when nothing about it changed. The meta line is
 * built in here rather than handed down as an element, because an element
 * prop is a new object on every render and would make the memo a no-op.
 */
const ProjectIssueRow = memo(function ProjectIssueRow({
  slug,
  issue,
  statuses,
  allLabels,
  members,
  onStatus,
  onToggleLabel,
  onCreateLabel,
  onToggleAssignee,
  watchers,
  selected,
  onSelect,
  current,
}: {
  slug: string;
  issue: IssueListItem;
  statuses: Status[];
  allLabels: Label[];
  members: Member[];
  watchers?: Watcher[];
  /** These three are absent where the viewer may not triage. */
  onStatus?: (issue: IssueListItem, status: Status) => void;
  onToggleLabel?: (issue: IssueListItem, label: Label) => void;
  onCreateLabel?: (name: string) => Promise<Label>;
  onToggleAssignee?: (issue: IssueListItem, userId: number) => void;
  selected: boolean;
  /** Absent where the list offers no selection; the row has no checkbox. */
  onSelect?: (issue: IssueListItem, extend: boolean) => void;
  current: boolean;
}) {
  return (
    <IssueRow
      slug={slug}
      issue={issue}
      from="list"
      current={current}
      select={
        onSelect && {
          checked: selected,
          onToggle: (extend) => onSelect(issue, extend),
        }
      }
      status={
        <IssueRowStatus
          status={issue.status}
          statuses={statuses}
          onStatus={onStatus && ((status) => onStatus(issue, status))}
        />
      }
      labels={
        <IssueRowLabels
          issue={issue}
          allLabels={allLabels}
          onToggleLabel={
            onToggleLabel && ((label) => onToggleLabel(issue, label))
          }
          onCreateLabel={onCreateLabel}
        />
      }
      trailing={
        <IssueRowAssignees
          issue={issue}
          members={members}
          watchers={watchers}
          onToggleAssignee={
            onToggleAssignee && ((userId) => onToggleAssignee(issue, userId))
          }
        />
      }
    />
  );
});
