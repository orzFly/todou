import { Button } from "@orz/ui/components/button";
import { Pane } from "@orz/ui/components/pane";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@orz/ui/components/sheet";
import {
  Toolbar,
  ToolbarButton,
  ToolbarFocusable,
  ToolbarGroup,
  ToolbarItem,
  ToolbarItemText,
  ToolbarLabel,
  ToolbarOverflow,
  ToolbarSpacer,
  useToolbar,
} from "@orz/ui/components/toolbar";
import type { SpecVersionInfo } from "@todou/shared";
import { clsx } from "clsx";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  FolderTreeIcon,
  FoldVerticalIcon,
  GitCompareIcon,
  WrapTextIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { STICKY_CAP } from "@/components/shared/sticky-cap.ts";
import { ToolbarToggle } from "@/components/shared/toolbar-toggle.tsx";
import { PassageFinder } from "@/components/spec/passages.tsx";
import {
  SpecBaselineMenu,
  SpecVersionMenu,
} from "@/components/spec/spec-version-menu.tsx";
import { focusHome } from "@/lib/focus-keeper.ts";
import { plural } from "@/lib/plural.ts";
import { CHANGE_STEPPED } from "@/lib/spec-change-nav.ts";
import type { Passages } from "@/lib/spec-passages.ts";
import type { SpecSearch, SpecView } from "@/lib/spec-search.ts";
import type { SpecToolbarLayout } from "@/lib/spec-toolbar-layout.ts";

/** Where the reader stands among what ↑↓ steps over, 1-based (T-224). */
export type ChangePosition = { index: number; total: number };

/**
 * The counter beside ↑↓. Its own component because it is the one thing on the
 * page that changes as the reader scrolls: held by the page, every changed
 * block scrolled past re-rendered the toolbar, the document and every
 * annotation chip with it (T-601).
 */
function ChangeCount({
  measure,
  contentRef,
  fold,
  stepped,
}: {
  measure: () => ChangePosition | null;
  contentRef: RefObject<HTMLElement | null>;
  /** Folding changes the blocks' heights, not `measure`'s inputs. */
  fold: boolean;
  /** Hears a step taken at the bottom of the page, which scrolls nothing. */
  stepped: EventTarget;
}) {
  const [position, setPosition] = useState<ChangePosition | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fold changes the blocks' heights, not measure's inputs
  useEffect(() => {
    let frame = 0;
    const sync = () => {
      frame = 0;
      const next = measure();
      setPosition((prev) =>
        prev?.index === next?.index && prev?.total === next?.total
          ? prev
          : next,
      );
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    stepped.addEventListener(CHANGE_STEPPED, schedule);
    // Whether a fold placeholder is open lives inside AnnotatedMarkdown, and
    // opening one changes the document's height without producing a scroll
    // event — height is the only signal that reaches this far.
    const root = contentRef.current;
    let observer: ResizeObserver | null = null;
    if (root !== null && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(root);
    }
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      stepped.removeEventListener(CHANGE_STEPPED, schedule);
      observer?.disconnect();
    };
  }, [measure, contentRef, fold, stepped]);

  return (
    <ToolbarItem
      data-testid="change-count"
      className="todou-spec-toolbar-count-item"
    >
      <span className="todou-spec-toolbar-count">
        {position === null ? (
          "–"
        ) : (
          <>
            {/* Reserved by the total's width, not the index's: the index
                grows a digit going from 9 to 10, and that happens while the
                reader is scrolling — ↓ would step sideways under the
                cursor. */}
            <span
              className="inline-block text-right"
              style={{ minWidth: `${String(position.total).length}ch` }}
            >
              {position.index}
            </span>
            /{position.total}
          </>
        )}
      </span>
    </ToolbarItem>
  );
}

export type ChangeNav = {
  /** What one step goes to: "change", "changed file" or "file diff". */
  unit: string;
  disabled: boolean;
  onStep: (direction: 1 | -1) => void;
  measure: () => ChangePosition | null;
  contentRef: RefObject<HTMLElement | null>;
  fold: boolean;
  stepped: EventTarget;
};

