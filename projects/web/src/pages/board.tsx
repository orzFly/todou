import {
  closestCorners,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  getClientRect,
  type MeasuringConfiguration,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { cn } from "@orz/ui";
import { Checkbox } from "@orz/ui/components/checkbox";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import { SelectionBar } from "@orz/ui/components/selection-bar";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { Toolbar, ToolbarSpacer } from "@orz/ui/components/toolbar";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useOverlayScrollbars } from "@orz/ui/hooks/use-overlay-scrollbars";
import { type SelectionState, useSelection } from "@orz/ui/hooks/use-selection";
import { useSweepSelect } from "@orz/ui/hooks/use-sweep-select";
import {
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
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
import { TagIcon, UserPlusIcon } from "lucide-react";
import {
  memo,
  type PointerEvent,
  type RefObject,
  useCallback,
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
import { useRefPlacement } from "@/api/prefs.ts";
import {
  labelsQuery,
  membersQuery,
  projectWatchersQuery,
  statusesQuery,
  useCanIfLoaded,
} from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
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
import { StatusHeading } from "@/components/issue/status-pill.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import { IssueRef } from "@/components/shared/issue-ref.tsx";
import { IssueTitle, untitledLine } from "@/components/shared/issue-title.tsx";
import {
  useCancelReturnRestore,
  useRegisterReturnArea,
  useRegisterReturnLane,
  useReturnLinkState,
} from "@/components/shared/return-context.tsx";
import { openBlockCount } from "@/lib/blocks.ts";
import {
  BOARD_CANVAS_REGION,
  boardColumnRegion,
  WINDOW_REGION,
} from "@/lib/return-view.ts";
import { groupState } from "@/lib/selection-group.ts";
import { useReturnView } from "@/lib/use-return-view.ts";

/**
 * What a card needs to edit its own labels and assignees (T-533). Absent on
 * the drag overlay's copy, which is a picture of a card and nothing more.
 */
export type CardEdit = {
  slug: string;
  allLabels: Label[];
  members: Member[];
  onCreateLabel?: (name: string) => Promise<Label>;
  /** The server refuses labels and assignees without issue.triage. */
  canTriage: boolean;
};

type CardDragData = {
  issueNumber: number;
  fromStatusId: number;
  issue: IssueListItem;
  /** Picking up a selected card picks up the whole selection (T-708). */
  selected: boolean;
};

/**
 * The selection as the columns see it (T-708). Absent without issue.triage:
 * status is all a selection does, and the server refuses it below that role.
 */
type BoardSelect = {
  isSelected: (issueNumber: number) => boolean;
  stateOf: (issueNumbers: readonly number[]) => SelectionState;
  onSelect: (issueNumber: number, extend: boolean) => void;
  onSelectColumn: (issueNumbers: readonly number[]) => void;
};

/**
 * The rows of one scrolling region, read out of the DOM in display order
 * (T-407). Restoring a position means measuring boxes, so the rows have to be
 * the elements that exist rather than the query data behind them.
 *
 * `root` is the scrolling element itself and never the document, so nothing
 * drawn outside the region can end up as one of its rows — `<DragOverlay/>`
 * holds a copy of the dragged card in a fixed box of its own for as long as a
 * drag lasts.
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
 * Every card on the board as `number:statusId`, columns left to right and
 * cards top to bottom — the order a shift-click range runs in. A string, so
 * the page re-renders only when a card arrives, leaves or moves.
 */
const boardRows = (
  results: readonly { data?: IssueListPage | undefined }[],
): string =>
  results
    .flatMap(
      (result) =>
        result.data?.items.map(
          (issue) => `${issue.number}:${issue.status.id}`,
        ) ?? [],
    )
    .join(" ");

const NO_LABELS: Label[] = [];
const NO_MEMBERS: Member[] = [];
const NO_NUMBERS: readonly number[] = [];
const NO_ISSUES: readonly IssueListItem[] = [];

/**
 * dnd-kit measures a draggable with its CSS transform taken back out, on the
 * assumption that the only transform on it is the drag's own. A card's is not:
 * `translateY` is where the column placed it (T-840), and the drag moves the
 * overlay, never the card. Measured that way every card sat at the top of its
 * list, so the overlay started there instead of under the pointer, and a drop
 * that found that spot scrolled out of view scrolled the column (T-874).
 */
const MEASURE_AS_DRAWN: MeasuringConfiguration = {
  draggable: { measure: getClientRect },
};

export function BoardPage() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const createLabel = useCreateLabel(slug);
  const canCreateLabels = useCanIfLoaded(slug, "label.create");
  const canTriage = useCanIfLoaded(slug, "issue.triage");
  const allLabels = useQuery(labelsQuery(slug)).data;
  const members = useQuery(membersQuery(slug)).data;
  // Stable across the page's own re-renders — a drag starting and ending is
  // two of them — so the memoized columns and cards below can skip them.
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
  useRegisterReturnArea({
    region: WINDOW_REGION,
    element: () => null,
    // The document scroll has nothing to anchor against: what overflows it is
    // the board as a single block, and the columns all start at the same
    // height, so a remembered pixel says as much as any row could.
    rows: () => [],
  });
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
  const rows = useMemo(() => {
    const statusOf = new Map<number, number>();
    for (const row of rowsKey ? rowsKey.split(" ") : []) {
      const [number, statusId] = row.split(":").map(Number);
      statusOf.set(number as number, statusId as number);
    }
    return { numbers: [...statusOf.keys()], statusOf };
  }, [rowsKey]);
  const selection = useSelection(rows.numbers);
  // A selection is a mouse's (T-732): on touch the cards hide their boxes,
  // and the bar holds the project's actions alone.
  const pointerFine = useMediaQuery(POINTER_FINE);
  const bulk = canTriage && pointerFine;
  const selecting = selection.selected.length > 0;
  // Through a ref, so the callbacks keep their identity while the selection
  // changes under them, and the memoized columns skip what they need not see.
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  });
  const onSelect = useCallback(
    (issueNumber: number, extend: boolean) =>
      selectionRef.current.toggle(issueNumber, { extend }),
    [],
  );
  const sweep = useSweepSelect({
    isSelected: (issueNumber: number) =>
      selectionRef.current.isSelected(issueNumber),
    paint: (issueNumbers: readonly number[], on: boolean) =>
      selectionRef.current.paint(issueNumbers, on),
    parse: Number,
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
  const select = useMemo<BoardSelect | null>(() => {
    if (!canTriage) return null;
    const picked = new Set(
      selectedKey ? selectedKey.split(" ").map(Number) : [],
    );
    return {
      isSelected: (issueNumber) => picked.has(issueNumber),
      stateOf: (issueNumbers) => groupState(picked, issueNumbers),
      onSelect,
      onSelectColumn,
    };
  }, [canTriage, selectedKey, onSelect, onSelectColumn]);
  const move = useBoardMove();
  const bulkMove = useUndoableBulkStatus(slug);
  const [drag, setDrag] = useState<{
    issue: IssueListItem;
    count: number;
  } | null>(null);
  // The cards a drag carries, fixed when it starts: the selection in screen
  // order when the card picked up is part of it, that card alone otherwise.
  const dragGroup = useRef<readonly number[]>(NO_NUMBERS);
  // Require a small drag distance so plain clicks still navigate.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );
  // The click fired after a drop would natively navigate the title link:
  // dnd-kit only stops the click's propagation (React handlers never run,
  // so the Link can't preventDefault), and an anchor's default action does
  // not need propagation to complete. Window capture is the one spot that
  // runs before dnd-kit's document-capture listener, so cancel it there.
  const dragHappened = useRef(false);
  useEffect(() => {
    const reset = () => {
      dragHappened.current = false;
    };
    const swallowPostDragClick = (event: MouseEvent) => {
      if (dragHappened.current) {
        dragHappened.current = false;
        event.preventDefault();
      }
    };
    window.addEventListener("pointerdown", reset, { capture: true });
    window.addEventListener("click", swallowPostDragClick, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", reset, { capture: true });
      window.removeEventListener("click", swallowPostDragClick, {
        capture: true,
      });
    };
  }, []);

  function onDragStart(event: DragStartEvent) {
    dragHappened.current = true;
    const data = event.active.data.current as CardDragData | undefined;
    if (!data) {
      dragGroup.current = NO_NUMBERS;
      setDrag(null);
      return;
    }
    dragGroup.current =
      data.selected && selection.selected.length > 1
        ? selection.selected
        : [data.issueNumber];
    setDrag({ issue: data.issue, count: dragGroup.current.length });
  }

  function onDragEnd(event: DragEndEvent) {
    const group = dragGroup.current;
    dragGroup.current = NO_NUMBERS;
    setDrag(null);
    const over = event.over;
    const data = event.active.data.current as CardDragData | undefined;
    if (!over || !data) return;
    const toStatus = statuses.data.find((s) => s.id === Number(over.id));
    if (!toStatus) return;
    if (group.length > 1) {
      // The drop names a status, not a column to leave: selected cards that
      // already sit in it stay where they are.
      const moving = group.filter(
        (issueNumber) => rows.statusOf.get(issueNumber) !== toStatus.id,
      );
      if (moving.length === 0) return;
      // The same move as Set status, so it says so and offers it back.
      bulkMove(
        moving.map((issueNumber) => ({
          number: issueNumber,
          fromStatusId: rows.statusOf.get(issueNumber),
        })),
        toStatus,
      );
      selection.clear();
      return;
    }
    if (toStatus.id === data.fromStatusId) return;
    move.mutate({
      slug,
      issueNumber: data.issueNumber,
      fromStatusId: data.fromStatusId,
      toStatus,
    });
  }

  return (
    <DndContext
      sensors={sensors}
      measuring={MEASURE_AS_DRAWN}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        dragGroup.current = NO_NUMBERS;
        setDrag(null);
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        {/* One bar, the list's (T-797): the project's own actions while
            nothing is selected, and the selection's alone once anything is
            (T-778). Its select-all box is the one way into selecting that
            needs no hover, and it selects every card on the board. */}
        <div className="shrink-0">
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
            </Toolbar>
          )}
        </div>
        {/* 240px is the floor a cramped window degrades against: this row
            bursts the canvas and overflows visibly, so the page scrolls
            instead of the columns being crushed to nothing. */}
        <div
          ref={canvas}
          className="group/select flex min-h-60 flex-1 gap-4 overflow-x-auto"
          // Once anything is selected, every card shows its box (T-732).
          data-selecting={selecting ? "" : undefined}
          onPointerDownCapture={
            canTriage ? sweep.onPointerDownCapture : undefined
          }
        >
          {statuses.data.map((status) => (
            <BoardColumn
              key={status.id}
              slug={slug}
              status={status}
              edit={edit}
              select={select}
            />
          ))}
        </div>
      </div>
      {/* The dragged card is rendered in an overlay because the original
          sits inside a column scroll container that would clip it as soon
          as it crosses the column edge. */}
      <DragOverlay>
        {drag && (
          <div className="relative cursor-grabbing">
            {/* The rest of the selection, as the edge of a stack under the
                card that was picked up. */}
            {drag.count > 1 && (
              <div className="absolute inset-0 translate-x-1.5 translate-y-1.5 rounded-md border bg-background shadow-overlay" />
            )}
            <div className="relative rounded-md border bg-background p-2.5 shadow-overlay">
              <BoardCardContent slug={slug} issue={drag.issue} />
            </div>
            {drag.count > 1 && (
              <span
                data-testid="drag-count"
                className="absolute -top-2 -left-2 min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 font-medium text-primary-foreground tabular-nums"
              >
                {drag.count}
              </span>
            )}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

/**
 * Memoized, with `BoardCardContent`, so a drag does not re-render the board
 * (T-691): picking a card up sets state on the page, and dnd-kit's context
 * re-renders every column and card each time the pointer crosses into
 * another column. Only the thin droppable and draggable shells take those.
 */
// The column's own content never means to scroll sideways: titles use
// `wrap-anywhere` and the meta row clips rather than wraps (T-303, T-361).
// Tailwind's `overflow-y-auto` leaves the x axis computing to `auto`, and
// @orz/ui sets no overflow of its own, so without this the column is a
// horizontal scroll container too. Module scope: the hook gets one object.
const COLUMN_SCROLLBARS = { overflow: { x: "hidden", y: "scroll" } } as const;

const BoardColumn = memo(function BoardColumn({
  slug,
  status,
  edit,
  select,
}: {
  slug: string;
  status: Status;
  edit: CardEdit;
  select: BoardSelect | null;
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
  // One project-wide read that every column shares, not one per card.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues;
  const { setNodeRef, isOver, active } = useDroppable({ id: status.id });
  const { slot, viewport } = useOverlayScrollbars(
    column.data !== undefined,
    COLUMN_SCROLLBARS,
  );
  const failureShown = column.isError && more.error === null;
  const cards = useCardWindow({
    items,
    viewport,
    draggedId: (active?.data.current as CardDragData | undefined)?.issue.id,
    failureShown,
  });
  // The column registers its own scrolling region because the page above it
  // never holds this element (T-407). `viewport` and not `slot`: overlay
  // scrollbars adopt this div rather than inserting one of their own, so its
  // `scrollTop` is the reader's position whether or not the instance exists
  // yet, while `slot` only hosts the drawn bars and never scrolls.
  useRegisterReturnArea({
    region: boardColumnRegion(status.id),
    element: () => viewport.current,
    rows: () => returnRowsIn(viewport.current, "[data-return-id]"),
    locate: (id) => {
      const index = items.findIndex((issue) => String(issue.id) === id);
      if (index < 0) return undefined;
      return startOf(cards.virtualizer, index);
    },
    settled: cards.settled,
  });

  return (
    // A tint and no frame: the cards keep theirs, and a card in a frame in
    // a frame is one frame too many (T-797). The drop ring stays.
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-frame bg-muted/40",
        isOver && "ring-2 ring-ring",
      )}
      data-testid={`column-${status.name}`}
      // The id and not the name `data-testid` carries above: a renamed status
      // is still the column the canvas has to find again (T-407).
      data-return-id={String(status.id)}
    >
      <div
        className="flex shrink-0 items-center gap-2 px-3 py-2 text-sm"
        onPointerEnter={(e) => setHeadHover(e.pointerType !== "touch")}
        onPointerLeave={() => setHeadHover(false)}
      >
        <StatusHeading
          status={status}
          as="h2"
          id={headingId}
          select={
            select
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
      </div>
      {/* The overlay scrollbars are absolutely positioned against this box, so
          it has to be `relative` and it has to hug the scroll container: given
          the whole column instead, the bar is drawn over the header row too.
          The native bar is hidden from the start rather than once the overlay
          arrives, which is an idle callback later: on a platform whose bars
          take room, the cards would otherwise narrow and widen again. */}
      <div ref={slot} className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={viewport}
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 [scrollbar-width:none]"
        >
          {column.isPending && (
            <DelayedSkeleton className="flex shrink-0 flex-col gap-2">
              {COLUMN_SKELETON.map((id) => (
                <Skeleton key={id} className="h-20 w-full" />
              ))}
            </DelayedSkeleton>
          )}
          {/* A Load more that failed answers at the foot, where it was
              asked; the same error is the query's too. */}
          {failureShown && (
            <LoadFailure
              size="xs"
              message="Couldn't load this column."
              detail={column.error?.message}
              onRetry={() => column.refetch()}
              retrying={column.isFetching}
              className="px-1"
            />
          )}
          {items.length > 0 && (
            <div
              ref={cards.list}
              className="relative shrink-0"
              style={{ height: cards.virtualizer.getTotalSize() }}
            >
              {cards.rows.map((row) => {
                const issue = items[row.index];
                if (issue === undefined) return null;
                return (
                  <BoardCard
                    key={issue.id}
                    slug={slug}
                    issue={issue}
                    statusId={status.id}
                    edit={edit}
                    watchers={watchers?.[String(issue.number)]}
                    selected={select?.isSelected(issue.number) ?? false}
                    onSelect={select?.onSelect}
                    place={{
                      index: row.index,
                      top: row.start - cards.virtualizer.options.scrollMargin,
                      measure: cards.virtualizer.measureElement,
                      onFocus: cards.onCardFocus,
                      onBlur: cards.onCardBlur,
                    }}
                  />
                );
              })}
            </div>
          )}
          {showMore && (
            <div className="flex shrink-0 items-center justify-center gap-2 py-1">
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
            </div>
          )}
        </div>
      </div>
    </section>
  );
});

/** The cards a column stands while it loads. */
const COLUMN_SKELETON = ["a", "b", "c"];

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
/** `gap-2`, what separated the cards when the column was a flex list. */
const CARD_GAP = 8;
const estimateCard = () => CARD_ESTIMATE;

/**
 * Where card `index` starts in the column's scrolled content. Cards measured
 * since the layout was last read — those mounted in the commit now running,
 * among them — are not in `measurementsCache` yet; reading the total size
 * rebuilds it first.
 */
function startOf(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  index: number,
): number | undefined {
  virtualizer.getTotalSize();
  return virtualizer.measurementsCache[index]?.start;
}

/**
 * The cards in view before the column's list changed, each with its distance
 * below the viewport's top edge, first one first.
 */
type HeldPlace = { key: VirtualItem["key"]; offset: number }[];

/**
 * A card leaving or arriving above the viewport moves every card below it. In
 * a list laid out in flow the browser holds the reader's place through that
 * (scroll anchoring); cards placed by transform give it nothing to hold on to,
 * so the column does it (T-840).
 *
 * The anchor is the one T-407's snapshot takes — the first card whose top is
 * in view, not the card straddling the edge — with the cards after it as
 * stand-ins should it leave too. At the top of the column nothing is held, as
 * the browser holds nothing there: a card arriving is seen.
 */
function holdPlace(
  previous: Virtualizer<HTMLDivElement, Element>,
): HeldPlace | null {
  const top = previous.scrollOffset ?? 0;
  if (top <= 0) return null;
  const held = previous
    .getVirtualItems()
    .filter((card) => card.start >= top)
    .slice(0, 6)
    .map((card) => ({ key: card.key, offset: card.start - top }));
  return held.length === 0 ? null : held;
}

/**
 * Where to scroll so the first held card still there sits where the first
 * held card sat: what is above stays put, and a card that left from among
 * those in view closes up from below, as in flow.
 */
function placeAgain(
  held: HeldPlace,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  items: readonly IssueListItem[],
): number | undefined {
  const reading = held[0]?.offset ?? 0;
  for (const card of held) {
    const index = items.findIndex((issue) => issue.id === card.key);
    if (index < 0) continue;
    const start = startOf(virtualizer, index);
    return start === undefined ? undefined : start - reading;
  }
  return undefined;
}

/**
 * The cards a column draws (T-840): those near its viewport, and the two that
 * must stay mounted wherever the column is scrolled. The card being dragged is
 * the node dnd-kit measured the drag from, and the faded stand-in left where
 * it was picked up; a column scrolled mid-drag must not take it away. (dnd-kit
 * auto-scrolls only what holds the column under the pointer — the canvas —
 * never a column's own cards.) The card holding focus —
 * React's focus events follow the component tree through portals, so this
 * includes its open label and assignee menus — would otherwise drop focus to
 * the body as the reader scrolls it away.
 */
function useCardWindow({
  items,
  viewport,
  draggedId,
  failureShown,
}: {
  items: readonly IssueListItem[];
  viewport: RefObject<HTMLDivElement | null>;
  draggedId: number | undefined;
  failureShown: boolean;
}) {
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const pinned = useMemo(() => {
    const indexes = new Set<number>();
    for (const id of [draggedId, focusedId]) {
      if (id === undefined || id === null) continue;
      const index = items.findIndex((issue) => issue.id === id);
      if (index >= 0) indexes.add(index);
    }
    return [...indexes];
  }, [items, draggedId, focusedId]);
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
  // By issue id, so a size already measured follows its card when a card
  // above it moves away, rather than staying with the slot.
  const getItemKey = useCallback(
    (index: number) => items[index]?.id ?? index,
    [items],
  );
  const list = useRef<HTMLDivElement>(null);
  // Where the cards start inside the scrolled content: the column's padding,
  // and a failed refresh's notice when one sits above them.
  const [scrollMargin, setScrollMargin] = useState(0);
  const instance = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  // Read before `useVirtualizer` hands the instance this render's cards: the
  // only moment the old layout and the reader's position are both still there.
  const held = useRef<HeldPlace | null>(null);
  const previous = instance.current;
  if (previous !== null && previous.options.getItemKey !== getItemKey) {
    held.current = holdPlace(previous);
  }
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => viewport.current,
    estimateSize: estimateCard,
    getItemKey,
    gap: CARD_GAP,
    overscan: 5,
    scrollMargin,
    rangeExtractor,
  });
  // Kept as the very array the virtualizer handed out: it returns that same
  // array until a size, the range or an option changes, so a different one
  // later is a layout it holds and the column has not drawn.
  const rows = virtualizer.getVirtualItems();
  const drawn = useRef<VirtualItem[] | null>(null);
  useLayoutEffect(() => {
    drawn.current = rows;
  });
  /**
   * Every card drawn is measured, and drawn where its size puts it. A size the
   * virtualizer takes after a commit moves the cards below that card only when
   * the column renders again, which can be a frame later: a restore placing in
   * between would read the anchor where it was drawn, and that render then
   * moves it (T-860).
   */
  const settled = useCallback(() => {
    const now = virtualizer.getVirtualItems();
    if (now !== drawn.current) return false;
    const sized = new Set(virtualizer.takeSnapshot().map((card) => card.key));
    return now.every((card) => sized.has(card.key));
  }, [virtualizer]);
  useLayoutEffect(() => {
    instance.current = virtualizer;
  }, [virtualizer]);
  // `held` was filled during the render that brought these cards.
  useLayoutEffect(() => {
    const place = held.current;
    held.current = null;
    const scroller = viewport.current;
    if (place === null || scroller === null) return;
    const to = placeAgain(place, virtualizer, items);
    if (to !== undefined && Math.abs(to - scroller.scrollTop) >= 1) {
      scroller.scrollTop = to;
    }
  }, [items, virtualizer, viewport]);
  const hasCards = items.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies(hasCards): the list mounts with the first card, and only then is there anything to measure.
  // biome-ignore lint/correctness/useExhaustiveDependencies(failureShown): the notice above the cards is what moves them.
  useLayoutEffect(() => {
    const at = list.current;
    const scroller = viewport.current;
    if (at === null || scroller === null) return;
    setScrollMargin(
      Math.round(
        at.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop,
      ),
    );
  }, [hasCards, failureShown, viewport]);
  const onCardFocus = useCallback((id: number) => setFocusedId(id), []);
  const onCardBlur = useCallback(
    (id: number) =>
      setFocusedId((current) => (current === id ? null : current)),
    [],
  );
  return { virtualizer, rows, settled, list, onCardFocus, onCardBlur };
}

/** Where a column's virtualizer puts a card, and how it hears back. */
type CardPlace = {
  index: number;
  /** From the top of the column's list of cards. */
  top: number;
  measure: (node: HTMLDivElement | null) => void;
  onFocus: (issueId: number) => void;
  onBlur: (issueId: number) => void;
};

function BoardCard({
  slug,
  issue,
  statusId,
  edit,
  watchers,
  selected,
  onSelect,
  place,
}: {
  slug: string;
  issue: IssueListItem;
  statusId: number;
  edit: CardEdit;
  watchers?: Watcher[];
  selected: boolean;
  onSelect?: (issueNumber: number, extend: boolean) => void;
  place: CardPlace;
}) {
  const { active, attributes, listeners, setNodeRef, isDragging } =
    useDraggable({
      id: `issue-${issue.number}`,
      data: {
        issueNumber: issue.number,
        fromStatusId: statusId,
        issue,
        selected,
      } satisfies CardDragData,
    });
  const { measure, onFocus, onBlur } = place;
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      measure(node);
    },
    [setNodeRef, measure],
  );
  // Riding along with a selected card someone else picked up. dnd-kit already
  // re-renders every draggable as a drag starts, so reading it costs nothing.
  const carried =
    selected &&
    (active?.data.current as CardDragData | undefined)?.selected === true;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dnd-kit's `attributes` give it its role and tab stop; the focus handlers only keep it mounted
    <div
      ref={ref}
      {...attributes}
      {...listeners}
      data-index={place.index}
      style={{ transform: `translateY(${place.top}px)` }}
      onFocus={() => onFocus(issue.id)}
      onBlur={() => onBlur(issue.id)}
      className={cn(
        "group/card absolute inset-x-0 top-0 cursor-grab rounded-md border bg-background p-2.5 shadow-surface",
        selected && "border-primary bg-primary/10 ring-1 ring-primary/70",
        (isDragging || carried) && "opacity-30",
      )}
      // The card's own id, the same identity `key` uses above. The number is
      // a per-project address that a move between projects replaces, and a
      // snapshot outlives the board it was taken from (T-407).
      data-return-id={String(issue.id)}
      data-sweep-key={onSelect ? issue.number : undefined}
    >
      {onSelect && (
        <CardSelectBox
          slug={slug}
          number={issue.number}
          selected={selected}
          onSelect={onSelect}
        />
      )}
      <BoardCardContent
        slug={slug}
        issue={issue}
        edit={edit}
        watchers={watchers}
      />
    </div>
  );
}

