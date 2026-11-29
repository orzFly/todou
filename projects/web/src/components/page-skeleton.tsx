import { cn } from "@orz/ui";
import { ModuleGrid } from "@orz/ui/components/card";
import { Skeleton } from "@orz/ui/components/skeleton";
import { useMatches } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { GroupHeader } from "@/components/shared/group-header.tsx";

/** Which shape the shell draws in `<main>` while a route's data is in flight. */
export type PageSkeletonKind =
  | "list"
  | "detail"
  | "spec"
  | "board"
  | "insights"
  | "sections"
  | "projects"
  | "inbox"
  | "muted"
  | "trash"
  | "new-issue"
  | "attachment-frame";

/**
 * What a route gets when it declares nothing: a title bar over bordered
 * blocks, which is what the settings pages and the project overview look
 * like.
 */
const DEFAULT_KIND: PageSkeletonKind = "sections";

export function PageSkeleton({ kind }: { kind: PageSkeletonKind }) {
  switch (kind) {
    case "list":
      return <ListSkeleton />;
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
    case "projects":
      return <ProjectsSkeleton />;
    case "inbox":
      return <InboxSkeleton />;
    case "muted":
      return <MutedSkeleton />;
    case "trash":
      return <TrashSkeleton />;
    case "new-issue":
      return <NewIssueSkeleton />;
    case "attachment-frame":
      return <AttachmentFrameSkeleton />;
  }
}

/**
 * The shell page's bar with the path still to come, at the bar's own height
 * (T-652); nothing below it, where the frame will be.
 */
function AttachmentFrameSkeleton() {
  return (
    <div
      className="flex min-h-9 items-center gap-2 border-b px-4"
      data-testid="page-skeleton"
      data-kind="attachment-frame"
    >
      <Skeleton className="h-4 w-16" />
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-4 w-40 min-w-0 shrink" />
    </div>
  );
}

/**
 * The shell's Suspense fallback, and the first-paint placeholder while the
 * account is still on the wire. Both call this rather than each picking a
 * shape, so the two can never draw different things for the same route.
 *
 * The deepest declaration wins: `/projects/$slug` says `sections` for its own
 * overview, and its children override that with the shape they actually wear.
 * The list route serves the trash too (T-145), which has no toolbar to stand
 * in for, so `?deleted` picks the trash's shape over the list's (T-797).
 */