export type DisplayToggle =
  | { kind: "fold"; pressed: boolean; disabled: boolean; onToggle: () => void }
  | { kind: "wrap"; pressed: boolean; onToggle: () => void };

/**
 * A command that goes on in a field: `into` draws it and gives it the focus,
 * told what hands the focus over, which for one in the ⋯ is the ⋯ itself.
 *
 * All of it inside the tap, as iOS raises the keyboard only for a focus that
 * the tap itself gives (T-1286). The ⋯ is closed first: while it is open, it
 * takes the focus back from anything outside it (T-1297).
 */
function FieldCommand({
  into,
  ...button
}: Omit<ComponentProps<typeof ToolbarButton>, "onClick"> & {
  into: (opener: HTMLElement | null) => void;
}) {
  const toolbar = useToolbar();
  return (
    <ToolbarButton
      {...button}
      onClick={({ currentTarget }) => {
        // Not said from the bar: whatever closes the ⋯ next would then leave
        // the focus nowhere.
        if (currentTarget.getAttribute("role") !== "menuitem") {
          into(currentTarget);
          return;
        }
        flushSync(() => toolbar?.closeOverflow({ restoreFocus: false }));
        into(toolbar?.overflowTriggerRef.current ?? null);
      }}
    />
  );
}

/**
 * The spec page's controls (T-801). In two rows, both pinned: who and what
 * with the review's actions, then how the document is read. A phone has the
 * two as well, or its title is three letters beside ↑↓ and Finish review
 * (T-1101). Between a phone and md one row does. What does not fit a row of
 * commands moves into its ⋯ in the order the bar gives it.
 */
