import {
  Board,
  BoardCard,
  BoardCardLink,
  BoardCardSelect,
  BoardCards,
  BoardCardsFooter,
  BoardColumn,
  BoardColumnHeader,
  type BoardColumnPlaces,
  type BoardMove,
  BoardPlaceholder,
  type BoardRow,
  useBoardRows,
} from "@orz/ui/components/board";
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@orz/ui/components/dropdown-menu";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import { SelectionBar } from "@orz/ui/components/selection-bar";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import {
  Toolbar,
  ToolbarMenu,
  ToolbarOverflow,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useOverlayScrollbars } from "@orz/ui/hooks/use-overlay-scrollbars";
import { type SelectionState, useSelection } from "@orz/ui/hooks/use-selection";
import {
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  defaultRangeExtractor,
  type Range,
  useVirtualizer,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  formatRef,
  type IssueCounts,
  type IssueListItem,
  type IssueListPage,
  type Label,
  type Member,
  type Status,
  type Watcher,
} from "@todou/shared";
import { clsx } from "clsx";
import { MoveHorizontalIcon, TagIcon, UserPlusIcon } from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  type RefObject,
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
  boardColumnQuery,
  boardCountsQuery,
  loadMoreBoardColumn,
  useBoardMove,
} from "@/api/board.ts";
import {
  toggledById,
  useIssueAssigneesMutation,
  useIssueLabelsMutation,
} from "@/api/issues.ts";
import { useBoardColumnTint, useRefPlacement } from "@/api/prefs.ts";
import {
  labelsQuery,
  membersQuery,
  projectWatchersQuery,
  statusesQuery,
  useCanIfLoaded,
} from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
import { useBoardFolds } from "@/api/useBoardFolds.ts";
import { useBoardWidth } from "@/api/useBoardWidth.ts";
import { CardWarmUp } from "@/components/card-warm-up.tsx";
import { AssigneePicker } from "@/components/issue/assignee-picker.tsx";
import {
  BlockedBadge,
  BlocksBadge,
  QuestionBadge,
  SpecReviewBadge,
} from "@/components/issue/attention-badge.tsx";
import { BulkActions } from "@/components/issue/bulk-actions.tsx";
import { useUndoableBulkStatus } from "@/components/issue/bulk-status-menu.tsx";
import {
  AssigneesAndWatchers,
  MetaEditButton,
} from "@/components/issue/issue-row.tsx";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import {
  LabelPicker,
  useCreateLabel,
} from "@/components/issue/label-picker.tsx";
import { MarkReadButton } from "@/components/issue/mark-read-button.tsx";
import { ProjectCommands } from "@/components/issue/project-commands.tsx";
import {
  StatusHeading,
  statusColumnColor,
} from "@/components/issue/status-pill.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import { IssueRef, REF_IN_TITLE } from "@/components/shared/issue-ref.tsx";
import { IssueTitle, untitledLine } from "@/components/shared/issue-title.tsx";
import {
  useCancelReturnRestore,
  useRegisterReturnArea,
  useRegisterReturnLane,
  useReturnLinkState,
} from "@/components/shared/return-context.tsx";
import { holds } from "@/lib/blocks.ts";
import {
  BOARD_WIDTH_CLASS,
  BOARD_WIDTH_NAME,
  BOARD_WIDTHS,
  type BoardWidth,
  DEFAULT_BOARD_WIDTH,
  parseBoardWidth,
} from "@/lib/board-width.ts";
import { MD_UP } from "@/lib/breakpoints.ts";
import { useLayoutContext } from "@/lib/content-width.tsx";
import type { PaneHost } from "@/lib/pane-host.ts";
import { pendingReminder } from "@/lib/remind-once.ts";
import {
  BOARD_CANVAS_REGION,
  boardColumnRegion,
  WINDOW_REGION,
} from "@/lib/return-view.ts";
import { groupState } from "@/lib/selection-group.ts";
import { useReturnView } from "@/lib/use-return-view.ts";

/**
 * What a card needs to edit its own labels and assignees (T-533). Absent
 * where a card is shown rather than worked on: the appearance preview.
 */
export type CardEdit = {
  slug: string;
  allLabels: Label[];
  members: Member[];
  onCreateLabel?: (name: string) => Promise<Label>;
  /** The server refuses labels and assignees without issue.triage. */
  canTriage: boolean;
};

/**
 * A column's select-all box (T-732). Absent without a selection to make:
 * below issue.triage, or on touch.
 */
type ColumnSelect = {
  stateOf: (issueNumbers: readonly number[]) => SelectionState;
  onSelectColumn: (issueNumbers: readonly number[]) => void;
};

/**
 * The rows of one scrolling region, read out of the DOM in display order
 * (T-407). Restoring a position means measuring boxes, so the rows have to be
 * the elements that exist rather than the query data behind them.
 *
 * `root` is the scrolling element itself and never the document, so nothing
 * drawn outside the region can end up as one of its rows — the board's copy
 * of a dragged card hangs off `body` for as long as a drag lasts.
 */
function returnRowsIn(
  root: HTMLElement | null,
  selector: string,
): { id: string; element: HTMLElement }[] {
  if (root === null) return [];
  const rows: { id: string; element: HTMLElement }[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    const id = element.dataset.returnId;
    if (id !== undefined) rows.push({ id, element });
  }
  return rows;
}

/**
 * Whether every column has answered. The restore waits for this because a
 * `scrollTop` written before the cards render lands on a box of zero height,
 * which the browser clamps back to 0 (T-407).
 *
 * A column that answered with an error counts: it has no cards to measure and
 * will never have any, and waiting on it would leave every other column at the
 * top too.
 *
 * Declared outside the component so the identity react-query memoizes against
 * stays the same between renders.
 */
const everyColumnAnswered = (
  results: readonly { isPending: boolean }[],
): boolean => results.every((result) => !result.isPending);

/**
 * Every card each column has read as `number:statusId`, columns in status
 * order and split by `|`. A string, so the page re-renders only when a card
 * arrives, leaves or moves.
 */
const boardRows = (
  results: readonly { data?: IssueListPage | undefined }[],
): string =>
  results
    .map(
      (result) =>
        result.data?.items
          .map((issue) => `${issue.number}:${issue.status.id}`)
          .join(" ") ?? "",
    )
    .join("|");