export function PagePending() {
  const kind = useMatches({
    select: (matches) => {
      const declared = matches.reduce<PageSkeletonKind | undefined>(
        (deepest, match) => match.staticData.pageSkeleton ?? deepest,
        undefined,
      );
      const search = matches.at(-1)?.search as { deleted?: unknown };
      return declared === "list" && search?.deleted ? "trash" : declared;
    },
  });
  return <PageSkeleton kind={kind ?? DEFAULT_KIND} />;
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

const TOOLBAR_CONTROLS: SkeletonLine[] = [
  { id: "t1", width: "w-16" },
  { id: "t2", width: "w-20" },
  { id: "t3", width: "w-24" },
  { id: "t4", width: "w-16" },
];

function ListSkeleton() {
  return (
    <div className="space-y-4" data-testid="page-skeleton" data-kind="list">
      <ToolbarSkeleton />
      <IssueListBodySkeleton />
    </div>
  );
}

/**
 * The list's and the board's one bar (T-797): never wrapped, as tall as the
 * `SelectionBar` with its 32px box, which the plain bar matches. On a touch
 * screen, where there is no `SelectionBar`, the plain bar is the toolbar
 * pane's touch height instead: the pane's `touch:min-h-touch` outranks the
 * bar's own `min-h-11` (T-816). The list's `-mx-4 px-4` bleed is its real
 * bar's own (T-88); without it the controls would step sideways the moment
 * the real bar arrives.
 */
function ToolbarSkeleton({
  controls = TOOLBAR_CONTROLS,
  bleed = true,
}: {
  controls?: SkeletonLine[];
  /** The list's bar bleeds into the shell's padding; the board's does not. */
  bleed?: boolean;
}) {
  return (
    <div className={cn(bleed && "-mx-4 px-4")} data-testid="toolbar-skeleton">
      <div className="flex h-11 items-center gap-2 overflow-hidden px-1.5 touch:h-touch">
        {controls.map((control) => (
          <Skeleton
            key={control.id}
            className={cn("h-control-sm min-w-0 shrink", control.width)}
          />
        ))}
        <Skeleton className="ml-auto h-control-sm w-28 min-w-0 shrink" />
      </div>
    </div>
  );
}

/**
 * The list shape without its toolbar — what the list page shows while a
 * filter change re-reads the groups and the toolbar itself stays put. Shared
 * with `list` rather than copied so the two cannot drift apart. A group
 * header and a two-line row are as tall as the real ones (38px and 71px,
 * measured 2026-11-28), so the first rows land where these stood.
 */
export function IssueListBodySkeleton() {
  return (
    <div className="space-y-4" data-testid="issue-list-body-skeleton">
      {LIST_GROUPS.map((group) => (
        <div key={group.id}>
          <GroupHeader className="rounded-t-lg border">
            <Skeleton className="size-2.5 rounded-full" />
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-6" />
          </GroupHeader>
          <ul className="rounded-b-lg border border-t-0">
            {group.rows.map((row) => (
              <li
                key={row.id}
                className="grid grid-cols-[27px_1fr] items-center gap-x-2 border-b px-3.5 py-2.5 last:border-0"
              >
                <Skeleton className="size-3 justify-self-center rounded-full" />
                <div className="space-y-2.5">
                  <Skeleton className={cn("h-6", row.width)} />
                  <Skeleton className="h-4 w-1/3" />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const TIMELINE_ENTRIES: SkeletonLine[] = [
  { id: "e1", width: "w-4/5" },
  { id: "e2", width: "w-3/5" },
];

const SIDEBAR_FIELDS: SkeletonLine[] = [
  { id: "f1", width: "w-24" },
  { id: "f2", width: "w-32" },
  { id: "f3", width: "w-20" },
  { id: "f4", width: "w-28" },
];

function DetailSkeleton() {
  return (
    <div
      className="grid gap-6 lg:grid-cols-[1fr_240px]"
      data-testid="page-skeleton"
      data-kind="detail"
    >
      <div className="min-w-0 space-y-4">
        {/* The title's 20px line, and on a phone the row under it: status,
            assignees, and the Details button at the end. */}
        <Skeleton className="h-7 w-3/4" />
        <div className="flex items-center gap-2 lg:hidden">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="ms-auto size-7" />
        </div>
        <div className="space-y-2 rounded-lg border p-4">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-4/5" />
        </div>
        <div className="space-y-4">
          {TIMELINE_ENTRIES.map((entry) => (
            <div key={entry.id} className="flex gap-3">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2 rounded-lg border p-3">
                <Skeleton className="h-3 w-40" />
                <Skeleton className={cn("h-4", entry.width)} />
              </div>
            </div>
          ))}
        </div>
      </div>
      {/* Below `lg` the details are a sheet, not a column. */}
      <div className="space-y-4 max-lg:hidden">
        {SIDEBAR_FIELDS.map((field) => (
          <div key={field.id} className="space-y-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className={cn("h-4", field.width)} />
          </div>
        ))}
      </div>
    </div>
  );
}

type SpecToolbarSlot = { id: string; className: string };

type SpecToolbarRow = {
  id: string;
  className: string;
  left: SpecToolbarSlot[];
  right: SpecToolbarSlot[];
};

// Gone below `sm`, where the header's nav carries the way back instead. From
// there it is the arrow and the card's ref as one control, which past 1440px
// hangs its arrow in the gutter and leaves only the ref in the row — hence the
// narrower box there (T-461). Drawn in its merged shape because
// `ref_placement_detail` defaults to `before`; a reader who moved the ref
// after the title meets a wrap point a few pixels off for as long as the spec
// is in flight.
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
 * The spec toolbar's rows from lg up, each split at its one elastic gap, every
 * placeholder as wide as the control it stands in for. The widths are here to
 * put the wrap points where the real row puts them: a placeholder is not a
 * control, so a pixel either way costs nothing, but a row that wraps one line
 * sooner than the real bar moves the whole page down when it arrives.
 */
const SPEC_TOOLBAR_ROWS: SpecToolbarRow[] = [
  {
    id: "a",
    // No wrapping, as on the real row: that is what makes a long title
    // truncate instead of pushing the actions onto a second line (T-206), so
    // it is also what decides this row's height.
    className: "flex items-center gap-2",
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
    className: "flex flex-wrap items-center gap-2",
    left: [
      { id: "view-toggle", className: "w-[125px]" },
      // shrink, like the real version and baseline triggers: line breaking
      // measures a flex item unshrunk, so this narrows them on a tight row
      // without moving the wrap point.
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
 * The same toolbar below lg (T-593): the one row the reader keeps, then the
 * rows that scroll away beneath it. Below lg the version and baseline
 * triggers are chip and arrow only, which is what their widths here stand in
 * for.
 */
const SPEC_TOOLBAR_KEPT_ROW: SpecToolbarRow = {
  id: "kept",
  className: "flex items-center gap-2",
  left: [SPEC_TOOLBAR_BACK, { id: "title", className: "min-w-0 flex-1" }],
  right: [
    ...SPEC_TOOLBAR_CHANGE_NAV,
    { id: "more-controls", className: "w-7" },
    { id: "finish-review", className: "w-[100px]" },
  ],
};
const SPEC_TOOLBAR_SCROLLED_ROWS: SpecToolbarRow[] = [
  {
    id: "status",
    className: "flex flex-wrap items-center gap-2",
    left: [{ id: "review-status", className: "w-[103px]" }],
    right: [
      { id: "files", className: "w-[87px]" },
      { id: "comment-file", className: "w-[102px]" },
    ],
  },
  {
    id: "view",
    className: "flex flex-wrap items-center gap-2",
    left: [
      { id: "view-toggle", className: "w-[125px]" },
      { id: "version", className: "w-[70px]" },
      { id: "compare", className: "w-7" },
      { id: "baseline", className: "w-[70px]" },
    ],
    right: [{ id: "display-toggle", className: "w-[61px]" }],
  },
];

function SpecToolbarRows({ rows }: { rows: SpecToolbarRow[] }) {
  return rows.map((row) => (
    <div
      key={row.id}
      className={row.className}
      data-testid="spec-skeleton-toolbar-row"
    >
      {row.left.map((slot) => (
        <Skeleton key={slot.id} className={cn("h-7", slot.className)} />
      ))}
      <span className="ml-auto" />
      {row.right.map((slot) => (
        <Skeleton key={slot.id} className={cn("h-7", slot.className)} />
      ))}
    </div>
  ));
}

/**
 * A fixed four, for the reason `BOARD_COLUMNS` is a fixed four: the real count
 * is in the data still loading. Four is also what a spec set usually holds —
 * proposal, design, api, plan.
 */
const SPEC_RAIL_FILES = ["r1", "r2", "r3", "r4"];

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
  return (
    <div className="space-y-4" data-testid="page-skeleton" data-kind="spec">
      {/* Not sticky, unlike the real bar: a fallback has nothing to scroll
          behind it, a sticky element occupies its in-flow space either way, and
          the real bar's `top` is a measured header height that this display-only
          component would otherwise have to go and measure. */}
      <div
        className="relative -mx-2 border-b px-2 py-2"
        data-testid="spec-skeleton-toolbar"
      >
        <div className="hidden space-y-1.5 lg:block">
          <SpecToolbarRows rows={SPEC_TOOLBAR_ROWS} />
        </div>
        <div className="lg:hidden">
          <SpecToolbarRows rows={[SPEC_TOOLBAR_KEPT_ROW]} />
          {/* The kept row's own bottom padding stands between it and these. */}
          <div className="mt-2 space-y-1.5">
            <SpecToolbarRows rows={SPEC_TOOLBAR_SCROLLED_ROWS} />
          </div>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <aside className="hidden space-y-1 lg:block">
          {SPEC_RAIL_FILES.map((file) => (
            <Skeleton
              key={file}
              className="h-7 w-full"
              data-testid="spec-skeleton-rail-file"
            />
          ))}
        </aside>
        <div className="min-w-0 space-y-4">
          <div
            className="rounded-lg border px-5 py-4"
            data-testid="spec-skeleton-doc"
          >
            <Skeleton className="h-7 w-1/2" />
            <div className="my-4 h-px bg-border" />
            <div className="space-y-2">
              {SPEC_DOC_LINES.map((line) => (
                <Skeleton key={line.id} className={cn("h-4", line.width)} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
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
    <div
      className="flex min-h-0 flex-1 flex-col gap-4"
      data-testid="page-skeleton"
      data-kind="board"
    >
      <div className="shrink-0">
        <ToolbarSkeleton controls={[]} bleed={false} />
      </div>
      {/* The real board's floor, so a cramped window degrades the same way
          here: this row bursts the canvas rather than crushing the columns. */}
      <div className="flex min-h-60 flex-1 gap-4 overflow-hidden">
        {BOARD_COLUMNS.map((column) => (
          <div
            key={column.id}
            className="flex w-72 shrink-0 flex-col rounded-frame bg-muted/40"
            data-testid="board-skeleton-column"
          >
            <div className="flex shrink-0 items-center gap-2 px-3 py-2">
              <Skeleton className="size-2.5 rounded-full" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="ml-auto h-4 w-6" />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2">
              {column.cards.map((card) => (
                <Skeleton key={card} className="h-20 w-full" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const INSIGHTS_CHARTS = ["burn", "status-flow"];

function InsightsSkeleton() {
  return (
    <div
      className="min-w-0 space-y-5"
      data-testid="page-skeleton"
      data-kind="insights"
    >
      <Skeleton className="h-7 w-32" />
      <div
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-between"
        data-testid="insights-skeleton-controls"
      >
        <div className="min-w-0 space-y-2">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-11.5 w-80 max-w-full rounded-lg" />
        </div>
        <div className="min-w-0 space-y-2">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-11.5 w-72 max-w-full rounded-lg" />
        </div>
      </div>
      <InsightsResultsSkeleton />
      <div
        className="min-w-0 space-y-3 rounded-xl border bg-card p-4 sm:p-5"
        data-testid="insights-skeleton-activity"
      >
        <Skeleton className="h-6 w-20" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-4 w-60 max-w-full" />
      </div>
    </div>
  );
}

/** The charts load independently while the page controls and activity stay mounted. */
export function InsightsResultsSkeleton() {
  return (
    <div
      className="grid min-w-0 gap-5 xl:grid-cols-2"
      data-testid="insights-results-skeleton"
    >
      {INSIGHTS_CHARTS.map((chart) => (
        <div
          key={chart}
          className="min-w-0 rounded-xl border bg-card p-4 sm:p-5"
          data-testid="insights-skeleton-chart"
        >
          <Skeleton className="h-6 w-32" />
          <div className="mt-3 mb-4 flex min-h-5 flex-wrap gap-x-4 gap-y-1">
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-5 w-20" />
          </div>
          <Skeleton className="aspect-[560/340] w-full" />
        </div>
      ))}
    </div>
  );
}

const SECTIONS: SkeletonLine[] = [
  { id: "s1", width: "w-2/3" },
  { id: "s2", width: "w-1/2" },
  { id: "s3", width: "w-3/4" },
];

/**
 * The new-issue form: its title, the Title field, the Description box, and
 * from `lg` up the details beside them — the shape the form arrives in.
 */
function NewIssueSkeleton() {
  return (
    <div
      className="grid gap-x-6 gap-y-4 lg:grid-cols-[1fr_240px]"
      data-testid="page-skeleton"
      data-kind="new-issue"
    >
      <div className="min-w-0 space-y-4">
        <Skeleton className="h-5.5 w-20" />
        <div className="space-y-2">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-9 w-full" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-56 w-full" />
        </div>
      </div>
      <div className="space-y-4 max-lg:hidden">
        {SIDEBAR_FIELDS.map((field) => (
          <div key={field.id} className="space-y-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className={cn("h-4", field.width)} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SectionsSkeleton() {
  return (
    <div
      className="space-y-10"
      data-testid="page-skeleton"
      data-kind="sections"
    >
      {SECTIONS.map((section) => (
        <section key={section.id} className="space-y-3">
          <Skeleton className="h-6 w-32" />
          <div className="space-y-2 rounded-lg border p-4">
            <Skeleton className="h-4 w-full" />
            <Skeleton className={cn("h-4", section.width)} />
          </div>
        </section>
      ))}
    </div>
  );
}

const PROJECT_CARDS = ["p1", "p2", "p3", "p4", "p5", "p6"];

/**
 * The projects page: its title row over a grid of cards, in the grid's own
 * columns, so the cards land where the skeleton's did.
 */
function ProjectsSkeleton() {
  return (
    <div className="space-y-6" data-testid="page-skeleton" data-kind="projects">
      <div className="flex items-center justify-between">
        <Skeleton className="h-7 w-28" />
        <Skeleton className="h-7 w-28" />
      </div>
      <ModuleGrid className="auto-rows-fr p-0! sm:grid-cols-2 lg:grid-cols-3">
        {PROJECT_CARDS.map((id) => (
          <div
            key={id}
            data-testid="projects-skeleton-card"
            className="space-y-3 rounded-surface border p-3"
          >
            <Skeleton className="h-4 w-2/5" />
            <div className="flex gap-3">
              <Skeleton className="size-10 shrink-0" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/5" />
              </div>
            </div>
          </div>
        ))}
      </ModuleGrid>
    </div>
  );
}

/**
 * A page title with its back link or its bar, as the inbox, the muted page
 * and the trash all start (T-797).
 */
function TitleRowSkeleton({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("flex h-11 items-center gap-3", className)}>
      <Skeleton className="h-5 w-16" />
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

/**
 * The inbox: its bar, then one project's group of one-line rows. The bar is
 * a toolbar pane like the list's, so on a touch screen it is the pane's touch
 * height too (`ToolbarSkeleton`).
 */
function InboxSkeleton() {
  return (
    <div className="space-y-4" data-testid="page-skeleton" data-kind="inbox">
      <TitleRowSkeleton className="touch:h-touch">
        <Skeleton className="h-control-sm w-80 min-w-0 max-w-[50%] shrink" />
        <Skeleton className="ml-auto h-control-sm w-40 min-w-0 shrink" />
      </TitleRowSkeleton>
      <div className="overflow-hidden rounded-lg border">
        <GroupHeader className="border-b">
          <Skeleton className="size-5" />
          <Skeleton className="h-5 w-28" />
        </GroupHeader>
        <ul>
          {INBOX_ROWS.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[27px_1fr] items-center gap-x-2 border-b px-3.5 py-2.5 last:border-0"
            >
              <Skeleton className="size-3 justify-self-center rounded-full" />
              <Skeleton className={cn("h-5", row.width)} />
            </li>
          ))}
        </ul>
      </div>
    </div>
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

/** The muted page: its title, then its two lists of two-line rows. */
function MutedSkeleton() {
  return (
    <div className="space-y-4" data-testid="page-skeleton" data-kind="muted">
      <TitleRowSkeleton>
        <Skeleton className="ml-auto h-7 w-20" />
      </TitleRowSkeleton>
      {MUTED_SECTIONS.map((section) => (
        <div key={section.id} className="space-y-2">
          <Skeleton className="h-4 w-16" />
          <ul className="rounded-frame border">
            {section.rows.map((row) => (
              <li
                key={row.id}
                className="flex items-center gap-4 border-b px-3 py-2 last:border-0"
              >
                <div className="flex-1 space-y-1.5">
                  <Skeleton className={cn("h-5", row.width)} />
                  <Skeleton className="h-3.5 w-1/4" />
                </div>
                <Skeleton className="h-7 w-16" />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const TRASH_ROWS: SkeletonLine[] = [
  { id: "t1", width: "w-1/2" },
  { id: "t2", width: "w-2/3" },
  { id: "t3", width: "w-2/5" },
];

/** The trash: its title and way back, then one flat list, no toolbar. */
function TrashSkeleton() {
  return (
    <div className="space-y-4" data-testid="page-skeleton" data-kind="trash">
      <TitleRowSkeleton>
        <Skeleton className="ml-auto h-7 w-32" />
      </TitleRowSkeleton>
      <ul className="rounded-lg border">
        {TRASH_ROWS.map((row) => (
          <li
            key={row.id}
            className="flex items-center gap-2 border-b px-3.5 py-2.5 last:border-0"
          >
            <Skeleton className="h-4 w-10" />
            <Skeleton className={cn("h-5", row.width)} />
            <Skeleton className="ml-auto h-6 w-16" />
          </li>
        ))}
      </ul>
    </div>
  );
}
