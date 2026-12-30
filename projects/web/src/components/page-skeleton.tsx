import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  ModuleGrid,
} from "@orz/ui/components/card";
import { List, ListItem } from "@orz/ui/components/list";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useMatches } from "@tanstack/react-router";
import { clsx } from "clsx";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
} from "react";
import { type IssueSearch, isGroupedList } from "@/api/issues.ts";
import { IssueRows } from "@/components/issue/issue-row.tsx";
import {
  COMMENT_BODY,
  COMMENT_CARD_HEADER,
  COMMENT_SURFACE,
} from "@/components/shared/comment-header-meta.tsx";
import { GroupHeader } from "@/components/shared/group-header.tsx";
import { LG_UP, SM_UP } from "@/lib/breakpoints.ts";
import { useLayoutContext, useWidthQuery } from "@/lib/content-width.tsx";
import {
  type SpecToolbarLayout,
  useSpecToolbarLayout,
} from "@/lib/spec-toolbar-layout.ts";

/** Which shape the shell draws in `<main>` while a route's data is in flight. */
export type PageSkeletonKind =
  | "list"
  | "flat-list"
  | "detail"
  | "spec"
  | "board"
  | "insights"
  | "sections"
  | "home"
  | "muted"
  | "user"
  | "trash"
  | "new-issue"
  | "attachment-frame"
  | "search"
  | "grant-access"
  | "cli-auth";

/**
 * What the URL already says about the page that is coming, for the shapes
 * that depend on it.
 */
export type PageSkeletonParams = {
  /** `search`: a query is asked, so results are on their way under it. */
  query?: boolean;
  /**
   * `cli-auth`: the step of the one-time-code flow that is coming; without
   * one, the card of a login on the same machine.
   */
  cliAuth?: "enter" | "approve";
};

/**
 * What a route gets when it declares nothing: a title bar over bordered
 * blocks, which is what the settings pages and the project overview look
 * like.
 */
const DEFAULT_KIND: PageSkeletonKind = "sections";

/**
 * The list route's shape, which its search decides: the trash has a bar of
 * its own, and a flat list no group header above its first row. Every
 * placeholder of that route asks here, in `<main>` and in the shell's pane
 * alike, so none of them draws another's (T-1087).
 */
export function listSkeletonKind(
  search: IssueSearch,
): "list" | "flat-list" | "trash" {
  if (search.deleted) return "trash";
  return isGroupedList(search) ? "list" : "flat-list";
}

/**
 * How high a button or a select of each size stands. Under a finger orz draws
 * every one of them as high as a field, whatever its size (T-1084), and all
 * that holds one is that much higher: a placeholder with the mouse's height
 * there lets what is under it jump as the real one arrives.
 */
const CONTROL = "h-control touch:h-field-touch";
const CONTROL_SM = "h-control-sm touch:h-field-touch";
const CONTROL_XS = "h-control-xs touch:h-field-touch";

const Waiting = createContext(false);

/**
 * The root of every skeleton here, so that a load answered within half a
 * second shows none of it (T-877). The shapes nest — a comment's inside the
 * timeline's, the timeline's inside the issue page's — and only the outermost
 * waits: a second fade inside the first would multiply into it. The child is
 * the box, and its `data-slot` gives way to the box's: a plain element, unless
 * the component has to be the outermost element itself.
 */
function Waits({ children }: { children: ReactElement }) {
  if (useContext(Waiting)) return children;
  return (
    <Waiting.Provider value={true}>
      <DelayedSkeleton asChild>{children}</DelayedSkeleton>
    </Waiting.Provider>
  );
}

/**
 * Whatever stands here for one of our parts wears that part's class, with
 * `data-loading` (`css/page-skeleton.css`). The bars in it are orz's
 * `Skeleton`, as wide and as high as their tags say.
 */
export function PageSkeleton({
  kind,
  params = {},
}: {
  kind: PageSkeletonKind;
  params?: PageSkeletonParams;
}) {
  switch (kind) {
    case "list":
      return <ListSkeleton />;
    case "flat-list":
      return <ListSkeleton flat />;
    case "detail":
      return <DetailSkeleton />;
    case "spec":
      return <SpecSkeleton />;
    case "board":
      return <BoardSkeleton />;
    case "insights":
      return <InsightsSkeleton />;
    case "sections":
      return <SectionsSkeleton />;
    case "home":
      return <HomeSkeleton />;
    case "muted":
      return <MutedSkeleton />;
    case "user":
      return <UserProfileSkeleton />;
    case "trash":
      return <TrashSkeleton />;
    case "new-issue":
      return <NewIssueSkeleton />;
    case "attachment-frame":
      return <AttachmentFrameSkeleton />;
    case "search":
      return <SearchSkeleton query={params.query ?? false} />;
    case "grant-access":
      return <GrantAccessSkeleton />;
    case "cli-auth":
      return <CliAuthSkeleton step={params.cliAuth} />;
  }
}

/**
 * The shell page's bar with the path still to come (T-652): the path, the
 * warning and the buttons, on one line or, on a phone, on three as the real
 * ones are. Nothing below it, where the frame will be.
 */
function AttachmentFrameSkeleton() {
  return (
    <Waits>
      <div
        className="todou-attachment-frame-bar flex flex-wrap items-center"
        data-loading=""
        data-testid="page-skeleton"
        data-kind="attachment-frame"
      >
        <div
          className="todou-attachment-frame-path flex min-w-0 flex-1 items-center max-sm:basis-full"
          data-loading=""
        >
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-40 min-w-0 shrink" />
        </div>
        <div className="flex h-5 items-center">
          <Skeleton className="h-4 w-60" />
        </div>
        <div className="todou-attachment-frame-actions flex items-center">
          <Skeleton className={clsx(CONTROL_XS, "w-20")} />
          <Skeleton className={clsx(CONTROL_XS, "w-22")} />
        </div>
      </div>
    </Waits>
  );
}

/**
 * The shell's Suspense fallback, and the first-paint placeholder while the
 * account is still on the wire. Both call this rather than each picking a
 * shape, so the two can never draw different things for the same route.
 *
 * The deepest declaration wins: `/projects/$slug` says `sections` for its own
 * overview, and its children override that with the shape they actually wear.
 * The list route's own shape is `listSkeletonKind`'s to say. The
 * search page has results under its box only once `?q` asks for some, and
 * the CLI's sign-in page has a code to be typed unless `?port` says which
 * process is waiting on this machine.
 *
 * One `select` per value, each returning a primitive: the store compares a
 * selection by identity, so an object built here would re-render this on
 * every router update.
 */
export function PagePending() {
  const kind = useMatches({
    select: (matches) => {
      const declared = matches.reduce<PageSkeletonKind | undefined>(
        (deepest, match) => match.staticData.pageSkeleton ?? deepest,
        undefined,
      );
      return declared === "list"
        ? listSkeletonKind(searchOf(matches))
        : declared;
    },
  });
  const query = useMatches({
    select: (matches) => present(searchOf(matches).q),
  });
  const cliAuth = useMatches({
    select: (matches) =>
      present(searchOf(matches).port) ? undefined : ("enter" as const),
  });
  // A collection the shell's pane holds leaves `<main>` empty, and the pane
  // draws the collection's own wait (T-936).
  const layout = useLayoutContext();
  if (layout.collection !== null && layout.card === null) {
    return (
      <Waits>
        <div data-testid="page-skeleton" data-kind={kind ?? DEFAULT_KIND} />
      </Waits>
    );
  }
  return (
    <PageSkeleton kind={kind ?? DEFAULT_KIND} params={{ query, cliAuth }} />
  );
}