/**
 * The board's cards, column by column, each in one column only, as `Board`
 * needs them. Two columns' caches can both hold a card for a moment, between
 * a move and the refetch that settles it: it stands in the one its status
 * names, or else the first.
 */
function placeCards(rowsKey: string, statuses: readonly Status[]) {
  const lists = rowsKey
    .split("|")
    .map((list) =>
      list ? list.split(" ").map((row) => row.split(":").map(Number)) : [],
    );
  const home = new Map<number, number>();
  lists.forEach((list, at) => {
    for (const [number, statusId] of list) {
      if (number === undefined) continue;
      const held = home.get(number);
      const own = (column: number) => statuses[column]?.id === statusId;
      if (held === undefined || (own(at) && !own(held))) home.set(number, at);
    }
  });
  const statusOf = new Map<number, number>();
  const items = statuses.map((status, at) =>
    (lists[at] ?? []).flatMap(([number]) => {
      if (number === undefined || home.get(number) !== at) return [];
      statusOf.set(number, status.id);
      return [String(number)];
    }),
  );
  return { numbers: [...statusOf.keys()], statusOf, items };
}

const NO_LABELS: Label[] = [];
const NO_MEMBERS: Member[] = [];
const NO_NUMBERS: readonly number[] = [];
const NO_IDS: readonly string[] = [];
const NO_ISSUES: readonly IssueListItem[] = [];

const BOARD_LABELS = {
  select: (name: string) => `select ${name}`,
  fold: (status: string) => `Fold ${status}`,
  unfold: (status: string) => `Unfold ${status}`,
};

/**
 * The board's route. Where the shell's pane holds the board it draws nothing
 * here, as home draws nothing for the inbox (T-936).
 */
export function BoardRoute() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  const inPane = useLayoutContext().collection?.kind === "board";
  return inPane ? null : <BoardPage slug={slug} />;
}

/**
 * The card open over the board, whose link is marked current (T-936); its
 * look is the card's own (T-935).
 */
const OpenNumberContext = createContext<number | null>(null);

