import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { ListSet } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import { SelectionBar } from "@orz/ui/components/selection-bar";
import { Timestamp } from "@orz/ui/components/timestamp";
import {
  Toolbar,
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { type Selection, useSelection } from "@orz/ui/hooks/use-selection";
import { useSweepSelect } from "@orz/ui/hooks/use-sweep-select";
import {
  keepPreviousData,
  useQuery,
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
  Label,
  Member,
  MemberRole,
  Status,
  Watcher,
} from "@todou/shared";
import { canOver, displayTitle } from "@todou/shared";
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
import { projectLists } from "@/api/held-lists.ts";
import {
  hasMoreIssues,
  heldAt,
  type IssuePages,
  LIST_PAGING,
  shownIssues,
} from "@/api/issue-pages.ts";
import {
  csvToIds,
  effectiveCategory,
  type IssueSearch,
  isGroupedList,
  issueCountsQuery,
  issueGroupQuery,
  issuesQuery,
  useCardTicks,
  useIssueStatusMutation,
  useRestoreIssueMutation,
} from "@/api/issues.ts";
import {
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
  TextFilter,
} from "@/components/issue/filter-bar.tsx";
import { StatusUnreadButton } from "@/components/issue/group-unread-button.tsx";
import {
  IssueListFrame,
  IssueListHead,
} from "@/components/issue/issue-list-frame.tsx";
import {
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
  IssueRows,
} from "@/components/issue/issue-row.tsx";
import {
  useCanCreateLabels,
  useCreateLabel,
} from "@/components/issue/label-picker.tsx";
import { RowsAsOf } from "@/components/issue/mark-read-button.tsx";
import { StatusHeading } from "@/components/issue/status-pill.tsx";
import { useKeyword } from "@/components/issue/use-keyword.ts";
import {
  type MoreIssues,
  returnLane,
  useMoreIssues,
} from "@/components/issue/use-more-issues.ts";
import {
  IssueListBodySkeleton,
  IssueListRowSkeleton,
  listSkeletonKind,
  PageSkeleton,
  TrashBodySkeleton,
} from "@/components/page-skeleton.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import { useRegisterReturnLane } from "@/components/shared/return-context.tsx";
import { useLayoutContext } from "@/lib/content-width.tsx";
import type { OpenCard, PaneHost } from "@/lib/pane-host.ts";
import { PANE_LIST_REGION } from "@/lib/return-view.ts";
import { groupState } from "@/lib/selection-group.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useResortedRows } from "@/lib/use-resorted-rows.ts";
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

  const { typed, setTyped, shown } = useKeyword(slug, search);

  const rowPlace = useMemo<RowPlace>(
    () => ({ current: pane?.current ?? null }),
    [pane?.current],
  );

  // Whether the body has real rows up rather than a skeleton. A restore that
  // measured an empty body would find nothing to anchor to, retire itself and
  // leave the reader at the top of a list they had read three pages into
  // (T-407); the bodies report when they are past their own skeletons.
  const [bodyReady, setBodyReady] = useState(false);

  const ready = counts.data !== undefined && bodyReady;
  const { withheld } = useReturnView({
    target: { kind: "list", slug, search: shown },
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
    <IssueListFrame
      pane={pane}
      region={PANE_LIST_REGION}
      drawnFrom={projectLists(slug)}
      title="Issues"
      // One bar, which is the selection's alone while anything is selected
      // (T-778): the filters would act on a list the selection is about to
      // leave, and the project's Mark all read would sit beside the
      // selection's Mark read looking the same with a different scope. It is
      // as tall in both states, so the group heads do not move as a selection
      // starts.
      bar={
        bulk ? (
          <SelectionBar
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
        )
      }
    >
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
                    withheld={withheld}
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
                    withheld={withheld}
                    onReady={setBodyReady}
                  />
                )}
              </div>
            </SelectionContext.Provider>
          </ReportShownContext.Provider>
        </RowPlaceContext.Provider>
      </Suspense>
      {ready && <CardWarmUp />}
    </IssueListFrame>
  );
}