export function SpecToolbar({
  layout,
  rail,
  barRef,
  top,
  back,
  close,
  identity,
  reviewStatus,
  fileTree,
  slug,
  issueNumber,
  versions,
  version,
  versionSearch,
  message,
  view,
  onViewChange,
  compare,
  display,
  nav,
  commentFile,
  passages,
  finish,
}: {
  layout: SpecToolbarLayout;
  /** lg and up, where the file rail stands beside the document. */
  rail: boolean;
  barRef: RefObject<HTMLDivElement | null>;
  /** The CSS `top` that pins the bar under the shell's header. */
  top: string;
  back: ReactNode;
  /** The ✕ of a spec beside its card's collection (T-936). */
  close?: ReactElement;
  identity: ReactNode;
  /**
   * The current version's; null beside an older one. In the `wide` layout
   * alone: below it the title needs the room.
   */
  reviewStatus: ReactNode;
  /** The files in the sheet below lg, handed what closes the sheet. */
  fileTree: (onNavigate: () => void) => ReactNode;
  slug: string;
  issueNumber: number;
  versions: SpecVersionInfo[];
  version: number;
  versionSearch: (version: number) => SpecSearch;
  /** The version's push message as shown, or null. */
  message: string | null;
  view: SpecView;
  onViewChange: (view: SpecView) => void;
  /** Absent at v1, which has nothing before it to compare against. */
  compare: null | {
    comparing: boolean;
    baseline: number | null;
    baselineSearch: (baseline: number) => SpecSearch;
    onToggle: () => void;
  };
  /** Absent at v1's rendered view, where there is nothing to fold. */
  display: DisplayToggle | null;
  /** Absent at v1. */
  nav: ChangeNav | null;
  /** This and the next are absent for a reader who may not review (T-1092). */
  commentFile?: { disabled: boolean; onClick: () => void };
  finish?: { disabled: boolean; staged: number; onClick: () => void };
  /** What is on the page to comment on by naming it; null for nothing. */
  passages: Passages | null;
}) {
  const [filesOpen, setFilesOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const finderRef = useRef<HTMLElement>(null);
  const openFinder = (opener: HTMLElement | null) => {
    finderRef.current = opener ?? barRef.current;
    setFinding(true);
  };
  // Crossing lg puts the rail back beside the document; a sheet left open
  // over it would hold a second copy of the same tree.
  useEffect(() => {
    if (rail) setFilesOpen(false);
  }, [rail]);

  const files = !rail && (
    // No `aria-haspopup`: the bar reads it as a trigger of a surface of its
    // own and keeps the button out of the ⋯ for good, at any width.
    <ToolbarButton priority={4} onClick={() => setFilesOpen(true)}>
      <FolderTreeIcon />
      <ToolbarLabel>Files</ToolbarLabel>
    </ToolbarButton>
  );
  const viewToggle = (
    <SegmentedControl
      aria-label="View"
      value={view}
      onValueChange={(next) => onViewChange(next as SpecView)}
      priority={2}
    >
      <SegmentedControlItem value="rendered">Rendered</SegmentedControlItem>
      <SegmentedControlItem value="source">Source</SegmentedControlItem>
    </SegmentedControl>
  );
  const versionMenu = (
    <SpecVersionMenu
      slug={slug}
      issueNumber={issueNumber}
      versions={versions}
      version={version}
      priority={3}
      searchFor={versionSearch}
    />
  );
  const comparison = compare !== null && (
    <ToolbarGroup
      priority={2}
      active={
        !compare.comparing ||
        (compare.baseline !== null && compare.baseline !== version - 1)
      }
    >
      <ToolbarToggle
        value="compare"
        on={compare.comparing}
        onToggle={compare.onToggle}
      >
        <GitCompareIcon />
        <ToolbarLabel>Compare</ToolbarLabel>
      </ToolbarToggle>
      {compare.comparing && compare.baseline !== null && (
        <SpecBaselineMenu
          slug={slug}
          issueNumber={issueNumber}
          versions={versions}
          version={version}
          baseline={compare.baseline}
          searchFor={compare.baselineSearch}
        />
      )}
    </ToolbarGroup>
  );
  const displayToggle = display !== null && (
    <ToolbarToggle
      priority={1}
      value={display.kind}
      on={display.pressed}
      disabled={display.kind === "fold" && display.disabled}
      onToggle={display.onToggle}
    >
      {display.kind === "fold" ? <FoldVerticalIcon /> : <WrapTextIcon />}
      <ToolbarLabel>{display.kind === "fold" ? "Fold" : "Wrap"}</ToolbarLabel>
    </ToolbarToggle>
  );
  const changeNavigation = nav !== null && (
    <ToolbarGroup priority="pin">
      <ToolbarButton
        aria-label={`Previous ${nav.unit}`}
        aria-keyshortcuts="p"
        shortcut="p"
        disabled={nav.disabled}
        onClick={() => nav.onStep(-1)}
      >
        <ArrowUpIcon />
      </ToolbarButton>
      <ChangeCount
        measure={nav.measure}
        contentRef={nav.contentRef}
        fold={nav.fold}
        stepped={nav.stepped}
      />
      <ToolbarButton
        aria-label={`Next ${nav.unit}`}
        aria-keyshortcuts="n"
        shortcut="n"
        disabled={nav.disabled}
        onClick={() => nav.onStep(1)}
      >
        <ArrowDownIcon />
      </ToolbarButton>
    </ToolbarGroup>
  );
  const commentCommand = commentFile !== undefined && (
    <FieldCommand
      priority={1}
      disabled={commentFile.disabled}
      into={commentFile.onClick}
      {...focusHome("spec-comment")}
    >
      Comment file
    </FieldCommand>
  );
  const passageCommand = passages !== null && (
    // No `aria-haspopup`, as on Files: it would keep it out of the ⋯.
    <FieldCommand priority={1} into={openFinder}>
      Comment on…
    </FieldCommand>
  );
  const finder = passages !== null && (
    <PassageFinder
      passages={passages}
      open={finding}
      onOpenChange={setFinding}
      anchor={finderRef}
    />
  );
  const staged = finish?.staged ?? 0;
  const finishLabel =
    staged > 0 ? `Finish review (${plural(staged, "draft")})` : "Finish review";
  const finishContent = (
    <>
      Finish review
      {/* T-190 reserved this box so staging the first draft would not widen
          the button — at the cost of 24px of hollow beside `Finish review` on
          every page with no drafts, which is every page most of the time.
          T-200 takes the one-off shift. */}
      {staged > 0 && (
        <span
          aria-hidden
          className="todou-spec-toolbar-staged inline-flex min-w-6 justify-center"
        >
          {staged}
        </span>
      )}
    </>
  );

  const sheet = !rail && (
    <Sheet open={filesOpen} onOpenChange={setFilesOpen}>
      <SheetContent side="left" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>Files</SheetTitle>
        </SheetHeader>
        <SheetBody>{fileTree(() => setFilesOpen(false))}</SheetBody>
      </SheetContent>
    </Sheet>
  );

  if (layout !== "row") {
    const wide = layout === "wide";
    return (
      <>
        <Pane
          variant="toolbar"
          ref={barRef}
          data-header-follow=""
          data-makes-room=""
          style={{ top }}
          className={clsx(
            "todou-spec-toolbar todou-spec-toolbar--layout-wide sticky z-30 -mx-2",
            STICKY_CAP,
          )}
        >
          {/* Who and what, then the actions. The title truncates rather than
              push the actions around: nothing right of the gap moves, in any
              state (T-190). `relative` so the gutter arrow past 1440px
              measures from the text column (T-470). */}
          <div className="todou-spec-toolbar-row relative flex items-center">
            {back}
            {identity}
            {wide && reviewStatus}
            <span className="ml-auto" />
            {wide && passages !== null && (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                aria-haspopup="dialog"
                aria-expanded={finding}
                onClick={(event) => openFinder(event.currentTarget)}
              >
                Comment on…
              </Button>
            )}
            {wide && commentFile !== undefined && (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={commentFile.disabled}
                onClick={commentFile.onClick}
                {...focusHome("spec-comment")}
              >
                Comment file
              </Button>
            )}
            {finish !== undefined && (
              <Button
                size="sm"
                className="shrink-0"
                disabled={finish.disabled}
                aria-label={finishLabel}
                onClick={finish.onClick}
              >
                {finishContent}
              </Button>
            )}
            {close}
          </div>
          <Toolbar aria-label="Spec" size="sm" pane={false} className="-mx-1">
            {files}
            {viewToggle}
            {versionMenu}
            {wide && message !== null && (
              // Its own width while it fits, rather than all the room the
              // row has: Compare belongs beside the version it compares.
              <ToolbarItem
                flex
                minWidth={0}
                className="todou-spec-toolbar-message-item flex-initial"
              >
                <ToolbarItemText className="todou-spec-toolbar-message">
                  {message}
                </ToolbarItemText>
              </ToolbarItem>
            )}
            {comparison}
            <ToolbarSpacer />
            {displayToggle}
            {!wide && passageCommand}
            {!wide && commentCommand}
            {changeNavigation}
          </Toolbar>
        </Pane>
        {sheet}
        {finder}
      </>
    );
  }

  return (
    <>
      <Toolbar
        ref={barRef}
        aria-label="Spec"
        data-header-follow=""
        data-makes-room=""
        style={{ top }}
        className={clsx("todou-spec-toolbar sticky z-30 -mx-2", STICKY_CAP)}
      >
        <ToolbarItem
          flex
          minWidth={TITLE_MIN_WIDTH}
          className="todou-spec-toolbar-title"
        >
          {back}
          {identity}
        </ToolbarItem>
        {files}
        {viewToggle}
        {versionMenu}
        {comparison}
        {displayToggle}
        {passageCommand}
        {commentCommand}
        {/* No spacer: the title takes the room the commands leave, and a
            spacer beside it would split that room with it. */}
        {changeNavigation}
        <ToolbarOverflow />
        {finish !== undefined && (
          <ToolbarButton
            variant="default"
            priority="pin"
            disabled={finish.disabled}
            aria-label={finishLabel}
            onClick={finish.onClick}
          >
            {finishContent}
          </ToolbarButton>
        )}
        {close !== undefined && (
          <ToolbarItem priority="pin">
            <ToolbarFocusable>{close}</ToolbarFocusable>
          </ToolbarItem>
        )}
      </Toolbar>
      {sheet}
      {finder}
    </>
  );
}

/**
 * The least the way back, the card's ref and its title take of the one row:
 * about 160px of it for the title, which says which card this is (T-1101).
 */
const TITLE_MIN_WIDTH = 240;