function searchOf(matches: { search: unknown }[]): Record<string, unknown> {
  return (matches.at(-1)?.search ?? {}) as Record<string, unknown>;
}

/**
 * Whether a search parameter holds anything. The router's decoder turns
 * `?q=12` into a number, so this does not ask for a string; blank is nothing,
 * as the search page trims its query before asking.
 */
function present(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

type SkeletonLine = { id: string; width: string };

const LIST_GROUPS: { id: string; rows: SkeletonLine[] }[] = [
  {
    id: "g1",
    rows: [
      { id: "g1r1", width: "w-3/5" },
      { id: "g1r2", width: "w-4/5" },
      { id: "g1r3", width: "w-2/5" },
    ],
  },
  {
    id: "g2",
    rows: [
      { id: "g2r1", width: "w-2/3" },
      { id: "g2r2", width: "w-1/2" },
    ],
  },
];

const FLAT_LIST = [
  { id: "flat", rows: LIST_GROUPS.flatMap((group) => group.rows) },
];

type BarSlot = SkeletonLine & {
  /** Left out where the bar is narrow, as the real one puts it in its ⋯. */
  wide?: boolean;
  /** A line of text, no control. */
  text?: boolean;
};

type BarShape = {
  /** Opens with what selects them all. */
  selects?: boolean;
  start: BarSlot[];
  end: BarSlot[];
};

/** The list's: the category at the start, everything else at the far end. */
const LIST_TOOLBAR: BarShape = {
  selects: true,
  start: [{ id: "category", width: "w-58" }],
  end: [
    { id: "keyword", width: "w-22" },
    { id: "status", width: "w-23" },
    { id: "labels", width: "w-23", wide: true },
    { id: "assignee", width: "w-27", wide: true },
    { id: "sort", width: "w-6.5", wide: true },
    { id: "grouped", width: "w-21", wide: true },
    { id: "read", width: "w-6.5", wide: true },
    { id: "more", width: "w-7.5" },
  ],
};

/** The board's: the filters it has of the list's (T-1190), and the ⋯. */
const BOARD_TOOLBAR: BarShape = {
  selects: true,
  start: [],
  end: [
    { id: "keyword", width: "w-22" },
    { id: "labels", width: "w-23", wide: true },
    { id: "assignee", width: "w-27", wide: true },
    { id: "read", width: "w-6.5", wide: true },
    { id: "more", width: "w-7.5" },
  ],
};

/** The inbox's: its name and its tabs, and Mark all read. */
const INBOX_TOOLBAR: BarShape = {
  start: [
    { id: "title", width: "w-16 me-2", text: true },
    { id: "tabs", width: "w-80" },
  ],
  end: [{ id: "read", width: "w-29" }],
};

/** The trash's: the way back and its name, then its one filter (T-1137). */
const TRASH_TOOLBAR: BarShape = {
  start: [
    { id: "back", width: "w-6" },
    { id: "title", width: "w-10", text: true },
  ],
  end: [{ id: "keyword", width: "w-22" }],
};

function ListSkeleton({ flat = false }: { flat?: boolean }) {
  return (
    <Waits>
      <div
        className="todou-issue-list"
        data-testid="page-skeleton"
        data-kind={flat ? "flat-list" : "list"}
      >
        <ToolbarSkeleton />
        <IssueListBodySkeleton flat={flat} />
      </div>
    </Waits>
  );
}

/**
 * The one bar of the list, its trash, the inbox or the board (T-797, T-1141,
 * T-1137): never wrapped, as tall as the `SelectionBar`, which the plain bar
 * matches, its controls as high as orz's of the default size. The list's bleed
 * is its real bar's own (T-88); without it the controls would step sideways
 * the moment the real bar arrives.
 */
function ToolbarSkeleton({ shape = LIST_TOOLBAR }: { shape?: BarShape }) {
  const { selects, start, end } = shape;
  // The board's does not bleed into the shell's padding.
  const board = shape === BOARD_TOOLBAR;
  const bar = ({ id, width, wide, text }: BarSlot) => (
    <Skeleton
      key={id}
      className={clsx(
        text ? "h-5" : CONTROL,
        "min-w-0 shrink",
        width,
        wide && "@max-2xl:hidden",
      )}
    />
  );
  return (
    <div
      className={clsx("@container", !board && "todou-issue-list-bar")}
      data-loading=""
      data-testid="toolbar-skeleton"
    >
      <div
        className={clsx(
          board ? "todou-board-toolbar" : "todou-issue-list-toolbar",
          "flex items-center overflow-hidden",
        )}
        data-loading=""
      >
        {selects && (
          <Skeleton
            className={clsx(
              "todou-page-skeleton-box shrink-0 touch:hidden",
              board && "ml-2",
            )}
          />
        )}
        {start.map(bar)}
        <span className="ml-auto" />
        {end.map(bar)}
      </div>
    </div>
  );
}

/**
 * The list shape without its toolbar — what the list page shows while a
 * filter change re-reads the groups and the toolbar itself stays put. Shared
 * with `list` rather than copied so the two cannot drift apart. A group
 * header and a row are as tall as the real ones, so the first rows land where
 * these stood.
 */
export function IssueListBodySkeleton({
  flat = false,
}: {
  /** One card of rows with no header, for a list that is not grouped. */
  flat?: boolean;
}) {
  return (
    <Waits>
      <div className="todou-issue-list" data-testid="issue-list-body-skeleton">
        {(flat ? FLAT_LIST : LIST_GROUPS).map((group) => (
          <IssueRows key={group.id} data-loading="">
            {flat ? null : (
              <GroupHeader className="todou-status-heading" data-loading="">
                <Skeleton className="todou-page-skeleton-box todou-status-heading-box touch:hidden" />
                <Skeleton className="todou-status-glyph" />
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-4 w-6" />
              </GroupHeader>
            )}
            <ul>
              {group.rows.map((row) => (
                <IssueListRowSkeleton key={row.id} width={row.width} select />
              ))}
            </ul>
          </IssueRows>
        ))}
      </div>
    </Waits>
  );
}

/**
 * An issue row as bars, in the row's own two bands (T-935), so that a list
 * lays the two out alike.
 * The byline is as tall as the status menu that opens it, or with `dense`,
 * for the lists that only report, as the bare status.
 */
export function IssueRowBars({
  width,
  dense = false,
}: {
  width: string;
  dense?: boolean;
}) {
  return (
    <>
      <div className="todou-issue-row-band">
        <Skeleton
          className={clsx("todou-issue-row-title", width)}
          data-loading=""
        />
      </div>
      <div className="todou-issue-row-byline">
        <span
          className={clsx(
            "todou-issue-row-ref flex items-center",
            dense && "todou-issue-row-ref--dense",
          )}
          data-loading=""
        >
          <Skeleton className="h-4 w-12" />
        </span>
        <span className="todou-issue-row-status items-center">
          <Skeleton className="todou-status-glyph" />
          <Skeleton className="h-3 w-12" />
        </span>
      </div>
    </>
  );
}

/**
 * One row of the list, as tall as the real one: what the body skeleton draws
 * under each group header, and what a single group shows while its own page
 * of rows is on the way.
 */
export function IssueListRowSkeleton({
  width = "w-3/5",
  dense,
  select = false,
  className,
}: {
  width?: string;
  dense?: boolean;
  /**
   * The list can select: a place for the row's box. Drawn before the
   * reader's role is known, for the many who may.
   */
  select?: boolean;
  className?: string;
}) {
  return (
    <Waits>
      <ListItem asChild>
        <li
          aria-hidden
          data-loading=""
          data-testid="issue-list-row-skeleton"
          className={clsx("todou-issue-row relative", className)}
        >
          {select && (
            <span
              className="todou-issue-row-select-area touch:hidden"
              data-loading=""
            >
              <Skeleton className="todou-page-skeleton-box" />
            </span>
          )}
          <IssueRowBars width={width} dense={dense} />
        </li>
      </ListItem>
    </Waits>
  );
}

const TIMELINE_ENTRIES = ["e1", "e2"];

/**
 * Two comments, each spaced as the timeline spaces its entries: what the
 * issue page shows under the description, and what the timeline shows for
 * itself while its first or its oldest page is on the way.
 */
export function TimelineSkeleton() {
  return (
    <Waits>
      <div data-testid="timeline-skeleton">
        {TIMELINE_ENTRIES.map((entry) => (
          <div key={entry} className="todou-timeline-unit" data-loading="">
            <CommentSkeleton />
          </div>
        ))}
      </div>
    </Waits>
  );
}

const COMMENT_LINES = ["w-11/12", "w-4/5", "w-3/5"];

/**
 * A comment as the timeline draws it, or with `description` the card's own
 * text, which is drawn the same way: in orz's `Card`. The header is the real
 * header's `CardHeader` and class list, so the three can only change together;
 * inside it the line is as high as the real one.
 */
export function CommentSkeleton({
  lines = 2,
  description = false,
}: {
  lines?: number;
  description?: boolean;
}) {
  return (
    <Waits>
      <div
        className={description ? undefined : COMMENT_SURFACE}
        data-loading=""
      >
        <Card
          aria-hidden
          className={clsx(description && "todou-issue-description")}
          data-loading=""
          data-testid="comment-skeleton"
        >
          <CardHeader
            className={COMMENT_CARD_HEADER}
            data-loading=""
            data-testid="comment-skeleton-header"
          >
            <div className="relative flex h-5 min-w-0 grow items-center gap-2 self-center max-sm:h-8">
              <Skeleton className="todou-page-skeleton-author absolute" />
              <Skeleton className="h-5 w-28 min-w-0 shrink" />
              <Skeleton className="ms-auto h-4 w-20 shrink-0" />
            </div>
          </CardHeader>
          {/* A markdown paragraph's line: 14px type on a 22.4px line (measured
          2026-11-30). */}
          <CardContent className={COMMENT_BODY} data-loading="">
            {COMMENT_LINES.slice(0, lines).map((width) => (
              <div
                key={width}
                className="flex h-[22.4px] items-center"
                data-testid="comment-skeleton-line"
              >
                <Skeleton className={clsx("h-3.5", width)} />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </Waits>
  );
}

/**
 * One event of the timeline — a status change, a merged run of them, a
 * folded run of hidden comments, a `/me` line — as tall as the real row: its
 * 20px line in `py-1.5`, 32px (measured 2026-11-30).
 */
export function EventRowSkeleton() {
  return (
    <Waits>
      <div
        aria-hidden
        data-loading=""
        data-testid="event-row-skeleton"
        data-run="in"
        className="todou-event-head-row flex items-center"
      >
        <span className="todou-event-head-row-icon flex shrink-0">
          <Skeleton className="size-3.5" />
        </span>
        <Skeleton className="h-4 w-1/2 min-w-0" />
        <Skeleton className="ms-auto h-3.5 w-20 shrink-0" />
      </div>
    </Waits>
  );
}

const SIDEBAR_FIELDS: SkeletonLine[] = [
  { id: "f1", width: "w-24" },
  { id: "f2", width: "w-32" },
  { id: "f3", width: "w-20" },
  { id: "f4", width: "w-28" },
];

const SIDEBAR_BLOCKS = SIDEBAR_FIELDS.slice(2);

function DetailSkeleton() {
  // The card page's own question, so the two put the details in the same
  // place beside the pane as well as beside nothing (T-904, T-936).
  const wide = useWidthQuery(LG_UP);
  // As the page puts its arrow back: ahead of the title, but for a phone and
  // for a card beside its collection.
  const beside = useLayoutContext().card === "beside";
  const carriesBack = useMediaQuery(SM_UP) && !beside;
  return (
    <Waits>
      <div
        className={clsx(
          "grid gap-8",
          wide && "grid-cols-[minmax(0,1fr)_236px]",
        )}
        data-testid="page-skeleton"
        data-kind="detail"
      >
        <div className="min-w-0 space-y-4">
          {/* The title's row, a line or as high as the buttons at its end, and
            on a phone the row under it, with the status, the assignees and
            the Details button, as the real title block stacks them. */}
          <div className="todou-issue-header relative flex" data-loading="">
            {carriesBack && (
              <Skeleton
                className={clsx(
                  CONTROL,
                  "w-7 shrink-0 md:absolute md:-left-10",
                )}
              />
            )}
            <div className="todou-issue-header-body min-w-0 flex-1">
              <div className="flex h-7 items-center touch:h-field-touch">
                <Skeleton className="h-6 w-3/4" />
              </div>
              {!wide && (
                <div className="todou-issue-header-controls flex items-center">
                  <div className="flex h-6.25 items-center touch:h-field-touch">
                    <Skeleton className="h-5.5 w-14" />
                  </div>
                  <Skeleton className="todou-page-skeleton-avatar" />
                  <Skeleton className="ms-auto size-6" />
                </div>
              )}
            </div>
          </div>
          <CommentSkeleton lines={3} description />
          <TimelineSkeleton />
        </div>
        {/* Below `lg` the details are a sheet, not a column. The status is a
            block of its own, what follows it a value to a line, and then
            each block under its heading. */}
        {wide && (
          <div className="todou-issue-sidebar" data-loading="">
            <div className="todou-issue-sidebar-fields">
              <Skeleton className={clsx(CONTROL, "w-16")} />
              <div className="flex h-7 items-center">
                <Skeleton className="h-4 w-32" />
              </div>
              <div className="flex h-7 items-center">
                <Skeleton className="h-4 w-20" />
              </div>
            </div>
            {SIDEBAR_BLOCKS.map((field) => (
              <div key={field.id} className="todou-sidebar-section">
                <div className="flex h-6 items-center">
                  <Skeleton className="h-3 w-16" />
                </div>
                <Skeleton className={clsx("h-4", field.width)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </Waits>
  );
}

type SpecToolbarSlot = { id: string; className: string };

type SpecToolbarRow = {
  id: string;
  className: string;
  /** The height of its controls. */
  control: string;
  left: SpecToolbarSlot[];
  right: SpecToolbarSlot[];
};

// Gone below `sm`, where the header's nav carries the way back instead. From
// there it is the arrow and the card's ref as one control, which past 1440px
// hangs its arrow in the gutter and leaves only the ref in the row — hence the
// narrower box there (T-461). Drawn in its merged shape because
// `ref_placement_detail` defaults to `before`.
const SPEC_TOOLBAR_BACK: SpecToolbarSlot = {
  id: "back",
  className: "hidden w-[68px] sm:block min-[1440px]:w-[44px]",
};

const SPEC_TOOLBAR_CHANGE_NAV: SpecToolbarSlot[] = [
  { id: "prev", className: "w-7" },
  { id: "count", className: "w-[21px]" },
  { id: "next", className: "w-7" },
];

/**
 * The spec toolbar's rows from md up, each split at its one elastic gap, every
 * placeholder as wide as the control it stands in for. Neither wraps, as
 * neither real one does: a second line would move the whole page down.
 */
const SPEC_TOOLBAR_ROWS: SpecToolbarRow[] = [
  {
    id: "a",
    // No wrapping, as on the real row: that is what makes a long title
    // truncate instead of pushing the actions onto a second line (T-206), so
    // it is also what decides this row's height.
    className: "todou-spec-toolbar-row flex items-center",
    control: CONTROL_SM,
    left: [
      SPEC_TOOLBAR_BACK,
      // Elastic, like the real title.
      { id: "title", className: "min-w-0 flex-1" },
      { id: "review-status", className: "w-[103px]" },
    ],
    right: [
      { id: "comment-file", className: "w-[102px]" },
      { id: "finish-review", className: "w-[100px]" },
    ],
  },
  {
    id: "b",
    // The commands' own toolbar.
    className: "flex items-center gap-2 py-1",
    control: CONTROL_SM,
    left: [
      { id: "view-toggle", className: "w-[125px]" },
      // shrink, like the real version and baseline triggers.
      { id: "version", className: "w-[119px] min-w-0 shrink" },
      { id: "compare", className: "w-7" },
      // Drawn unconditionally because arriving without search parameters
      // defaults the baseline to `version - 1`: the picker is present in
      // every state except at v1.
      { id: "baseline", className: "w-[78px] min-w-0 shrink" },
    ],
    right: [
      { id: "display-toggle", className: "w-[61px]" },
      ...SPEC_TOOLBAR_CHANGE_NAV,
    ],
  },
];

/**
 * The same on a phone: two rows, what does not fit the second in its `⋯`
 * (T-1101).
 */
const SPEC_TOOLBAR_PHONE_ROWS: SpecToolbarRow[] = [
  {
    id: "a",
    className: "todou-spec-toolbar-row flex items-center",
    control: CONTROL_SM,
    left: [{ id: "title", className: "min-w-0 flex-1" }],
    right: [{ id: "finish-review", className: "w-[94px]" }],
  },
  {
    id: "b",
    className: "flex items-center gap-2 py-1",
    control: CONTROL_SM,
    left: [
      { id: "files", className: "w-[63px]" },
      { id: "version", className: "w-[106px] min-w-0 shrink" },
      { id: "more-controls", className: "w-7" },
    ],
    right: SPEC_TOOLBAR_CHANGE_NAV,
  },
];

/**
 * The same toolbar between a phone and md: one row, what does not fit it in
 * its `⋯` (T-801).
 */
const SPEC_TOOLBAR_ONE_ROW: SpecToolbarRow = {
  id: "one",
  className: "flex items-center gap-2",
  control: CONTROL,
  left: [SPEC_TOOLBAR_BACK, { id: "title", className: "min-w-0 flex-1" }],
  right: [
    ...SPEC_TOOLBAR_CHANGE_NAV,
    { id: "more-controls", className: "w-7" },
    { id: "finish-review", className: "w-[100px]" },
  ],
};

function specToolbarRows(layout: SpecToolbarLayout): SpecToolbarRow[] {
  if (layout === "wide") return SPEC_TOOLBAR_ROWS;
  return layout === "row" ? [SPEC_TOOLBAR_ONE_ROW] : SPEC_TOOLBAR_PHONE_ROWS;
}

function SpecToolbarRows({ rows }: { rows: SpecToolbarRow[] }) {
  return rows.map((row) => (
    <div
      key={row.id}
      className={row.className}
      data-loading=""
      data-testid="spec-skeleton-toolbar-row"
    >
      {row.left.map((slot) => (
        <Skeleton key={slot.id} className={clsx(row.control, slot.className)} />
      ))}
      <span className="ml-auto" />
      {row.right.map((slot) => (
        <Skeleton key={slot.id} className={clsx(row.control, slot.className)} />
      ))}
    </div>
  ));
}

/**
 * A fixed four, for the reason `BOARD_COLUMNS` is a fixed four: the real count
 * is in the data still loading. Four is also what a spec set usually holds —
 * proposal, design, api, plan.
 */
const SPEC_RAIL_FILES = 4;

const FILE_NAME_WIDTHS = ["w-16", "w-24", "w-20", "w-28", "w-14"];

/**
 * The spec's files as orz's `FileTree` draws them: each row the tree's row
 * height with no gap between rows, the name past the 8px inset and the
 * toggle's column, as a top-level file sits (measured 2026-11-30: 28px rows,
 * icon 28px in). On a touch screen the tree's rows and toggle are the touch
 * size, and so are these.
 */
export function FileTreeSkeleton({
  rows,
  rowTestId = "file-tree-skeleton-row",
}: {
  rows: number;
  rowTestId?: string;
}) {
  return (
    <Waits>
      <div aria-hidden data-testid="file-tree-skeleton">
        {Array.from({ length: Math.max(1, rows) }, (_, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity
            key={i}
            className="flex h-row items-center gap-2 pr-3 pl-7 touch:h-touch touch:pl-[calc(var(--spacing)*2+var(--orz-spacing-touch))]"
            data-testid={rowTestId}
          >
            <Skeleton className="size-4 shrink-0" />
            <Skeleton
              className={clsx(
                "h-3.5 min-w-0",
                FILE_NAME_WIDTHS[i % FILE_NAME_WIDTHS.length],
              )}
            />
          </div>
        ))}
      </div>
    </Waits>
  );
}

const SPEC_DOC_LINES: SkeletonLine[] = [
  { id: "d1", width: "w-full" },
  { id: "d2", width: "w-11/12" },
  { id: "d3", width: "w-4/5" },
  { id: "d4", width: "w-full" },
  { id: "d5", width: "w-3/4" },
  { id: "d6", width: "w-full" },
  { id: "d7", width: "w-5/6" },
  { id: "d8", width: "w-2/3" },
];

function SpecSkeleton() {
  // The spec page's own questions, for its rail (T-904) and for its toolbar.
  const rail = useWidthQuery(LG_UP);
  const toolbar = useSpecToolbarLayout();
  return (
    <Waits>
      <div className="space-y-4" data-testid="page-skeleton" data-kind="spec">
        {/* Not sticky, unlike the real bar: a fallback has nothing to scroll
          behind it, a sticky element occupies its in-flow space either way, and
          the real bar's `top` is a measured header height that this display-only
          component would otherwise have to go and measure. */}
        {/* The real bar is two rows 4px apart in `py-1.5`, 81px with its border
          and 89px under a finger; between a phone and md it is one, 37px and
          41px (measured 2026-12-25). The rail and the document start under
          it. */}
        <div
          className={clsx(
            "todou-spec-toolbar relative -mx-2",
            toolbar !== "row" && "todou-spec-toolbar--layout-wide",
          )}
          data-loading=""
          data-testid="spec-skeleton-toolbar"
        >
          <SpecToolbarRows rows={specToolbarRows(toolbar)} />
        </div>
        <div className={clsx("grid gap-6", rail && "grid-cols-[260px_1fr]")}>
          {rail && (
            <aside>
              <FileTreeSkeleton
                rows={SPEC_RAIL_FILES}
                rowTestId="spec-skeleton-rail-file"
              />
            </aside>
          )}
          <div className="min-w-0 space-y-4">
            <Card
              className="todou-spec-document block"
              data-loading=""
              data-testid="spec-skeleton-doc"
            >
              <Skeleton className="mb-6 h-7 w-1/2" />
              <div className="space-y-2">
                {SPEC_DOC_LINES.map((line) => (
                  <Skeleton key={line.id} className={clsx("h-4", line.width)} />
                ))}
              </div>
            </Card>
          </div>
        </div>
      </div>
    </Waits>
  );
}

const BOARD_COLUMNS: { id: string; cards: string[] }[] = [
  { id: "c1", cards: ["c1a", "c1b", "c1c"] },
  { id: "c2", cards: ["c2a", "c2b"] },
  { id: "c3", cards: ["c3a", "c3b", "c3c"] },
  { id: "c4", cards: ["c4a"] },
];

function BoardSkeleton() {
  return (
    <Waits>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-testid="page-skeleton"
        data-kind="board"
      >
        <div className="todou-board-bar shrink-0" data-loading="">
          <ToolbarSkeleton shape={BOARD_TOOLBAR} />
        </div>
        {/* The real board's floor, so a cramped window degrades the same way
          here: this row bursts the canvas rather than crushing the columns.
          The columns are grooves as far from each other and the edges as orz's
          `Board` puts them, and of the width a reader starts with. */}
        <div className="todou-page-skeleton-board flex flex-1 overflow-hidden">
          {BOARD_COLUMNS.map((column) => (
            <div
              key={column.id}
              className="todou-page-skeleton-column flex w-[85%] shrink-0 flex-col md:w-80"
              data-testid="board-skeleton-column"
            >
              {/* As high as orz's header. */}
              <div
                className="todou-status-heading todou-page-skeleton-column-head flex shrink-0 items-center touch:h-touch"
                data-loading=""
              >
                {/* In the middle of the box that takes its place. */}
                <span className="flex w-4 justify-center touch:w-auto">
                  <Skeleton className="todou-status-glyph" />
                </span>
                <Skeleton className="h-4 w-24" />
                <Skeleton className="ml-auto h-4 w-6" />
              </div>
              <div
                className="todou-board-cards todou-board-loading flex min-h-0 flex-1 flex-col overflow-hidden"
                data-loading=""
              >
                {column.cards.map((card) => (
                  <Skeleton key={card} className="h-20 w-full" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Waits>
  );
}

const ACTIVITY_LEGEND = ["l0", "l1", "l2", "l3", "l4"];

/**
 * The activity calendar's card while its code or its first answer is on the
 * way: the header with its title and Clear selection, the grid's block and
 * the legend's row, each as tall as the real one at 1280px, so the cards
 * below do not move when it lands. The grid's square cells make its height
 * follow its width, so `column` is the user page's narrower one; under a
 * finger the least a cell may be decides at any width (measured 2026-12-25:
 * 192px).
 */
export function ActivityCalendarSkeleton({
  column = false,
  className,
}: {
  column?: boolean;
  className?: string;
}) {
  return (
    <Waits>
      <div>
        <Card
          aria-hidden
          data-testid="activity-calendar-skeleton"
          className={clsx("w-full", className)}
        >
          <CardHeader className="touch:min-h-touch">
            <Skeleton className="h-4 w-16" />
            <CardAction>
              <Skeleton className={clsx(CONTROL_SM, "w-28")} />
            </CardAction>
          </CardHeader>
          <CardContent
            className="todou-activity-calendar-body @container"
            data-loading=""
          >
            <Skeleton
              className={clsx("w-full touch:h-48", column ? "h-34" : "h-37.75")}
            />
            {/* In a narrow card there is a line under the legend for the name
                of the day that is pointed at. */}
            <div className="h-10 @lg:h-4.5">
              <div className="flex h-4.5 items-center gap-3">
                {ACTIVITY_LEGEND.map((id) => (
                  <Skeleton key={id} className="h-3 w-8" />
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </Waits>
  );
}

const ISSUE_ROWS: SkeletonLine[] = [
  { id: "r1", width: "w-3/5" },
  { id: "r2", width: "w-4/5" },
  { id: "r3", width: "w-2/5" },
  { id: "r4", width: "w-3/4" },
  { id: "r5", width: "w-1/2" },
];

/**
 * Rows of cards while their first page is on the way, each as tall as a
 * real row and of a different width, so the rows that land take the same
 * room and the list does not read as an empty table.
 */
export function IssueRowsSkeleton() {
  return (
    <Waits>
      <CardContent aria-hidden data-testid="issue-rows-skeleton">
        <IssueRows framed={false} data-loading="">
          <ul>
            {ISSUE_ROWS.map((row) => (
              <IssueListRowSkeleton key={row.id} width={row.width} dense />
            ))}
          </ul>
        </IssueRows>
      </CardContent>
    </Waits>
  );
}

/**
 * A person's projects while the list is on the way, each as tall as a real
 * row. `count` is how many are coming, once the person is known.
 */
export function UserProjectRowsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <Waits>
      <div aria-hidden data-testid="user-project-rows-skeleton">
        {Array.from({ length: count }, (_, row) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows are all alike, and stay in their places.
            key={row}
            className="todou-user-project flex items-center"
            data-loading=""
          >
            <Skeleton className="size-7 shrink-0" />
            <Skeleton className="h-4 w-24" />
          </div>
        ))}
      </div>
    </Waits>
  );
}

/**
 * The user page before the person is known, in the page's own two columns:
 * who they are and their projects on the left, their activity and cards on
 * the right, so nothing jumps when the page fills in. In one column the
 * second half comes under the projects, as far down as there are projects,
 * which nobody knows yet: it is not drawn until the page is, and only keeps
 * the footer off the screen.
 */
export function UserProfileSkeleton() {
  return (
    <Waits>
      <div
        className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)] lg:items-start"
        data-testid="page-skeleton"
        data-kind="user"
      >
        <div className="min-w-0 space-y-6">
          <div
            className="todou-user-profile-identity flex items-center lg:block"
            data-loading=""
          >
            <Skeleton
              className="todou-user-profile-avatar shrink-0"
              data-loading=""
            />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-6 w-48 max-w-full" />
              <Skeleton className="h-4 w-28 max-w-full" />
            </div>
          </div>
          <div className="flex h-5 items-center">
            <Skeleton className="h-4 w-40 max-w-full" />
          </div>
          <Card aria-hidden data-testid="user-projects-skeleton">
            <CardHeader>
              <Skeleton className="h-4 w-24" />
            </CardHeader>
            <UserProjectRowsSkeleton />
          </Card>
        </div>
        <ModuleGrid className="max-lg:invisible">
          <ActivityCalendarSkeleton column />
          <Card aria-hidden data-testid="user-issues-skeleton">
            <CardHeader className="touch:min-h-touch">
              <Skeleton className="h-4 w-20" />
              <CardAction>
                <Skeleton className={clsx(CONTROL_XS, "w-40 sm:w-80")} />
              </CardAction>
            </CardHeader>
            <IssueRowsSkeleton />
          </Card>
        </ModuleGrid>
      </div>
    </Waits>
  );
}

const INSIGHTS_CHARTS = ["burn", "status-flow"];

/**
 * The insights page: its bar, title and the two choices on one line as tall
 * as the real bar, over the same module grid the page draws, so the first
 * card lands where the skeleton's was.
 */
function InsightsSkeleton() {
  return (
    <Waits>
      <div
        className="min-w-0 space-y-4"
        data-testid="page-skeleton"
        data-kind="insights"
      >
        <div
          className="todou-insights-bar -mx-1 flex items-center overflow-hidden"
          data-loading=""
          data-testid="insights-skeleton-controls"
        >
          <Skeleton className="me-2 h-5 w-20 shrink-0" />
          <Skeleton className={clsx(CONTROL_SM, "w-56 min-w-0 shrink")} />
          <Skeleton className={clsx(CONTROL_SM, "w-60 min-w-0 shrink")} />
        </div>
        <ModuleGrid className="xl:grid-cols-2">
          <InsightsResultsSkeleton />
          {/* How far down it will stand depends on the statuses the second
              chart names, which nobody knows yet: only its room is kept. */}
          <div
            className="invisible col-span-full"
            data-testid="insights-skeleton-activity"
          >
            <ActivityCalendarSkeleton />
          </div>
        </ModuleGrid>
      </div>
    </Waits>
  );
}

/**
 * The two chart cards while their answer is on the way, as cells of the
 * page's module grid. Each is the cell itself, with no box around it: a card
 * that is not one draws an edge of its own, which made it 1px higher than the
 * chart. `legends` are the names that will stand over each chart, once they
 * are known: they decide how many lines the legend takes.
 */
export function InsightsResultsSkeleton({
  legends = [],
}: {
  legends?: readonly (readonly { label: string; line?: boolean }[])[];
}) {
  return INSIGHTS_CHARTS.map((chart, at) => {
    const legend = legends[at];
    return (
      <Waits key={chart}>
        <Card aria-hidden data-testid="insights-skeleton-chart">
          <CardHeader>
            <Skeleton className="h-4 w-24" />
          </CardHeader>
          <CardContent>
            <div
              className={clsx(
                "todou-chart-legend mb-4 flex flex-wrap",
                legend === undefined && "items-center",
              )}
              data-loading=""
            >
              {legend === undefined ? (
                <>
                  <Skeleton className="h-4 w-16" />
                  <Skeleton className="h-4 w-16" />
                </>
              ) : (
                legend.map(({ label, line }) => (
                  <Skeleton key={label}>
                    <span className="todou-chart-legend-item invisible flex items-center">
                      <span
                        className={clsx(
                          "todou-chart-swatch shrink-0",
                          line && "todou-chart-swatch--kind-line",
                        )}
                      />
                      {label}
                    </span>
                  </Skeleton>
                ))
              )}
            </div>
            <Skeleton className="aspect-[560/340] w-full" />
          </CardContent>
        </Card>
      </Waits>
    );
  });
}

const SECTIONS: SkeletonLine[] = [
  { id: "s1", width: "w-2/3" },
  { id: "s2", width: "w-1/2" },
  { id: "s3", width: "w-3/4" },
];

/**
 * The new-issue form: its title, the Title field, the Description box, and
 * the details beside them where the page's box is wide enough, as the form
 * itself decides — the shape the form arrives in.
 */
function NewIssueSkeleton() {
  const wide = useWidthQuery(LG_UP);
  return (
    <Waits>
      <div
        className={clsx(
          "grid gap-x-6 gap-y-4",
          wide && "grid-cols-[1fr_240px]",
        )}
        data-testid="page-skeleton"
        data-kind="new-issue"
      >
        <div className="min-w-0 space-y-4">
          <TitleRowSkeleton width="w-20" />
          <div className="space-y-2">
            <Skeleton className="h-3.25 w-12" />
            <Skeleton className={clsx(CONTROL, "w-full")} />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-3.25 w-20" />
            <Skeleton className="h-56 w-full" />
          </div>
        </div>
        {wide && (
          <div className="todou-new-issue-side" data-loading="">
            {SIDEBAR_FIELDS.map((field) => (
              <div key={field.id} className="space-y-2">
                <Skeleton className="h-3 w-16" />
                <Skeleton className={clsx("h-4", field.width)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </Waits>
  );
}

function SectionsSkeleton() {
  return (
    <Waits>
      <div data-testid="page-skeleton" data-kind="sections">
        <TitleRowSkeleton width="w-32" />
        <div className="space-y-8">
          {SECTIONS.map((section, at) => (
            <section key={section.id} className="space-y-3">
              {/* The page's title is over the first. */}
              {at > 0 && <Skeleton className="h-6 w-32" />}
              <div className="todou-page-skeleton-section">
                <Skeleton className="h-4 w-full" />
                <Skeleton className={clsx("h-4", section.width)} />
              </div>
            </section>
          ))}
        </div>
      </div>
    </Waits>
  );
}

/** A page's title, and what stands across from it: `PageHead`'s own row. */
function TitleRowSkeleton({
  width,
  children,
}: {
  width: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="todou-page-head flex items-center justify-between"
      data-loading=""
    >
      <Skeleton className={clsx("h-5", width)} />
      {children}
    </div>
  );
}

const INBOX_ROWS: SkeletonLine[] = [
  { id: "i1", width: "w-3/5" },
  { id: "i2", width: "w-2/3" },
  { id: "i3", width: "w-1/2" },
  { id: "i4", width: "w-3/4" },
];

/** Home on a narrow window, where it is the inbox (T-904). */
function HomeSkeleton() {
  return <InboxSkeleton page />;
}

/**
 * The inbox: its bar, as high as the list's, then one project's group of
 * one-line rows.
 *
 * The inbox's own wait wherever it stands, and home's while the page itself
 * is on its way (`page`).
 */
export function InboxSkeleton({ page = false }: { page?: boolean }) {
  return (
    <Waits>
      <div
        className="todou-issue-list todou-inbox"
        data-testid={page ? "page-skeleton" : "inbox-skeleton"}
        data-kind={page ? "home" : undefined}
      >
        <ToolbarSkeleton shape={INBOX_TOOLBAR} />
        <IssueRows data-loading="">
          <GroupHeader data-loading="">
            <Skeleton className="size-5" />
            <Skeleton className="h-5 w-28" />
            {/* Mark all read, which reaches into the header's padding. */}
            <Skeleton className="-my-1 ml-auto size-control-xs shrink-0 touch:size-field-touch" />
          </GroupHeader>
          <ul>
            {INBOX_ROWS.map((row) => (
              <IssueListRowSkeleton key={row.id} width={row.width} />
            ))}
          </ul>
        </IssueRows>
      </div>
    </Waits>
  );
}

const MUTED_SECTIONS: { id: string; rows: SkeletonLine[] }[] = [
  { id: "projects", rows: [{ id: "p1", width: "w-1/3" }] },
  {
    id: "issues",
    rows: [
      { id: "n1", width: "w-2/3" },
      { id: "n2", width: "w-1/2" },
    ],
  },
];

/** The muted page: its title, then its two cards of two-line rows. */
function MutedSkeleton() {
  return (
    <Waits>
      <div className="space-y-4" data-testid="page-skeleton" data-kind="muted">
        {/* The way back is in it, as wide as the title. */}
        <TitleRowSkeleton width="w-18" />
        {MUTED_SECTIONS.map((section) => (
          <List
            key={section.id}
            variant="collection"
            framed
            className="todou-muted-rows"
            data-loading=""
          >
            <GroupHeader data-loading="">
              <Skeleton className="h-4 w-16" />
            </GroupHeader>
            <ul>
              {section.rows.map((row) => (
                <ListItem key={row.id} asChild>
                  <li
                    className="todou-muted-row flex items-center"
                    data-loading=""
                  >
                    <div className="flex-1 space-y-1">
                      <Skeleton className={clsx("h-5", row.width)} />
                      <Skeleton className="h-4.5 w-1/4" />
                    </div>
                    <Skeleton className={clsx(CONTROL, "w-16")} />
                  </li>
                </ListItem>
              ))}
            </ul>
          </List>
        ))}
      </div>
    </Waits>
  );
}

const TRASH_ROWS: SkeletonLine[] = [
  { id: "t1", width: "w-1/2" },
  { id: "t2", width: "w-2/3" },
  { id: "t3", width: "w-2/5" },
];

/** The trash: its bar, then one flat list. */
function TrashSkeleton() {
  return (
    <Waits>
      <div
        className="todou-issue-list todou-issue-list--trash"
        data-testid="page-skeleton"
        data-kind="trash"
      >
        <ToolbarSkeleton shape={TRASH_TOOLBAR} />
        <TrashBodySkeleton />
      </div>
    </Waits>
  );
}

/** The same without its bar, which needs nothing read to be there. */
export function TrashBodySkeleton() {
  return (
    <Waits>
      <IssueRows data-loading="">
        <ul>
          {TRASH_ROWS.map((row) => (
            <IssueListRowSkeleton key={row.id} width={row.width} />
          ))}
        </ul>
      </IssueRows>
    </Waits>
  );
}

/** The domain filter's three chips, each as wide as its word (measured 2026-11-30). */
const SEARCH_DOMAINS: SkeletonLine[] = [
  { id: "issues", width: "w-[54px]" },
  { id: "comments", width: "w-20" },
  { id: "specs", width: "w-[50px]" },
];

/**
 * The search page: its title, the query box's row with the row's own bleed,
 * and — only when the URL asks something — the filter row and the results.
 * Without a query the page shows its syntax help, which needs nothing.
 */
function SearchSkeleton({ query }: { query: boolean }) {
  return (
    <Waits>
      <div className="space-y-4" data-testid="page-skeleton" data-kind="search">
        <TitleRowSkeleton width="w-20" />
        <div
          className="todou-search-bar -mx-(--todou-page-side)"
          data-loading=""
        >
          <Skeleton className={clsx(CONTROL, "w-full")} />
        </div>
        {query && (
          <>
            {/* The chips keep their size under a finger, in a touch row. */}
            <div className="flex h-5.5 items-center gap-2 touch:h-touch">
              {SEARCH_DOMAINS.map((domain) => (
                <Skeleton
                  key={domain.id}
                  className={clsx("h-5.5", domain.width)}
                />
              ))}
            </div>
            <SearchResultsSkeleton />
          </>
        )}
      </div>
    </Waits>
  );
}

const SEARCH_GROUPS: { id: string; title: string; hits: SkeletonLine[] }[] = [
  { id: "g1", title: "w-2/5", hits: [{ id: "g1h1", width: "w-3/5" }] },
  {
    id: "g2",
    title: "w-1/3",
    hits: [
      { id: "g2h1", width: "w-1/2" },
      { id: "g2h2", width: "w-2/3" },
    ],
  },
];

/**
 * Two cards' worth of hits, each in the real group's card: its head row
 * (ref, title, status), 40px on the muted fill, then 36px rows of where-label
 * and snippet. The avatar and the time sit in the row only where the results
 * are wide enough to hold them, as the real byline does; where they are not,
 * it is a line of its own under each row (measured 2026-12-25, 390px: 64px and
 * 60px).
 */
export function SearchResultsSkeleton() {
  return (
    <Waits>
      <ul
        aria-hidden
        className="todou-search-results @container/hits"
        data-testid="search-results-skeleton"
      >
        {SEARCH_GROUPS.map((group) => (
          <li key={group.id}>
            <Card className="todou-search-hits" data-loading="">
              <List variant="collection">
                <ul>
                  <ListItem asChild>
                    <li>
                      <div className="todou-search-group" data-loading="">
                        <div
                          className="todou-search-group-line flex items-center"
                          data-loading=""
                        >
                          <Skeleton className="h-4 w-8 shrink-0" />
                          <Skeleton
                            className={clsx("h-5 min-w-0", group.title)}
                          />
                          <Skeleton className="ms-auto h-4.5 w-12 shrink-0" />
                        </div>
                        <StackedBylineSkeleton className="mt-1" />
                      </div>
                    </li>
                  </ListItem>
                  {group.hits.map((hit) => (
                    <ListItem key={hit.id} asChild>
                      <li>
                        <div
                          className="todou-search-hit todou-search-hit--with-byline flex flex-wrap items-center"
                          data-loading=""
                        >
                          <Skeleton className="todou-page-skeleton-avatar hidden shrink-0 @3xl/hits:block" />
                          <Skeleton className="h-3.5 w-20 shrink-0" />
                          <div className="flex h-5 min-w-0 flex-1 items-center">
                            <Skeleton
                              className={clsx("h-4 min-w-0", hit.width)}
                            />
                          </div>
                          <Skeleton className="hidden h-3.5 w-24 shrink-0 @3xl/hits:block" />
                          <StackedBylineSkeleton className="w-full" />
                        </div>
                      </li>
                    </ListItem>
                  ))}
                </ul>
              </List>
            </Card>
          </li>
        ))}
      </ul>
    </Waits>
  );
}

/** Who wrote a hit and when, as a line under it where the results are narrow. */
function StackedBylineSkeleton({ className }: { className: string }) {
  return (
    <div className={clsx("flex h-5 items-center @3xl/hits:hidden", className)}>
      <Skeleton className="todou-page-skeleton-avatar shrink-0" />
      <Skeleton className="ms-1.5 h-3.5 w-24" />
      <Skeleton className="ms-auto h-3.5 w-20" />
    </div>
  );
}

/**
 * An account picker, as `AuthTargetFieldset` draws it: its legend over a
 * framed list of 40px rows — radio, avatar, name (measured 2026-11-30).
 */
function AuthTargetSkeleton({ rows }: { rows: string[] }) {
  return (
    <div
      className="todou-auth-target-picker flex min-w-0 flex-col"
      data-loading=""
    >
      <Skeleton className="h-4.5 w-24" />
      <List variant="listbox" framed>
        {rows.map((row) => (
          <ListItem key={row} asChild>
            <div
              className="todou-auth-target todou-auth-target--kind-account flex items-center"
              data-loading=""
            >
              <Skeleton className="todou-page-skeleton-radio shrink-0" />
              <Skeleton className="todou-page-skeleton-avatar shrink-0" />
              <Skeleton className="h-4 w-28 min-w-0" />
            </div>
          </ListItem>
        ))}
      </List>
    </div>
  );
}

/**
 * The access-request page: one card, with the question, the agent and the
 * project it is about, the role and the two answers (measured 2026-12-28).
 */
function GrantAccessSkeleton() {
  return (
    <Waits>
      <div
        className="todou-auth-page todou-auth-page--kind-grant mx-auto flex max-w-lg flex-col"
        data-loading=""
        data-testid="page-skeleton"
        data-kind="grant-access"
      >
        <Skeleton className="mb-1 h-8 w-54 self-center sm:mb-2 sm:h-9 sm:w-68" />
        <GrantCardSkeleton />
      </div>
    </Waits>
  );
}

const GRANT_SIDES = ["agent", "project"] as const;

/** The card alone, for one of several that is still being read. */
export function GrantCardSkeleton() {
  const [agent, project] = GRANT_SIDES.map((side) => (
    <div
      key={side}
      className={clsx(
        "todou-grant-access-side row-start-1 flex min-w-0 flex-col items-center",
        side === "agent" ? "col-start-1" : "col-start-2",
      )}
      data-loading=""
    >
      <Skeleton className="todou-grant-access-face" />
      <div
        className="todou-grant-access-names flex flex-col items-center self-stretch"
        data-loading=""
      >
        <Skeleton className="h-5 w-32 max-w-full sm:h-5.5" />
        <Skeleton className="h-4.5 w-24 max-w-full" />
        {side === "agent" ? <Skeleton className="h-4.5 w-16" /> : null}
      </div>
      <Skeleton className={clsx(CONTROL_SM, "mt-auto w-20")} />
    </div>
  ));
  return (
    <Waits>
      <Card data-loading="">
        <CardContent
          className="todou-auth-page-body flex flex-col"
          data-loading=""
        >
          <div
            className="todou-grant-access-pair grid grid-cols-2"
            data-loading=""
            data-way="role"
          >
            {agent}
            <div
              className="todou-grant-access-way col-span-full row-start-1 flex flex-col items-center justify-self-center"
              data-loading=""
            >
              <div
                className="todou-grant-access-road flex items-center justify-center self-stretch"
                data-loading=""
              >
                <Skeleton className="h-control-lg w-22 sm:w-28" />
              </div>
            </div>
            {project}
          </div>
          <div
            className="todou-auth-page-head flex flex-col items-center"
            data-loading=""
          >
            <Skeleton className="h-6 w-56 max-w-full" />
          </div>
          <Skeleton className="h-10 w-full" />
          <div
            className="todou-grant-access-decline flex justify-center"
            data-loading=""
          >
            <Skeleton className={clsx(CONTROL, "w-16")} />
          </div>
        </CardContent>
      </Card>
    </Waits>
  );
}

/**
 * The card of an invite (T-674), as it is for somebody who can join by it. The
 * page has no shell and draws this itself, so it is no kind of its own.
 */
export function InviteCardSkeleton() {
  const [you, project] = GRANT_SIDES.map((side) => (
    <div
      key={side}
      className={clsx(
        "todou-grant-access-side row-start-1 flex min-w-0 flex-col items-center",
        side === "agent" ? "col-start-1" : "col-start-2",
      )}
      data-loading=""
    >
      <Skeleton className="todou-grant-access-face" />
      <div
        className="todou-grant-access-names flex flex-col items-center self-stretch"
        data-loading=""
      >
        <Skeleton className="h-5 w-24 max-w-full sm:h-5.5" />
      </div>
    </div>
  ));
  return (
    <Waits>
      <Card
        className="w-full"
        data-loading=""
        data-testid="invite-card-skeleton"
      >
        <CardContent
          className="todou-auth-page-body flex flex-col"
          data-loading=""
        >
          <div
            className="todou-grant-access-pair grid grid-cols-2"
            data-loading=""
            data-way="role"
          >
            {you}
            {project}
          </div>
          <div
            className="todou-auth-page-head flex flex-col items-center"
            data-loading=""
          >
            <Skeleton className="h-6 w-56 max-w-full" />
          </div>
          <Skeleton className="h-10 w-full" />
        </CardContent>
      </Card>
    </Waits>
  );
}

const CLI_AUTH_WARNING = ["w-full", "w-11/12", "w-full", "w-1/2"];

/**
 * A short paragraph of 14px text on 20px lines, as the auth cards write
 * theirs; `phoneLines` are the lines it gains below `sm`, where the card is
 * narrow enough to wrap it once more (measured 2026-11-30, 390px).
 */
function TextLinesSkeleton({
  lines,
  phoneLines = [],
  centred = false,
  small = false,
}: {
  lines: string[];
  phoneLines?: string[];
  centred?: boolean;
  /** 12px type on 18px lines. */
  small?: boolean;
}) {
  const line = clsx(
    "flex w-full items-center",
    small ? "h-4.5" : "h-5",
    centred && "justify-center",
  );
  return (
    <div className="w-full">
      {lines.map((width, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: widths repeat; the order is the identity
        <div key={i} className={line}>
          <Skeleton className={clsx("h-4", width)} />
        </div>
      ))}
      {phoneLines.map((width, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          key={`phone-${i}`}
          className={clsx(line, "sm:hidden")}
        >
          <Skeleton className={clsx("h-4", width)} />
        </div>
      ))}
    </div>
  );
}

/**
 * The label, the field beside its button, and the two lines under them, 5px
 * apart as orz's `Field` has them (measured 2026-12-26: 95px at 1280px, a line
 * more at 390px).
 */
function CodeEntrySkeleton() {
  return (
    <div
      className="flex w-full flex-col gap-1.25"
      data-testid="cli-auth-skeleton-entry"
    >
      <div className="flex h-4.5 items-center">
        <Skeleton className="h-3.25 w-21" />
      </div>
      <div className="todou-auth-page-entry flex" data-loading="">
        <Skeleton className={clsx(CONTROL, "flex-1")} />
        <Skeleton className={clsx(CONTROL, "w-19")} />
      </div>
      <TextLinesSkeleton
        small
        lines={["w-full", "w-2/3"]}
        phoneLines={["w-1/2"]}
      />
    </div>
  );
}

/**
 * The CLI's sign-in card: the centred mark, title and request line, the
 * account picker and the two buttons. The code flow first asks for the code,
 * then adds it over the line, and under it where the request came from and
 * the warning (measured 2026-11-30: the code block 58px, the warning four
 * lines at 1280px).
 */
function CliAuthSkeleton({ step }: { step?: "enter" | "approve" }) {
  return (
    <Waits>
      <div
        className="todou-auth-page todou-auth-page--kind-cli mx-auto max-w-lg"
        data-loading=""
        data-testid="page-skeleton"
        data-kind="cli-auth"
      >
        <Card>
          <CardContent
            className="todou-auth-page-body flex flex-col"
            data-loading=""
          >
            <div
              className="todou-auth-page-head flex flex-col items-center"
              data-loading=""
            >
              <Skeleton className="h-10 w-11" />
              <Skeleton className="h-5.5 w-40" />
              {step === "approve" ? (
                <>
                  <div
                    className="todou-auth-page-code-group flex flex-col items-center"
                    data-loading=""
                    data-testid="cli-auth-skeleton-code"
                  >
                    <Skeleton className="h-4.5 w-24" />
                    <Skeleton className="h-9 w-48" />
                  </div>
                  <TextLinesSkeleton
                    lines={["w-2/3"]}
                    phoneLines={["w-1/3"]}
                    centred
                  />
                  {/* Where the request came from: one 16px line. */}
                  <Skeleton className="h-4 w-1/2" />
                  <TextLinesSkeleton
                    lines={CLI_AUTH_WARNING}
                    phoneLines={["w-full", "w-1/3"]}
                    centred
                  />
                </>
              ) : step === "enter" ? (
                <CodeEntrySkeleton />
              ) : (
                <TextLinesSkeleton
                  lines={["w-full", "w-2/3"]}
                  phoneLines={["w-1/3"]}
                  centred
                />
              )}
            </div>
            {step === "enter" ? null : (
              <>
                <AuthTargetSkeleton rows={["me", "a1"]} />
                <div
                  className="todou-auth-page-actions flex justify-center"
                  data-loading=""
                >
                  <Skeleton className={clsx(CONTROL, "w-20")} />
                  <Skeleton className={clsx(CONTROL, "w-14")} />
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </Waits>
  );
}