export function BoardPage({
  slug,
  pane,
}: {
  slug: string;
  /** In the shell's pane: the board's column scrolls in place of the window. */
  pane?: PaneHost;
}) {
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const createLabel = useCreateLabel(slug);
  const canCreateLabels = useCanIfLoaded(slug, "label.create");
  const canTriage = useCanIfLoaded(slug, "issue.triage");
  const allLabels = useQuery(labelsQuery(slug)).data;
  const members = useQuery(membersQuery(slug)).data;
  // Stable across the page's own re-renders, so the memoized columns and
  // cards below can skip them.
  const edit = useMemo<CardEdit>(
    () => ({
      slug,
      allLabels: allLabels ?? NO_LABELS,
      members: members ?? NO_MEMBERS,
      onCreateLabel: canCreateLabels ? createLabel : undefined,
      canTriage,
    }),
    [slug, allLabels, members, canCreateLabels, createLabel, canTriage],
  );
  const canvas = useRef<HTMLDivElement>(null);
  useRegisterReturnArea({
    region: BOARD_CANVAS_REGION,
    element: () => canvas.current,
    // Direct children only. Cards carry the same attribute, and every card in
    // here sits inside one of these columns, so an unscoped query would offer
    // the canvas a card as the column to come back to.
    rows: () => returnRowsIn(canvas.current, ":scope > [data-return-id]"),
    axis: "x",
  });
  const scroller = pane?.scroller;
  useRegisterReturnArea({
    // The name the window's scroll has always been kept under: in the pane
    // it is the pane's column that scrolls when the board does not fit.
    region: WINDOW_REGION,
    element: () => scroller?.current ?? null,
    // The document scroll has nothing to anchor against: what overflows it is
    // the board as a single block, and the columns all start at the same
    // height, so a remembered pixel says as much as any row could.
    rows: () => [],
  });
  const open = pane?.current;
  const openNumber = open?.slug === slug ? open.number : null;
  const columnsAnswered = useQueries({
    queries: statuses.data.map((status) => boardColumnQuery(slug, status.id)),
    combine: everyColumnAnswered,
  });
  // No filters, so the address is the whole target. The columns register the
  // rest themselves: a scrolling region and a pagination lane apiece, beside
  // the canvas and window regions above.
  useReturnView({
    target: { kind: "board", slug },
    ready: columnsAnswered,
  });
  const rowsKey = useQueries({
    queries: statuses.data.map((status) => boardColumnQuery(slug, status.id)),
    combine: boardRows,
  });
  const rows = useMemo(
    () => placeCards(rowsKey, statuses.data),
    [rowsKey, statuses.data],
  );
  const byStatus = useQuery(boardCountsQuery(slug)).data?.by_status;
  const columns = useMemo<BoardColumnPlaces[]>(
    () =>
      statuses.data.map((status, i) => ({
        id: String(status.id),
        items: rows.items[i] ?? NO_IDS,
        // Ordered by when each card last changed, so a card that changes
        // column lands on top (T-813).
        landsAt: 0,
        count: byStatus?.[String(status.id)],
      })),
    [statuses.data, rows, byStatus],
  );
  const [picked, setPicked] = useState<readonly number[]>(NO_NUMBERS);
  const selection = useSelection(rows.numbers, {
    selected: picked,
    onSelectedChange: setPicked,
  });
  // A selection is a mouse's (T-732): on touch the cards hide their boxes,
  // and the bar holds the project's actions alone.
  const pointerFine = useMediaQuery(POINTER_FINE);
  const bulk = canTriage && pointerFine;
  // Through a ref, so the callbacks keep their identity while the selection
  // changes under them, and the memoized columns skip what they need not see.
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  });
  const onSelectColumn = useCallback(
    (issueNumbers: readonly number[]) =>
      selectionRef.current.toggleGroup(issueNumbers),
    [],
  );
  // Keyed on what is selected rather than on the hook's own callbacks, which
  // change with every column that answers: a board loading with nothing
  // selected would otherwise re-render every column once per column.
  const selectedKey = selection.selected.join(" ");
  const selectedIds = useMemo(
    () => (selectedKey ? selectedKey.split(" ") : NO_IDS),
    [selectedKey],
  );
  const columnSelect = useMemo<ColumnSelect | null>(() => {
    if (!bulk) return null;
    const ticked = new Set(selectedIds.map(Number));
    return {
      stateOf: (issueNumbers) => groupState(ticked, issueNumbers),
      onSelectColumn,
    };
  }, [bulk, selectedIds, onSelectColumn]);
  const onSelectedChange = useCallback(
    (ids: string[]) => setPicked(ids.map(Number)),
    [],
  );
  const tint = useBoardColumnTint();
  const { folded, setFolded } = useBoardFolds(slug);
  const { width, setWidth } = useBoardWidth();
  // Below `md` a column is orz's swipe page, as wide as the screen allows,
  // so a width to pick would change nothing.
  const fixedColumns = useMediaQuery(MD_UP);
  const widthMenu = fixedColumns ? (
    <BoardWidthMenu width={width} onWidthChange={setWidth} />
  ) : null;
  // Only ids of columns on the board, so one left by a deleted status neither
  // folds anything nor survives the next write.
  const foldedIds = useMemo(
    () =>
      statuses.data
        .filter((status) => folded.has(status.id))
        .map((status) => String(status.id)),
    [statuses.data, folded],
  );
  const onFoldedChange = useCallback(
    (ids: string[]) => setFolded(ids.map(Number)),
    [setFolded],
  );
  // `Board` drops a column's cards from the selection when its own button
  // folds it; a fold made in another tab reaches this one only as storage.
  // Set only when something goes: an update that keeps the same ticks still
  // re-renders the page, and with it the board, after every move (T-959).
  useEffect(() => {
    if (foldedIds.length === 0 || picked.length === 0) return;
    const hidden = new Set(foldedIds.map(Number));
    const kept = picked.filter(
      (issueNumber) => !hidden.has(rows.statusOf.get(issueNumber) ?? -1),
    );
    if (kept.length < picked.length) setPicked(kept);
  }, [foldedIds, rows.statusOf, picked]);
  const moves = useRef<BoardMoves | null>(null);

  function onMove({ ids, to }: BoardMove) {
    const held = moves.current;
    if (held === null) return;
    const toStatus = statuses.data.find((s) => String(s.id) === to.column);
    if (!toStatus) return;
    const numbers = ids.map(Number);
    if (numbers.length > 1) {
      // The drop names a status, not a column to leave: ticked cards that
      // already sit in it stay where they are.
      const moving = numbers.filter(
        (issueNumber) => rows.statusOf.get(issueNumber) !== toStatus.id,
      );
      if (moving.length === 0) return;
      // The same move as Set status, so it says so and offers it back.
      held.bulkMove(
        moving.map((issueNumber) => ({
          number: issueNumber,
          fromStatusId: rows.statusOf.get(issueNumber),
        })),
        toStatus,
      );
      setPicked(NO_NUMBERS);
      return;
    }
    const [issueNumber] = numbers;
    if (issueNumber === undefined) return;
    const fromStatusId = rows.statusOf.get(issueNumber);
    if (fromStatusId === undefined || fromStatusId === toStatus.id) return;
    held.move({ slug, issueNumber, fromStatusId, toStatus });
  }

  return (
    // On the surface the shell gives a page that fills the viewport, to the
    // window's edges (T-914): the lanes cut through it to the page's ground.
    <OpenNumberContext.Provider value={openNumber}>
      <div className="flex min-h-0 flex-1 flex-col">
        {/* One bar, the list's (T-797): the project's own actions while
          nothing is selected, and the selection's alone once anything is
          (T-778). Its select-all box is the one way into selecting that
          needs no hover, and it selects every card on the board. */}
        <div className="shrink-0 px-3 pt-3">
          {bulk ? (
            <SelectionBar
              size="sm"
              aria-label="Board"
              count={selection.selected.length}
              total={rows.numbers.length}
              onSelectAll={selection.toggleAll}
              onClear={selection.clear}
              idle={
                <>
                  <ToolbarSpacer />
                  <ProjectCommands slug={slug} />
                  {widthMenu}
                </>
              }
            >
              <BulkActions
                slug={slug}
                statuses={statuses.data}
                issueNumbers={selection.selected}
                onMoved={selection.clear}
              />
            </SelectionBar>
          ) : (
            <Toolbar
              size="sm"
              aria-label="Board"
              className="min-h-11 px-1.5 py-1.5"
            >
              <ToolbarSpacer />
              <ProjectCommands slug={slug} />
              {widthMenu}
            </Toolbar>
          )}
        </div>
        <BoardMoveMutations slug={slug} moves={moves} />
        {/* 240px is the floor a cramped window degrades against: the page
          scrolls instead of the columns being crushed to nothing. */}
        <Board
          ref={canvas}
          aria-label="Board"
          className="min-h-60 flex-1"
          columns={columns}
          selected={bulk ? selectedIds : NO_IDS}
          onSelectedChange={bulk ? onSelectedChange : undefined}
          onMove={onMove}
          labels={BOARD_LABELS}
          tint={tint}
          folded={foldedIds}
          onFoldedChange={onFoldedChange}
        >
          {statuses.data.map((status) => (
            <StatusColumn
              key={status.id}
              slug={slug}
              status={status}
              edit={edit}
              bulk={bulk}
              select={columnSelect}
              folded={folded.has(status.id)}
              widthClass={BOARD_WIDTH_CLASS[width]}
            />
          ))}
        </Board>
        {columnsAnswered && <CardWarmUp />}
      </div>
    </OpenNumberContext.Provider>
  );
}

type BoardMoves = {
  move: ReturnType<typeof useBoardMove>["mutate"];
  bulkMove: ReturnType<typeof useUndoableBulkStatus>;
};

/**
 * Holds the board's two moves for the page (T-959). A mutation re-renders
 * whatever holds it at every state it passes through, and the page holding
 * them re-rendered with the board a frame into a drop: it read columns the
 * move had already written, and drew the move a task before the columns had
 * the cards to draw. Here those states re-render nothing.
 */
function BoardMoveMutations({
  slug,
  moves,
}: {
  slug: string;
  moves: RefObject<BoardMoves | null>;
}) {
  const { mutate: move } = useBoardMove();
  const bulkMove = useUndoableBulkStatus(slug);
  useEffect(() => {
    moves.current = { move, bulkMove };
  }, [moves, move, bulkMove]);
  return null;
}