/**
 * The trash (T-145): one flat list of what the viewer may see in there, each
 * row offering the one action that applies, to those who may take it. The
 * list's Keyword is its one filter and there is no grouping — open/closed and
 * status columns describe work in progress, and nothing in here is in
 * progress.
 *
 * Exported for tests.
 */
export function TrashView({
  slug,
  search,
  pane,
  lead,
}: {
  slug: string;
  search: IssueSearch;
  /** In the shell's pane: the trash scrolls in its column (T-936). */
  pane?: PaneHost;
  /** Ahead of the bar's title. */
  lead?: ReactNode;
}) {
  const keyword = useKeyword(slug, search);
  const { typed } = keyword;
  const query = issuesQuery(slug, search);
  // Not suspending: a failed read is this page's to say, with a Retry, rather
  // than the project route's error boundary's (T-797).
  const issues = useQuery({ ...query, placeholderData: keepPreviousData });
  const more = useMoreIssues(query.queryKey, issues);
  const { replace, notice } = useReadFailure(
    [issues.isError && more.error === null ? issues.error : null],
    issues.data !== undefined,
    query.queryKey,
  );
  const narrowing = isNarrowing(typed, search, issues.isPlaceholderData);
  const shown = useShownRows(issues.data, typed, narrowing);
  const counts = useQuery(issueCountsQuery(slug, search));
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
    shown.map((issue) => ({ slug, number: issue.number })),
  );

  useRegisterReturnLane({
    lane: "flat",
    ...returnLane(issues, more, narrowing),
  });
  // Past its skeleton once the rows are in; a failed read stays not ready,
  // so a Retry can still put the reader back.
  const { withheld } = useReturnView({
    target: { kind: "list", slug, search: keyword.shown },
    ready: issues.data !== undefined && !project.isPending,
  });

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

  const current = pane?.current ?? null;
  const rows = () => (
    <IssueRows>
      <ul style={refWidthStyle(refWidth)}>
        {shown.length === 0 && (
          <li className="todou-issue-list-empty">{SEARCHING_ROW}</li>
        )}
        {shown.map((issue) => (
          <IssueRow
            key={issue.id}
            slug={slug}
            issue={issue}
            viewerRole={project.data?.viewer_role}
            from="list"
            current={current?.slug === slug && current.number === issue.number}
            // No read state to offer in here (T-797).
            readMarker={false}
            trailing={
              <span className="todou-issue-list-trashed flex shrink-0 items-center">
                {issue.deleted_at && (
                  <span className="todou-issue-list-trashed-time whitespace-nowrap">
                    deleted <Timestamp value={issue.deleted_at} format="date" />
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
      {/* Not before the number is in or could not be read: the button would
          step aside for it. */}
      {!narrowing && !counts.isPending && issues.data !== undefined && (
        <GroupFoot
          page={issues.data}
          remaining={
            counts.data && counts.data.open + counts.data.closed - shown.length
          }
          more={more}
        />
      )}
    </IssueRows>
  );

  return (
    <IssueListFrame
      pane={pane}
      region={PANE_LIST_REGION}
      drawnFrom={projectLists(slug)}
      className="todou-issue-list--trash"
      bar={
        <Toolbar aria-label="Trash" className="todou-issue-list-toolbar">
          {lead}
          <ToolbarItem>
            <h1 className="todou-page-title">Trash</h1>
          </ToolbarItem>
          <ToolbarSpacer />
          <TextFilter typed={typed} onTyped={keyword.setTyped} />
          <ToolbarButton asChild priority={2}>
            {/* Exact: the list is this route with no search, and a way back
                is not the page the reader is on. */}
            <Link
              to="/projects/$slug"
              params={{ slug }}
              search={{}}
              activeOptions={{ exact: true }}
            >
              <ArrowLeftIcon />
              <ToolbarLabel>Back to issues</ToolbarLabel>
            </Link>
          </ToolbarButton>
        </Toolbar>
      }
    >
      {notice && (
        <RefreshFailure
          what="the trash"
          detail={notice}
          onRetry={() => issues.refetch()}
          retrying={issues.isFetching}
        />
      )}
      {replace ? (
        <LoadFailure
          orientation="vertical"
          icon={Trash2Icon}
          message="Couldn't load the trash"
          detail={replace}
          onRetry={() => issues.refetch()}
          retrying={issues.isFetching}
          className="py-16"
        />
      ) : issues.data === undefined || project.isPending || withheld ? (
        <TrashBodySkeleton />
      ) : shown.length > 0 || narrowing ? (
        rows()
      ) : search.q !== undefined ? (
        <NoMatch slug={slug} cleared={{ deleted: search.deleted }} />
      ) : (
        <EmptyState
          icon={Trash2Icon}
          title="The trash is empty"
          className="py-16"
        >
          Squeaky clean 🧺
        </EmptyState>
      )}
    </IssueListFrame>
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
  withheld = false,
  onReady,
}: {
  slug: string;
  statuses: Status[];
  allLabels: Label[];
  search: IssueSearch;
  typed: string;
  onCreateLabel?: (name: string) => Promise<Label>;
  /** Draw the placeholder still; see `useReturnView`'s `withheld`. */
  withheld?: boolean;
  /** Whether this body is past its skeleton; see `useReturnView`'s `ready`. */
  onReady?: (ready: boolean) => void;
}) {
  const query = issuesQuery(slug, search);
  const issues = useQuery({
    ...query,
    placeholderData: keepPreviousData,
  });
  const more = useMoreIssues(query.queryKey, issues);
  const data = issues.data;
  const hasContent = data !== undefined;
  const narrowing = isNarrowing(typed, search, issues.isPlaceholderData);
  // Here rather than with the rows: a return may have pages to read before
  // any row is drawn.
  useRegisterReturnLane({
    lane: "flat",
    ...returnLane(issues, more, narrowing),
  });
  // A Load more that failed answers at the foot, where it was asked; the same
  // error is the query's too.
  const { replace, notice } = useReadFailure(
    [issues.isError && more.error === null ? issues.error : null],
    hasContent,
    query.queryKey,
  );

  // A failed read stays "not ready" on purpose: the restore keeps waiting, so
  // a reader who hits Retry still lands where they left off instead of at the
  // top of a list that finally loaded (T-407).
  useLayoutEffect(() => {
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
  if (!hasContent || withheld) return <IssueListBodySkeleton flat />;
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
        narrowing={narrowing}
        more={more}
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
  withheld = false,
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
  /** Draw the placeholder still; see `useReturnView`'s `withheld`. */
  withheld?: boolean;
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
  useLayoutEffect(() => {
    onReady?.(allAnswered);
  }, [onReady, allAnswered]);

  if (groups.length === 0) {
    return <EmptyList slug={slug} search={search} />;
  }

  return (
    <ListSet className="todou-issue-list">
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
          withheld={withheld}
          onAnswered={markAnswered}
        />
      ))}
    </ListSet>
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
 * The rows a list draws. The first stage of the search looks through all it
 * holds, the cards held in reserve included (T-1136).
 */
function useShownRows(
  page: IssuePages | undefined,
  typed: string,
  narrowing: boolean,
): IssueListItem[] {
  return useMemo(() => {
    if (page === undefined) return NO_ISSUES;
    return shownIssues(
      narrowing ? { ...page, items: narrowByTitle(page.items, typed) } : page,
      LIST_PAGING,
    );
  }, [page, typed, narrowing]);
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
    const { category, sort, order, group } = search;
    return <NoMatch slug={slug} cleared={{ category, sort, order, group }} />;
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

/** A list its filters emptied, and the way to it without them. */
function NoMatch({ slug, cleared }: { slug: string; cleared: IssueSearch }) {
  return (
    <EmptyState
      icon={ListTodoIcon}
      title="No issues match"
      className="py-16"
      action={
        <Button variant="outline" size="sm" asChild>
          <Link to="/projects/$slug" params={{ slug }} search={cleared}>
            Clear filters
          </Link>
        </Button>
      }
    />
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
  withheld,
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
  /** Draw the placeholder still; see `useReturnView`'s `withheld`. */
  withheld: boolean;
  /** Whether this group's own first page has landed; see `GroupedIssueList`. */
  onAnswered?: (statusId: number, answered: boolean) => void;
}) {
  const query = issueGroupQuery(slug, status.id, search);
  const group = useQuery({
    ...query,
    placeholderData: keepPreviousData,
  });
  const more = useMoreIssues(query.queryKey, group);
  const narrowing = isNarrowing(typed, search, group.isPlaceholderData);
  const shown = useShownRows(
    withheld ? undefined : group.data,
    typed,
    narrowing,
  );
  useReportShown(`status:${status.id}`, shown);
  const selection = useContext(SelectionContext);
  const numbers = useMemo(() => shown.map((issue) => issue.number), [shown]);
  const rows = useRef<HTMLUListElement>(null);
  useResortedRows(rows, shown);
  const refWidth = useRefColumnWidth(
    numbers.map((number) => ({ slug, number })),
  );
  const hasAnswered = group.data !== undefined;
  useLayoutEffect(() => {
    onAnswered?.(status.id, hasAnswered);
  }, [onAnswered, status.id, hasAnswered]);
  // Groups come and go with the status filter. One left behind as answered
  // would let the page start locating rows while a group that has just
  // remounted is still empty (T-407). Its deps are stable, so this cleanup is
  // the unmount and nothing else.
  useLayoutEffect(
    () => () => onAnswered?.(status.id, false),
    [onAnswered, status.id],
  );

  // Named by the status id, never by its name or its place in the order:
  // renaming or reordering a status must leave a snapshot written before the
  // change pointing at the same lane (T-407).
  useRegisterReturnLane({
    lane: `status:${status.id}`,
    ...returnLane(group, more, narrowing),
  });

  // The group's select-all box shows while a mouse is on its header row.
  const [headHover, setHeadHover] = useState(false);
  const headingId = useId();

  return (
    <section aria-labelledby={headingId}>
      <IssueRows status={status}>
        <IssueListHead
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
            apart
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
          {/* Not while the first stage holds the screen, as Load more is not:
              the word in the box is not the one the server would pick by. */}
          {!narrowing && (
            <StatusUnreadButton
              slug={slug}
              status={status}
              search={search}
              page={group.data}
              long={total > heldAt(1, LIST_PAGING)}
              className="ml-auto"
            />
          )}
        </IssueListHead>
        <ul ref={rows} style={refWidthStyle(refWidth)}>
          {(group.isPending || (withheld && hasAnswered)) && (
            <IssueListRowSkeleton select={selection !== null} />
          )}
          {group.isError && more.error === null && (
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
          <RowsAsOf asOf={() => group.data?.as_of}>
            <ProjectIssueRows
              slug={slug}
              items={shown}
              statuses={statuses}
              allLabels={allLabels}
              onCreateLabel={onCreateLabel}
            />
          </RowsAsOf>
        </ul>
        {/* Hidden while the first stage holds the screen: this button pages
            the query for the previous search word, and the count beside it is
            counting that word's matches. Both come back with the answer. */}
        {!narrowing && !withheld && group.data !== undefined && (
          <GroupFoot
            page={group.data}
            remaining={total - shown.length}
            more={more}
          />
        )}
      </IssueRows>
    </section>
  );
}

/**
 * What closes a status group's rows, and the trash's: Load more, and beside
 * it how many cards that leaves.
 */
function GroupFoot({
  page,
  remaining,
  more,
}: {
  page: IssuePages;
  /** Not known where the count could not be read. */
  remaining: number | undefined;
  more: MoreIssues;
}) {
  if (!hasMoreIssues(page, LIST_PAGING)) return null;
  // An optimistic move can leave the loaded rows one ahead of the count until
  // the server refetch settles; the button never offers "0 more".
  if (remaining !== undefined && remaining <= 0 && more.error === null) {
    return null;
  }
  return (
    <div className="todou-issue-list-more flex items-center justify-center">
      <LoadMoreFooter
        pending={more.pending}
        error={more.error}
        onLoadMore={more.onLoadMore}
        focusRequested={more.focusRequested}
      />
      {more.error === null && remaining !== undefined && (
        <span className="todou-issue-list-more-count">{remaining} more</span>
      )}
    </div>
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

function IssueList({
  slug,
  page,
  statuses,
  allLabels,
  search,
  typed,
  narrowing,
  more,
  onCreateLabel,
}: {
  slug: string;
  page: IssuePages;
  statuses: Status[];
  allLabels: Label[];
  search: IssueSearch;
  /** What the search box holds; see `narrowByTitle`. */
  typed: string;
  /** Whether `page` is still the previous search word's answer. */
  narrowing: boolean;
  more: MoreIssues;
  onCreateLabel?: (name: string) => Promise<Label>;
}) {
  const shown = useShownRows(page, typed, narrowing);
  useReportShown("flat", shown);
  const rows = useRef<HTMLUListElement>(null);
  useResortedRows(rows, shown);
  const refWidth = useRefColumnWidth(
    shown.map((issue) => ({ slug, number: issue.number })),
  );
  // Only once the server has answered may the screen say there is nothing:
  // while the first stage holds it, an empty list is a missing answer.
  if (shown.length === 0 && !narrowing) {
    return <EmptyList slug={slug} search={search} />;
  }

  return (
    <div className="space-y-3">
      <IssueRows>
        <ul ref={rows} style={refWidthStyle(refWidth)}>
          {narrowing && shown.length === 0 && (
            <li className="todou-issue-list-empty">{SEARCHING_ROW}</li>
          )}
          <RowsAsOf asOf={() => page.as_of}>
            <ProjectIssueRows
              slug={slug}
              items={shown}
              statuses={statuses}
              allLabels={allLabels}
              onCreateLabel={onCreateLabel}
            />
          </RowsAsOf>
        </ul>
      </IssueRows>
      {!narrowing && hasMoreIssues(page, LIST_PAGING) && (
        <LoadMoreFooter
          pending={more.pending}
          error={more.error}
          onLoadMore={more.onLoadMore}
          focusRequested={more.focusRequested}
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
  const statusMutate = statusMutation.mutate;
  // Already loaded by the page for the filter bar, so this never waits.
  const members = useQuery(membersQuery(slug)).data ?? NO_MEMBERS;
  const { onToggleLabel, onToggleAssignee } = useCardTicks(slug, members);
  // One read for the whole project, not one per row; every group shares it.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues;
  // Status, labels and assignees alike: the server refuses all three below it.
  const canTriage = useCanIfLoaded(slug, "issue.triage");
  const viewerRole = useQuery(projectQuery(slug)).data?.viewer_role;

  // Every prop below has to keep its identity across a render, or the memo on
  // the row is inert. Typing in the search box re-renders this list on every
  // keystroke now (T-381), and with 210 rows loaded in one group an unmemoed
  // row cost about 4ms each — a second of blocked main thread per character.
  const onStatus = useCallback(
    (issue: IssueListItem, status: Status) =>
      statusMutate({ slug, issueNumber: issue.number, status }),
    [statusMutate, slug],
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
      viewerRole={viewerRole}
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
const NO_ISSUES: IssueListItem[] = [];

/**
 * One row, skipped entirely when nothing about it changed. The meta line is
 * built in here rather than handed down as an element, because an element
 * prop is a new object on every render and would make the memo a no-op.
 */
const ProjectIssueRow = memo(function ProjectIssueRow({
  slug,
  issue,
  viewerRole,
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
  viewerRole?: MemberRole;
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
      viewerRole={viewerRole}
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