/**
 * On the card's corner, where the drag count appears for the same selection
 * (T-732). 6px out plus the 3px focus ring stays inside the column's 8px
 * padding, which clips. Opaque while unchecked so the card's border does not
 * run through the box. Memoized apart from the shell around it, which dnd-kit
 * re-renders on every drag (T-691).
 */
const CardSelectBox = memo(function CardSelectBox({
  slug,
  number,
  selected,
  onSelect,
}: {
  slug: string;
  number: number;
  selected: boolean;
  onSelect: (issueNumber: number, extend: boolean) => void;
}) {
  const ref = formatRef(useRefPrefix(slug), number);
  return (
    <span
      data-card-select=""
      data-sweep-start=""
      className="absolute -top-1.5 -left-1.5 leading-none"
    >
      <Checkbox
        aria-label={`select ${ref}`}
        checked={selected}
        // onClick rather than onCheckedChange: only the click carries
        // shiftKey, and it fires for Space as well.
        onClick={(e) => onSelect(number, e.shiftKey)}
        onPointerDown={keepOffDrag}
        className="bg-background opacity-0 group-hover/card:opacity-100 group-data-[selecting]/select:opacity-100 data-[state=checked]:opacity-100 focus-visible:opacity-100 touch:hidden"
      />
    </span>
  );
});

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
  // The board this card was opened from, carried as history state on the
  // navigation itself (T-407). It has to ride the link rather than a handler:
  // the post-drag suppression above works by cancelling the click's default
  // action, and a handler that ran before that point would navigate on a drop.
  const returnState = useReturnLinkState();
  // Only `after` seats the ref on the meta row; under the other two a plain
  // card has nothing left to put there, and an empty flex row still spends
  // its top margin.
  const showMeta =
    editable !== undefined ||
    placement === "after" ||
    issue.open_questions > 0 ||
    issue.spec_review_status === "unreviewed" ||
    openBlockCount(issue.blocked_by) > 0 ||
    openBlockCount(issue.blocks) > 0 ||
    issue.labels.length > 0 ||
    issue.assignees.length > 0 ||
    watchers.length > 0;
  const hasAvatars = issue.assignees.length > 0 || watchers.length > 0;
  return (
    <div className="relative">
      {issue.unread && (
        /* Negative offsets keep the marker itself where the plain marker
           sat; the 24px hit target grows outward over the card padding
           instead of crowding the title. */
        <span className="absolute -top-2 -right-2 inline-flex">
          <MarkReadButton
            slug={slug}
            number={issue.number}
            unread={issue.unread}
            unreadComments={issue.unread_comments}
            muted={issue.muted}
          />
        </span>
      )}
      <Link
        to="/projects/$slug/issues/$number"
        params={{ slug, number: String(issue.number) }}
        state={returnState}
        className={cn(
          // `anywhere` rather than `break-word` because this component is also
          // mounted in the DragOverlay and could land in any shrink-to-fit
          // box, where `break-word` stops taking effect (T-303).
          "block wrap-anywhere text-sm font-medium hover:underline",
          untitledLine(issue),
          // The 99+ badge is ~27px wide; the ring only needs the old dot gap.
          issue.unread_comments > 0 ? "pr-8" : issue.unread && "pr-4",
        )}
      >
        {placement === "before" && (
          <>
            <IssueRef
              slug={slug}
              number={issue.number}
              className="font-normal"
            />{" "}
          </>
        )}
        <IssueTitle item={issue} />
      </Link>
      {/* Its own line sits outside the link: the ref reads as a caption under
          the title rather than as more of its click target. */}
      {placement === "own_line" && (
        <IssueRef slug={slug} number={issue.number} className="mt-0.5 block" />
      )}
      {/* Meta row hosts the question badge; the card's top-right corner
          belongs to the unread marker above (T-46, T-77). */}
      {showMeta && (
        /* Clipped, not wrapped: everything on this row is a nowrap chip that
           reads worse broken mid-token than cut at the card edge (T-303).
           `overflow-hidden` clips at the padding box, so `pb-1` moves the
           lower clip edge down by the distance UserAvatar's bot badge extends
           below the avatar (`-bottom-1` there). `-mb-1` takes those 4px back
           out of the parent's flow, so the card height is unchanged (T-361).
           The top edge does the same for the live dot and its ring, which
           reach 4px above a watching avatar (T-540): `pt-1` moves the clip
           up and `mt-0.5` is the `mt-1.5` that was there, less those 4px. */
        <div
          data-card-meta=""
          className="mt-0.5 flex flex-wrap items-center gap-1.5 overflow-hidden pt-1 pb-1 -mb-1"
        >
          {placement === "after" && (
            <IssueRef slug={slug} number={issue.number} />
          )}
          {issue.open_questions > 0 && (
            <QuestionBadge
              slug={slug}
              issueNumber={issue.number}
              count={issue.open_questions}
            />
          )}
          {issue.spec_review_status === "unreviewed" && (
            <SpecReviewBadge
              slug={slug}
              issueNumber={issue.number}
              version={issue.spec_version}
            />
          )}
          <BlockedBadge slug={slug} blockedBy={issue.blocked_by} />
          <BlocksBadge slug={slug} blocks={issue.blocks} />
          <LabelChips labels={issue.labels} />
          {editable && <CardLabelEdit issue={issue} edit={editable} />}
          {/* `pr-1.5` equals the distance the bot badge extends past its
              avatar (`-right-1.5` on UserAvatar), so `ml-auto` stops the last
              avatar 6px earlier and the badge stays inside the clip. Applied
              only when the group holds an avatar, watchers included, because
              on an empty span those 6px still count as width and can push a
              label chip onto the next line (T-361). */}
          <span
            className={cn(
              "ml-auto flex items-center gap-1",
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
  "opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100";

/**
 * Keeps a press on an edit icon from arming the card's drag: the sensor
 * listens for pointerdown on the card, and the menus open from the same
 * event. Radix composes this ahead of its own handler, which still runs.
 */
const keepOffDrag = (event: PointerEvent) => event.stopPropagation();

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
          onPointerDown={keepOffDrag}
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
          className={cn("self-center", CARD_EDIT_VISIBILITY)}
          onPointerDown={keepOffDrag}
        />
      }
    />
  );
}