/**
 * Kept in the ⋯ whatever the bar's width (T-941): a `ToolbarMenu` there is
 * orz's submenu row, its value and the mark of a width away from Medium
 * included.
 */
function BoardWidthMenu({
  width,
  onWidthChange,
}: {
  width: BoardWidth;
  onWidthChange: (width: BoardWidth) => void;
}) {
  return (
    <ToolbarOverflow>
      <ToolbarMenu
        icon={<MoveHorizontalIcon />}
        label="Column width"
        value={BOARD_WIDTH_NAME[width]}
        active={width !== DEFAULT_BOARD_WIDTH}
      >
        <DropdownMenuRadioGroup
          value={width}
          onValueChange={(next) => onWidthChange(parseBoardWidth(next))}
        >
          {BOARD_WIDTHS.map((w) => (
            <DropdownMenuRadioItem key={w} value={w}>
              {BOARD_WIDTH_NAME[w]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </ToolbarMenu>
    </ToolbarOverflow>
  );
}

// The column's own content never means to scroll sideways: titles use
// `wrap-anywhere` and the meta row clips rather than wraps (T-303, T-361).
// Tailwind's `overflow-y-auto` leaves the x axis computing to `auto`, and
// @orz/ui sets no overflow of its own, so without this the column is a
// horizontal scroll container too. Module scope: the hook gets one object.
const COLUMN_SCROLLBARS = { overflow: { x: "hidden", y: "scroll" } } as const;

/**
 * Memoized, with `IssueCard` and `BoardCardContent`, so a drag does not
 * re-render the board (T-691): the drag is state inside `Board`, and only
 * its own parts and `ColumnCards` read it.
 */
const StatusColumn = memo(function StatusColumn({
  slug,
  status,
  edit,
  bulk,
  select,
  folded,
  widthClass,
}: {
  slug: string;
  status: Status;
  edit: CardEdit;
  bulk: boolean;
  select: ColumnSelect | null;
  /**
   * Drawn as orz's strip, with no cards and no select-all. The column's query
   * stays: a drop onto the strip and the return to the board both read it.
   */
  folded: boolean;
  /** The reader's column width, from `BOARD_WIDTH_CLASS`. */
  widthClass: string;
}) {
  const column = useQuery(boardColumnQuery(slug, status.id));
  const statusKey = String(status.id);
  const total = useQuery({
    ...boardCountsQuery(slug),
    select: useCallback(
      (counts: IssueCounts) => counts.by_status[statusKey] ?? 0,
      [statusKey],
    ),
  }).data;
  // What the column has read is a page at a time (T-813), so it is the total
  // only once the column has read to the end.
  const count =
    total ??
    (column.data?.next_cursor === null ? column.data.items.length : undefined);
  const more = useColumnMore(slug, status.id, column.dataUpdatedAt);
  const remaining = Math.max(
    (total ?? 0) - (column.data?.items.length ?? 0),
    0,
  );
  // An optimistic move can leave the loaded cards one ahead of the counts
  // until the refetch settles; no row offers "0 more" meanwhile.
  const showMore =
    column.data !== undefined &&
    column.data.next_cursor !== null &&
    !(total !== undefined && remaining === 0);
  // Named like the column's scrolling region; lanes and regions are separate
  // registries, so the shared name is only for whoever reads a snapshot.
  useRegisterReturnLane({
    lane: boardColumnRegion(status.id),
    loaded: (column.data?.pages ?? 1) - 1,
    canLoadMore:
      column.data !== undefined &&
      column.data.next_cursor !== null &&
      !more.pending &&
      more.error === null,
    exhausted: (column.data?.next_cursor ?? null) === null,
    loadMore: more.loadNextPage,
  });
  const items = column.data?.items ?? NO_ISSUES;
  const numbers = useMemo(
    () => column.data?.items.map((issue) => issue.number) ?? NO_NUMBERS,
    [column.data],
  );
  const columnState = select?.stateOf(numbers) ?? "none";
  // The select-all box shows while a mouse is on the header row.
  const [headHover, setHeadHover] = useState(false);
  const headingId = useId();
  const refPrefix = useRefPrefix(slug);
  // One project-wide read that every column shares, not one per card.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues;
  const { slot, viewport } = useOverlayScrollbars(
    column.data !== undefined && !folded,
    COLUMN_SCROLLBARS,
  );
  const failure =
    column.isError && more.error === null ? (
      <LoadFailure
        size="xs"
        message="Couldn't load this column."
        detail={column.error?.message}
        onRetry={() => column.refetch()}
        retrying={column.isFetching}
        className="px-1"
      />
    ) : null;
  // A Load more that failed answers at the foot, where it was asked; the
  // same error is the query's too.
  const footer = showMore ? (
    <BoardCardsFooter className="flex shrink-0 items-center justify-center gap-2 py-1">
      <LoadMoreFooter
        pending={more.pending}
        error={more.error}
        onLoadMore={more.onClick}
        focusRequested={more.focusRequested}
      />
      {more.error === null && total !== undefined && (
        <span className="text-ui-sm text-muted-foreground tabular-nums">
          {remaining} more
        </span>
      )}
    </BoardCardsFooter>
  ) : null;

  return (
    <BoardColumn
      id={statusKey}
      name={status.name}
      aria-labelledby={headingId}
      data-testid={`column-${status.name}`}
      // The id and not the name `data-testid` carries above: a renamed status
      // is still the column the canvas has to find again (T-407).
      data-return-id={statusKey}
      // As stored, not the theme's version of its hue: the band runs right
      // above the status's own dot, which is drawn in the stored colour.
      color={statusColumnColor(status)}
      exact
      className={widthClass}
    >
      <BoardColumnHeader
        onPointerEnter={(e) => setHeadHover(e.pointerType !== "touch")}
        onPointerLeave={() => setHeadHover(false)}
      >
        <StatusHeading
          status={status}
          as="h2"
          id={headingId}
          select={
            select && !folded
              ? {
                  checked: columnState === "all",
                  indeterminate: columnState === "some",
                  disabled: numbers.length === 0,
                  onChange: () => select.onSelectColumn(numbers),
                  label: `select every issue in ${status.name}`,
                  revealed: headHover,
                }
              : undefined
          }
        />
        {count !== undefined && <GroupCount count={count} />}
      </BoardColumnHeader>
      {/* The overlay scrollbars are absolutely positioned against this box, so
          it has to be `relative` and it has to hug the scroll container: given
          the whole column instead, the bar is drawn over the header row too. */}
      {!folded && (
        <div ref={slot} className="relative flex min-h-0 flex-1 flex-col">
          <ColumnCards
            slug={slug}
            statusId={status.id}
            items={items}
            pending={column.isPending}
            failure={failure}
            footer={footer}
            viewport={viewport}
            edit={edit}
            bulk={bulk}
            watchers={watchers}
            refPrefix={refPrefix}
          />
        </div>
      )}
    </BoardColumn>
  );
});

/** The cards a column stands while it loads. */
const COLUMN_SKELETON = ["a", "b", "c"];

/**
 * A column's cards, laid out from the rows `Board` gives it (T-840): the
 * cards near the viewport, each placed where the virtualizer puts it, and
 * the place a drag would land among them.
 */
function ColumnCards({
  slug,
  statusId,
  items,
  pending,
  failure,
  footer,
  viewport,
  edit,
  bulk,
  watchers,
  refPrefix,
}: {
  slug: string;
  statusId: number;
  items: readonly IssueListItem[];
  pending: boolean;
  failure: ReactNode;
  footer: ReactNode;
  viewport: RefObject<HTMLDivElement | null>;
  edit: CardEdit;
  bulk: boolean;
  watchers: Record<string, Watcher[]> | undefined;
  refPrefix: string | null;
}) {
  const rows = useBoardRows();
  const failureShown = failure !== null;
  const cards = useCardWindow({ rows, viewport, failureShown });
  const byNumber = useMemo(
    () => new Map(items.map((issue) => [String(issue.number), issue])),
    [items],
  );
  // The overlay scrollbars type their viewport as a div; the scroll
  // container here is the board's list.
  const scroller = useCallback(
    (element: HTMLUListElement | null) => {
      viewport.current = element as HTMLElement | null as HTMLDivElement | null;
    },
    [viewport],
  );
  // The column registers its own scrolling region because the page above it
  // never holds this element (T-407). `viewport` and not `slot`: overlay
  // scrollbars adopt this list rather than inserting one of their own, so its
  // `scrollTop` is the reader's position whether or not the instance exists
  // yet, while `slot` only hosts the drawn bars and never scrolls.
  useRegisterReturnArea({
    region: boardColumnRegion(statusId),
    element: () => viewport.current,
    rows: () => returnRowsIn(viewport.current, "[data-return-id]"),
    locate: (id) => {
      const issue = items.find((each) => String(each.id) === id);
      if (issue === undefined) return undefined;
      const index = rows.findIndex(
        (row) => row.type === "card" && row.id === String(issue.number),
      );
      if (index < 0) return undefined;
      return startOf(cards.virtualizer, index);
    },
    settled: cards.settled,
  });

  return (
    <BoardCards
      ref={scroller}
      scrollToRow={cards.scrollToRow}
      // `pt-2`: the unread marker reaches 8px above a card and the box 6px
      // with its focus ring, where orz leaves room for the ring alone. The
      // native bar is hidden from the start rather than once the overlay
      // arrives, which is an idle callback later: on a platform whose bars
      // take room, the cards would otherwise narrow and widen again.
      className="relative pt-2 [scrollbar-width:none]"
    >
      {/* Not once the board has rows here. The page reads every column's
          answer for them, and can render with this one's before the column
          has been told it came: a skeleton left standing above the rows when
          they are measured moves where they start, and its leaving does not
          move them back (T-914). */}
      {pending && rows.length === 0 && (
        <DelayedSkeleton asChild>
          <li className="flex shrink-0 flex-col gap-2">
            {COLUMN_SKELETON.map((id) => (
              <Skeleton key={id} className="h-20 w-full" />
            ))}
          </li>
        </DelayedSkeleton>
      )}
      {failureShown && <li className="shrink-0">{failure}</li>}
      {rows.length > 0 && (
        <li
          ref={cards.list}
          aria-hidden
          className="shrink-0"
          style={{ height: cards.virtualizer.getTotalSize() }}
        />
      )}
      {cards.drawn.map((item) => {
        const row = rows[item.index];
        if (row === undefined) return null;
        if (row.type === "place") {
          return (
            <BoardPlaceholder
              key="place"
              ref={cards.virtualizer.measureElement}
              data-index={item.index}
              className="absolute inset-x-2 top-0"
              style={{ transform: `translateY(${item.start}px)` }}
            />
          );
        }
        const issue = byNumber.get(row.id);
        if (issue === undefined) return null;
        return (
          <IssueCard
            key={row.id}
            slug={slug}
            issue={issue}
            name={formatRef(refPrefix, issue.number)}
            bulk={bulk}
            edit={edit}
            watchers={watchers?.[row.id]}
            index={item.index}
            start={item.start}
            measure={cards.virtualizer.measureElement}
            onFocusCard={cards.onCardFocus}
            onBlurCard={cards.onCardBlur}
          />
        );
      })}
      {footer}
    </BoardCards>
  );
}

const IDLE_MORE = { pending: false, error: null, failedAt: 0 } as const;

/**
 * A column's Load more (T-813). The reader's button and the return restore's
 * replay share `loadNextPage`; only the button retires the restore and asks
 * for the focus hand-off a failure owes a click (T-411).
 */
function useColumnMore(slug: string, statusId: number, dataUpdatedAt: number) {
  const queryClient = useQueryClient();
  const cancelRestore = useCancelReturnRestore();
  const focusRequested = useRef(false);
  const inFlight = useRef(false);
  const [state, setState] = useState<{
    pending: boolean;
    error: Error | null;
    failedAt: number;
  }>(IDLE_MORE);
  // Any read of the column that lands after the failure has brought the
  // column up to date, so the failed page is no longer what the foot shows.
  const error =
    state.error !== null && state.failedAt === dataUpdatedAt
      ? state.error
      : null;

  function loadNextPage() {
    if (inFlight.current) return;
    inFlight.current = true;
    setState((current) => ({ ...current, pending: true }));
    loadMoreBoardColumn(queryClient, slug, statusId)
      .then(
        () => setState(IDLE_MORE),
        (caught: unknown) =>
          setState({
            pending: false,
            error: caught instanceof Error ? caught : new Error(String(caught)),
            failedAt:
              queryClient.getQueryState(
                boardColumnQuery(slug, statusId).queryKey,
              )?.dataUpdatedAt ?? 0,
          }),
      )
      .finally(() => {
        inFlight.current = false;
      });
  }

  function onClick() {
    // A Retry after a replayed page failed is the restore continuing, not the
    // reader taking over (T-407).
    if (error === null) cancelRestore();
    focusRequested.current = true;
    loadNextPage();
  }

  return {
    pending: state.pending,
    error,
    loadNextPage,
    onClick,
    focusRequested,
  };
}

/** Room a card gets before it is measured: a title line and a meta row. */
const CARD_ESTIMATE = 72;
/** `gap-2`, what separates the cards in `BoardCards`. */
const CARD_GAP = 8;

type ColumnVirtualizer = Virtualizer<HTMLElement, Element>;

/** A row's key: a card's id, or the one place a drag opens. */
const keyOf = (row: BoardRow | undefined, index: number): string | number =>
  row === undefined ? index : row.type === "card" ? row.id : "place";

/**
 * Where row `index` starts in the column's scrolled content. Rows measured
 * since the layout was last read — those mounted in the commit now running,
 * among them — are not in `measurementsCache` yet; reading the total size
 * rebuilds it first.
 */
function startOf(
  virtualizer: ColumnVirtualizer,
  index: number,
): number | undefined {
  virtualizer.getTotalSize();
  return virtualizer.measurementsCache[index]?.start;
}

/**
 * The rows in view before the column's rows changed, each with its distance
 * below the viewport's top edge, first one first.
 */
type HeldPlace = { key: VirtualItem["key"]; offset: number }[];

/**
 * A card leaving or arriving above the viewport, or a drag's place opening
 * there, moves every row below it. In a list laid out in flow the browser
 * holds the reader's place through that (scroll anchoring); rows placed by
 * transform give it nothing to hold on to, so the column does it (T-840).
 *
 * The anchor is the one T-407's snapshot takes — the first row whose top is
 * in view, not the row straddling the edge — with the rows after it as
 * stand-ins should it leave too. At the top of the column nothing is held, as
 * the browser holds nothing there: a card arriving is seen.
 */
function holdPlace(previous: ColumnVirtualizer): HeldPlace | null {
  const top = previous.scrollOffset ?? 0;
  if (top <= 0) return null;
  const held = previous
    .getVirtualItems()
    .filter((row) => row.start >= top)
    .slice(0, 6)
    .map((row) => ({ key: row.key, offset: row.start - top }));
  return held.length === 0 ? null : held;
}

/**
 * Where to scroll so the first held row still there sits where the first
 * held row sat: what is above stays put, and a row that left from among
 * those in view closes up from below, as in flow.
 */
function placeAgain(
  held: HeldPlace,
  virtualizer: ColumnVirtualizer,
  rows: readonly BoardRow[],
): number | undefined {
  const reading = held[0]?.offset ?? 0;
  for (const row of held) {
    const index = rows.findIndex((each, i) => keyOf(each, i) === row.key);
    if (index < 0) continue;
    const start = startOf(virtualizer, index);
    return start === undefined ? undefined : start - reading;
  }
  return undefined;
}

const NO_INDEXES: readonly number[] = [];

/**
 * The rows a column draws (T-840): those near its viewport, and the card
 * holding focus wherever the column is scrolled. React's focus events follow
 * the component tree through portals, so that includes its open label and
 * assignee menus; scrolled away, it would drop focus to the body. A card a
 * drag lifts is no row at all: `Board` follows the pointer with a copy.
 */
function useCardWindow({
  rows,
  viewport,
  failureShown,
}: {
  rows: readonly BoardRow[];
  viewport: RefObject<HTMLElement | null>;
  failureShown: boolean;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const pinned = useMemo(() => {
    if (focusedId === null) return NO_INDEXES;
    const index = rows.findIndex(
      (row) => row.type === "card" && row.id === focusedId,
    );
    return index < 0 ? NO_INDEXES : [index];
  }, [rows, focusedId]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const drawn = defaultRangeExtractor(range);
      const extra = pinned.filter((index) => !drawn.includes(index));
      // In index order, so the DOM still reads top to bottom: Tab, the return
      // snapshot's rows and the sweep all walk it in that order.
      return extra.length === 0
        ? drawn
        : [...drawn, ...extra].sort((a, b) => a - b);
    },
    [pinned],
  );
  // By card, so a size already measured follows its card when a card above
  // it moves away, rather than staying with the slot.
  const getItemKey = useCallback(
    (index: number) => keyOf(rows[index], index),
    [rows],
  );
  const estimateSize = useCallback(
    (index: number) => {
      const row = rows[index];
      return row?.type === "place" ? row.height : CARD_ESTIMATE;
    },
    [rows],
  );
  const list = useRef<HTMLLIElement>(null);
  // Where the rows start inside the scrolled content — the list's padding,
  // and a failed refresh's notice when one sits above them — and the padding
  // alone, which scrolling to the first row leaves above it.
  const [margin, setMargin] = useState({ scroll: 0, padding: 0 });
  const instance = useRef<ColumnVirtualizer | null>(null);
  // Read before `useVirtualizer` hands the instance this render's rows: the
  // only moment the old layout and the reader's position are both still there.
  const held = useRef<HeldPlace | null>(null);
  const previous = instance.current;
  if (previous !== null && previous.options.getItemKey !== getItemKey) {
    held.current = holdPlace(previous);
  }
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize,
    getItemKey,
    gap: CARD_GAP,
    overscan: 5,
    scrollMargin: margin.scroll,
    scrollPaddingStart: margin.padding,
    rangeExtractor,
  });
  // Kept as the very array the virtualizer handed out: it returns that same
  // array until a size, the range or an option changes, so a different one
  // later is a layout it holds and the column has not drawn.
  const drawn = virtualizer.getVirtualItems();
  const shown = useRef<VirtualItem[] | null>(null);
  useLayoutEffect(() => {
    shown.current = drawn;
  });
  /**
   * Every row drawn is measured, and drawn where its size puts it. A size the
   * virtualizer takes after a commit moves the rows below that one only when
   * the column renders again, which can be a frame later: a restore placing in
   * between would read the anchor where it was drawn, and that render then
   * moves it (T-860).
   */
  const settled = useCallback(() => {
    const now = virtualizer.getVirtualItems();
    if (now !== shown.current) return false;
    const sized = new Set(virtualizer.takeSnapshot().map((row) => row.key));
    return now.every((row) => sized.has(row.key));
  }, [virtualizer]);
  useLayoutEffect(() => {
    instance.current = virtualizer;
  }, [virtualizer]);
  // `held` was filled during the render that brought these rows.
  useLayoutEffect(() => {
    const place = held.current;
    held.current = null;
    const scroller = viewport.current;
    if (place === null || scroller === null) return;
    const to = placeAgain(place, virtualizer, rows);
    if (to !== undefined && Math.abs(to - scroller.scrollTop) >= 1) {
      scroller.scrollTop = to;
    }
  }, [rows, virtualizer, viewport]);
  const hasRows = rows.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies(hasRows): the list mounts with the first row, and only then is there anything to measure.
  // biome-ignore lint/correctness/useExhaustiveDependencies(failureShown): the notice above the rows is what moves them.
  useLayoutEffect(() => {
    const at = list.current;
    const scroller = viewport.current;
    if (at === null || scroller === null) return;
    const scroll = Math.round(
      at.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop,
    );
    const padding =
      Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
    setMargin((now) =>
      now.scroll === scroll && now.padding === padding
        ? now
        : { scroll, padding },
    );
  }, [hasRows, failureShown, viewport]);
  const onCardFocus = useCallback((id: string) => setFocusedId(id), []);
  const onCardBlur = useCallback(
    (id: string) =>
      setFocusedId((current) => (current === id ? null : current)),
    [],
  );
  // `Board` asks for a row it needs drawn: a card moved by key into a place
  // not drawn, to give it the focus, and the place a drag opens at the top of
  // a column scrolled down, once the drag rests there.
  const scrollToRow = useCallback(
    (index: number) => virtualizer.scrollToIndex(index),
    [virtualizer],
  );
  return {
    virtualizer,
    drawn,
    settled,
    list,
    onCardFocus,
    onCardBlur,
    scrollToRow,
  };
}

/**
 * One card, placed where its column's virtualizer puts it. Memoized on its
 * own data and its place, so a drag re-renders only the cards it moves, and
 * never their content (T-691); ticked or not is read by `BoardCard` and
 * `BoardCardSelect` from the board.
 */
const IssueCard = memo(function IssueCard({
  slug,
  issue,
  name,
  bulk,
  edit,
  watchers,
  index,
  start,
  measure,
  onFocusCard,
  onBlurCard,
}: {
  slug: string;
  issue: IssueListItem;
  /** The card's ref, which a move and its box are said by. */
  name: string;
  bulk: boolean;
  edit: CardEdit;
  watchers?: Watcher[];
  index: number;
  /** From the top of the column's scrolled content. */
  start: number;
  measure: (node: Element | null) => void;
  onFocusCard: (id: string) => void;
  onBlurCard: (id: string) => void;
}) {
  const id = String(issue.number);
  // Taken down with the focus in it, lifted by a drag or moved to another
  // column, the card no longer holds the focus its column pins it for.
  useEffect(() => () => onBlurCard(id), [onBlurCard, id]);
  return (
    <BoardCard
      id={id}
      name={name}
      ref={measure}
      data-index={index}
      // The card's own id. The number is a per-project address that a move
      // between projects replaces, and a snapshot outlives the board it was
      // taken from (T-407).
      data-return-id={String(issue.id)}
      className="absolute inset-x-2 top-0"
      style={{ transform: `translateY(${start}px)` }}
      onFocus={() => onFocusCard(id)}
      onBlur={() => onBlurCard(id)}
    >
      {/* On the card's corner, where the drag's count appears for the same
          selection (T-732). 6px out plus the focus ring stays inside the
          list's 8px padding, which clips. */}
      {bulk && (
        <BoardCardSelect id={id} className="absolute -top-1.5 -left-1.5" />
      )}
      <BoardCardContent
        slug={slug}
        issue={issue}
        edit={edit}
        watchers={watchers}
      />
    </BoardCard>
  );
});

/**
 * Above the title link's hit area, which covers the card: what keeps a click
 * or a hover of its own.
 */
const ABOVE_LINK = "relative z-1";

export const BoardCardContent = memo(function BoardCardContent({
  slug,
  issue,
  edit,
  watchers = NO_WATCHERS,
}: {
  slug: string;
  issue: IssueListItem;
  edit?: CardEdit;
  /** This card's card-level watchers (T-540). */
  watchers?: readonly Watcher[];
}) {
  const editable = edit?.canTriage ? edit : undefined;
  const placement = useRefPlacement("board");
  const current = useContext(OpenNumberContext) === issue.number;
  // The board this card was opened from, carried as history state on the
  // navigation itself (T-407), so whatever opens the link carries it.
  const returnState = useReturnLinkState();
  const hasAvatars = issue.assignees.length > 0 || watchers.length > 0;
  // Only `after` seats the ref on the meta row; under the other two a plain
  // card has nothing left to put there, and an empty flex row still spends
  // its top margin.
  const showMeta =
    editable !== undefined ||
    placement === "after" ||
    issue.labels.length > 0 ||
    hasAvatars ||
    issue.blocked_by.some(holds) ||
    issue.blocks.some(holds);
  // Not positioned: the title link's hit area reaches out to the card.
  return (
    <div>
      {/* The title and, floated in the card's top-right corner, the cluster:
          what waits on the reader and the unread marker, as a list row has
          them (T-935, T-954). Not positioned either, for the same reason.
          `flow-root`, so the float stays in this band whatever the title. */}
      <div className="flow-root">
        {/* Floated, so only the title's first line gives way to it and the
            rest run to the card's edge; before the link in the document,
            because a float sits beside the text that follows it. As tall as
            that line, so it centres on it; empty, not drawn. */}
        <span
          className={clsx(
            "float-right ms-1.5 flex h-lh items-center gap-1 empty:hidden",
            ABOVE_LINK,
          )}
        >
          {issue.open_questions > 0 && (
            <QuestionBadge
              slug={slug}
              issueNumber={issue.number}
              count={issue.open_questions}
              from="board"
              quiet={issue.questions_reminded}
            />
          )}
          {issue.spec_review_status === "unreviewed" && (
            <SpecReviewBadge
              slug={slug}
              issueNumber={issue.number}
              version={issue.spec_version}
              from="board"
              quiet={issue.spec_review_reminded}
            />
          )}
          {(issue.unread || issue.unblocked) && (
            <MarkReadButton
              slug={slug}
              number={issue.number}
              unread={issue.unread}
              unreadComments={issue.unread_comments}
              muted={issue.muted}
              unblocked={issue.unblocked}
              reminder={pendingReminder(
                issue,
                issue.spec_review_status === "unreviewed",
              )}
            />
          )}
        </span>
        <BoardCardLink asChild>
          <CardLink
            slug={slug}
            number={issue.number}
            from="board"
            state={returnState}
            aria-current={current ? "page" : undefined}
            className={clsx(
              // `anywhere` rather than `break-word`, which stops taking
              // effect in a shrink-to-fit box (T-303).
              "block wrap-anywhere",
              untitledLine(issue),
            )}
          >
            {placement === "before" && (
              <>
                <IssueRef
                  slug={slug}
                  number={issue.number}
                  className={clsx("font-normal", REF_IN_TITLE)}
                />{" "}
              </>
            )}
            <IssueTitle item={issue} />
          </CardLink>
        </BoardCardLink>
      </div>
      {/* Its own line sits outside the link: the ref reads as a caption under
          the title rather than as more of it. */}
      {placement === "own_line" && (
        <IssueRef slug={slug} number={issue.number} className="mt-0.5 block" />
      )}
      {/* Clipped, not wrapped: everything on this row is a nowrap chip that
          reads worse broken mid-token than cut at the card edge (T-303).
          `overflow-hidden` clips at the padding box, so `pb-1` moves the
          lower clip edge down by the distance UserAvatar's bot badge extends
          below the avatar (`-bottom-1` there). `-mb-1` takes those 4px back
          out of the parent's flow, so the card height is unchanged (T-361).
          The top edge does the same for the live dot and its ring, which
          reach 4px above a watching avatar (T-540): `pt-1` moves the clip
          up and `mt-0.5` is the `mt-1.5` that was there, less those 4px.

          The column names the status, so the card draws none: a dot here
          would be its colour parted from its name (T-952). */}
      {showMeta && (
        <div
          data-card-meta=""
          className="mt-0.5 flex flex-wrap items-center gap-1.5 overflow-hidden pt-1 pb-1 -mb-1"
        >
          {placement === "after" && (
            <IssueRef slug={slug} number={issue.number} />
          )}
          <BlockedBadge
            slug={slug}
            blockedBy={issue.blocked_by}
            className={ABOVE_LINK}
          />
          <BlocksBadge
            slug={slug}
            blocks={issue.blocks}
            className={ABOVE_LINK}
          />
          <LabelChips labels={issue.labels} />
          {editable && <CardLabelEdit issue={issue} edit={editable} />}
          {/* `pr-1.5` equals the distance the bot badge extends past its
              avatar (`-right-1.5` on UserAvatar), so `ml-auto` stops the
              last avatar 6px earlier and the badge stays inside the clip.
              Applied only when the group holds an avatar, watchers included,
              because on an empty span those 6px still count as width and can
              push a label chip onto the next line (T-361). */}
          <span
            className={clsx(
              "ml-auto flex items-center gap-1",
              ABOVE_LINK,
              hasAvatars && "pr-1.5",
            )}
          >
            {/* Ahead of the avatars, so the hidden icon's room does not
                push them in from the edge (T-536). */}
            {editable && <CardAssigneeEdit issue={issue} edit={editable} />}
            <AssigneesAndWatchers issue={issue} watchers={watchers} />
          </span>
        </div>
      )}
    </div>
  );
});

const NO_WATCHERS: readonly Watcher[] = [];

/**
 * The card's edit icons wait for the pointer (T-533), so a board of cards is
 * not a board of icons. Hidden by opacity rather than removed, so the card
 * does not change height under the pointer that arrives. A device that cannot
 * hover never gets the pointer there, so it always sees them; neither does a
 * keyboard, which gets them once focus is anywhere on the card.
 */
const CARD_EDIT_VISIBILITY =
  "z-1 opacity-0 group-hover/board-card:opacity-100 group-focus-within/board-card:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100";

function CardLabelEdit({
  issue,
  edit,
}: {
  issue: IssueListItem;
  edit: CardEdit;
}) {
  const { mutate } = useIssueLabelsMutation();
  return (
    <LabelPicker
      allLabels={edit.allLabels}
      selected={issue.labels}
      onToggle={(label) =>
        mutate({
          slug: edit.slug,
          issueNumber: issue.number,
          labels: toggledById(issue.labels, label),
        })
      }
      onCreate={edit.onCreateLabel}
      trigger={
        <MetaEditButton
          label="Edit labels"
          icon={<TagIcon className="size-3.5" />}
          className={CARD_EDIT_VISIBILITY}
        />
      }
    />
  );
}

function CardAssigneeEdit({
  issue,
  edit,
}: {
  issue: IssueListItem;
  edit: CardEdit;
}) {
  const { mutate } = useIssueAssigneesMutation();
  return (
    <AssigneePicker
      members={edit.members}
      selectedIds={issue.assignees.map((user) => user.id)}
      onToggle={(userId) => {
        const user =
          issue.assignees.find((u) => u.id === userId) ??
          edit.members.find((m) => m.user.id === userId)?.user;
        if (!user) return;
        mutate({
          slug: edit.slug,
          issueNumber: issue.number,
          assignees: toggledById(issue.assignees, user),
        });
      }}
      trigger={
        <MetaEditButton
          label="Edit assignees"
          icon={<UserPlusIcon className="size-3.5" />}
          className={clsx("self-center", CARD_EDIT_VISIBILITY)}
        />
      }
    />
  );
}
