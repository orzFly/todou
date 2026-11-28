import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import {
  holdRevealed,
  type RevealMode,
  restingScrollY,
  revealBlock,
  usableViewport,
  useOwnHold,
  useScrollInsets,
} from "@orz/ui/hooks/scroll-insets";
import { useElementHeight } from "@orz/ui/hooks/use-element-height";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import {
  belowHeader,
  VIEWPORT_CHROME_EVENT,
} from "@orz/ui/hooks/viewport-chrome";
import {
  PIERRE_HIGHLIGHTER,
  PIERRE_THEME_TYPE,
  redrawOnRemount,
  usePierreSyntaxTheme,
} from "@orz/ui-code";
import type { SelectedLineRange } from "@pierre/diffs";
// Imported directly rather than through orz's lazy wrapper: this whole page is
// route-lazy, so pierre never reaches the main bundle through it anyway
// (T-31), and the wrapper carries no line annotations.
// `File` is aliased: unqualified it would shadow the DOM global for the whole
// module.
import { MultiFileDiff, File as PierreFile } from "@pierre/diffs/react";
import {
  useMutation,
  useQueries,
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
import {
  detectRenames,
  formatAnchorRange,
  type SpecCommentItem,
  type SpecFile,
  type SpecInfo,
} from "@todou/shared";
import { diffLines } from "diff";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  FileTextIcon,
  FoldVerticalIcon,
  WrapTextIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { issueQuery } from "@/api/issues.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import { api } from "@/api/queries.ts";
import { specCommentsQuery, specFilesQuery, specQuery } from "@/api/spec.ts";
import { CardAttachmentViewer } from "@/components/issue/attachment-markdown.tsx";
import { SpecStatusBadge } from "@/components/issue/spec-entry.tsx";
import {
  COMMENT_HEADER_ACTION,
  COMMENT_HEADER_ANCHOR,
  COMMENT_HEADER_ROW,
  COMMENT_SURFACE,
  CommentHeaderIdentity,
  CommentHeaderLine,
  CommentHeaderMeta,
} from "@/components/shared/comment-header-meta.tsx";
import { issueTitleText } from "@/components/shared/issue-title.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import {
  CompactIssueIdentity,
  SpecEmptyReturnButton,
  SpecIssueReturnLink,
  SpecReturnLink,
} from "@/components/shared/return-link.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import {
  type AnchorRange,
  AnnotatedMarkdown,
  type DisplayedAnnotation,
} from "@/components/spec/annotated-markdown.tsx";
import {
  NewerVersionCard,
  useNewerVersionToast,
  VersionNumber,
} from "@/components/spec/newer-version-toast.tsx";
import { ReviewSubmitDialog } from "@/components/spec/review-submit.tsx";
import { SpecBaselinePicker } from "@/components/spec/spec-baseline-picker.tsx";
import { SpecCompareToggle } from "@/components/spec/spec-compare-toggle.tsx";
import {
  type ComposerStaging,
  SpecComposer,
} from "@/components/spec/spec-composer.tsx";
import {
  SpecReviewSessionScope,
  useSpecReviewSessionHandle,
  useSpecReviewSessionValue,
} from "@/components/spec/spec-review-session-provider.tsx";
import { SpecVersionPicker } from "@/components/spec/spec-version-picker.tsx";
import { SpecViewToggle } from "@/components/spec/spec-view-toggle.tsx";
import { useLinkedTriggerWidths } from "@/components/spec/use-linked-trigger-widths.ts";
import type { Target } from "@/components/timeline/comment-item.tsx";
import {
  DiffstatBar,
  StatNumbers,
} from "@/components/timeline/spec-version-card.tsx";
import { LG_UP, SM_UP, XL_UP } from "@/lib/breakpoints.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import {
  acceptsShortcut,
  currentIndex,
  type Stops,
  stepIndex,
} from "@/lib/spec-change-nav.ts";
import { changedLineRanges } from "@/lib/spec-changes.ts";
import { type DraftPlacement, placeDraft } from "@/lib/spec-draft-placement.ts";
import {
  type SpecReviewDraft,
  useSpecReviewDrafts,
} from "@/lib/spec-drafts.ts";
import type { SpecReviewSession } from "@/lib/spec-review-session.ts";
import {
  type SpecSearch,
  type SpecView,
  specMode,
  specSearchFor,
} from "@/lib/spec-search.ts";
import {
  computeVersionStats,
  type SpecFileStat,
} from "@/lib/spec-version-stats.ts";
import { useHeaderHeight } from "@/lib/use-header-height.ts";

/** What ↑↓ stops on: both kinds of "changed since the baseline" mark (T-158). */
const CHANGED_SELECTOR = ".spec-changed, .spec-ins-block";

/** What ↑↓ stops on in source-diff mode: one per file pair (T-190). */
const FILE_DIFF_SELECTOR = "[data-file-diff]";

/** Where the reader stands among what ↑↓ steps over, 1-based (T-224). */
type ChangePosition = { index: number; total: number };

/**
 * The stops inside `root`, in document order and never one inside another.
 *
 * ↑↓ have always stepped over blocks — a paragraph with three edited words is
 * one stop, because the word-level marks are not in the selector. A swapped
 * image is the one mark that lands on an inline element, so the `<img>` and
 * the paragraph holding it both match (T-223); left in, one edit would stop
 * the reader twice a few pixels apart and count as two.
 */
function stopsIn(root: HTMLElement, selector: string): HTMLElement[] {
  const stops: HTMLElement[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    // An ancestor comes first in document order, so the stop kept last is the
    // only one that can contain this element.
    if (stops.at(-1)?.contains(el) === true) continue;
    stops.push(el);
  }
  return stops;
}

/**
 * Where each stop comes to rest, in page coordinates, so the pivot is simply
 * the current scroll position. Asking `restingScrollY` — the same function the
 * landing itself goes through — is what keeps the counter from naming a
 * different stop than the arrow lands on: the stop the reader is on has to
 * exclude itself from both directions, or ↑↓ keep re-finding it (T-61).
 *
 * `sourceDiff` is the mode: whole file diffs are the one thing top-aligned
 * whether they fit or not (T-190 §5).
 */
function stopsFor(els: HTMLElement[], sourceDiff: boolean): Stops {
  const usable = usableViewport();
  return {
    positions: els.map((el) => {
      const rect = el.getBoundingClientRect();
      return restingScrollY(
        { top: rect.top + window.scrollY, height: rect.height },
        usable,
        sourceDiff ? "start" : "auto",
      );
    }),
    pivot: window.scrollY,
  };
}

/** Two toolbar rows, until the measurement lands. */
const TOOLBAR_FALLBACK_HEIGHT = 78;

/**
 * The one content slot in the toolbar's second row: `fold`, `wrap` and the
 * new-file note render as this same box, sized to whichever is showing. That
 * leaves the slot ~8px narrower on a toggle than on the note, and since the
 * slot is anchored right, swapping them shifts it by that much — accepted on
 * T-194 in exchange for the 61px of hollow the old fixed width cost on every
 * other state.
 */
const DISPLAY_SLOT =
  "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-xs";
const DISPLAY_SLOT_ON = "border-primary bg-primary text-primary-foreground";
const DISPLAY_SLOT_OFF = "text-muted-foreground hover:border-foreground/50";
const DISPLAY_SLOT_DISABLED = "border-dashed text-muted-foreground/60";

/**
 * A fixed position in the toolbar. Every slot renders in every state (T-190),
 * so a control that does not apply is disabled rather than unmounted — and a
 * disabled element fires no pointer events, which is why the explanation
 * hangs on this wrapper instead of on the control itself.
 *
 * The baseline slot is the one exception: with comparing off there is no
 * baseline to disable a picker against, and an empty box in the middle of a
 * range is worse than a shorter range (T-200).
 */
function ToolbarSlot({
  name,
  title,
  className,
  children,
}: {
  name: string;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      data-toolbar-slot={name}
      title={title}
      className={cn("inline-flex shrink-0 items-center", className)}
    >
      {children}
    </span>
  );
}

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
  unit,
  reason,
}: {
  measure: () => ChangePosition | null;
  contentRef: RefObject<HTMLElement | null>;
  /** Folding changes the blocks' heights, not `measure`'s inputs. */
  fold: boolean;
  unit: string;
  reason: string | undefined;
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
      observer?.disconnect();
    };
  }, [measure, contentRef, fold]);

  return (
    <ToolbarSlot
      name="change-count"
      title={
        reason ??
        (position === null
          ? undefined
          : `${unit} ${position.index} of ${position.total}`)
      }
    >
      <span className="text-xs tabular-nums text-muted-foreground">
        {position === null ? (
          "–"
        ) : (
          <>
            {/* Reserved by the total's width, not the index's: the
                index grows a digit going from 9 to 10, and that
                happens while the reader is scrolling — ↓ would step
                sideways under the cursor. */}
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
    </ToolbarSlot>
  );
}

type SpecDiffEntry = {
  /** The path in the viewed version; the baseline's for a removed file. */
  path: string;
  kind: "added" | "removed" | "changed" | "renamed" | "unchanged";
  /** The baseline path a renamed file moved from. */
  from?: string;
  oldBody: string;
  newBody: string;
};

/**
 * Every file of either version, classified. The source stack draws the whole
 * set rather than the differing subset, so a file neither version touched is
 * a collapsed placeholder instead of an absence (T-203) — and presence, not
 * body text, is what separates a class from a class, which is how an empty
 * file's addition stops reading as "these versions are identical".
 */
function diffEntries(before: SpecFile[], after: SpecFile[]): SpecDiffEntry[] {
  const from = new Map(before.map((f) => [f.path, f.body]));
  const to = new Map(after.map((f) => [f.path, f.body]));
  const renames = detectRenames(from, to);
  const renamedFrom = new Map(renames.map((r) => [r.to, r.from]));
  const renamedAway = new Set(renames.map((r) => r.from));
  return [...new Set([...from.keys(), ...to.keys()])]
    .filter((path) => !renamedAway.has(path))
    .sort()
    .map((path): SpecDiffEntry => {
      const source = renamedFrom.get(path) ?? path;
      const oldBody = from.get(source);
      const newBody = to.get(path);
      if (oldBody === undefined) {
        return { path, kind: "added", oldBody: "", newBody: newBody ?? "" };
      }
      if (newBody === undefined) {
        return { path, kind: "removed", oldBody, newBody: "" };
      }
      if (source !== path) {
        return { path, kind: "renamed", from: source, oldBody, newBody };
      }
      return {
        path,
        kind: oldBody === newBody ? "unchanged" : "changed",
        oldBody,
        newBody,
      };
    });
}

/** What the stack draws as a difference, and what ↑↓ therefore steps over. */
function isDifference(entry: SpecDiffEntry): boolean {
  return entry.kind !== "unchanged";
}

export function SpecViewPage() {
  const { slug, number: numberParam } = useParams({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  const search = useSearch({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  const issueNumber = Number(numberParam);
  const spec = useSuspenseQuery(specQuery(slug, issueNumber));
  const navigate = useNavigate();
  // An address without `v` is pinned in place to the version current when it
  // opened, so a later push cannot swap the document under the reader. The
  // same holds for a spec that appears while the empty state below is open.
  // The pin waits for the query to settle: a stale cache can lag a push
  // behind, so until the refetch lands the page follows the query, and only
  // what it lands on is pinned. A refetch that fails leaves the query on the
  // cache, which is pinned all the same.
  const unpinned =
    spec.data === null || search.v !== undefined || spec.isFetching
      ? undefined
      : spec.data.current_version;
  useEffect(() => {
    if (unpinned === undefined) return;
    void navigate({
      to: "/projects/$slug/issues/$number/spec",
      params: { slug, number: numberParam },
      search: { ...search, v: unpinned },
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
      ignoreBlocker: true,
      state: (prev) => prev,
    });
  }, [unpinned, navigate, slug, numberParam, search]);

  if (spec.data === null) {
    return (
      <div className="mx-auto max-w-lg py-20 text-center text-muted-foreground">
        <p>This issue has no spec yet.</p>
        {/* The same destination the toolbar's back has, and it carries the
            entry's origin on to the issue the same way, so a reader who
            reached a spec-less spec from a search still gets the rest of the
            way home (T-407). It keeps its words where the toolbar's dropped
            them: there is no title beside this one to say where back goes
            (T-461). */}
        <SpecEmptyReturnButton slug={slug} number={issueNumber} />
      </div>
    );
  }
  return (
    <CardAttachmentViewer slug={slug} issueNumber={issueNumber}>
      <SpecReviewSessionScope slug={slug} issueNumber={issueNumber}>
        <SpecViewBody
          slug={slug}
          issueNumber={issueNumber}
          spec={spec.data}
          version={search.v ?? spec.data.current_version}
        />
      </SpecReviewSessionScope>
    </CardAttachmentViewer>
  );
}

const DIFF_WRAP_STORAGE_KEY = "todou-spec-diff-wrap";

// Specs are markdown prose, so wrapping — not horizontal scrolling — is the
// reading posture the diff opens in until the user says otherwise (T-143).
function readDiffWrap(): boolean {
  try {
    return localStorage.getItem(DIFF_WRAP_STORAGE_KEY) !== "off";
  } catch {
    // storage may be unavailable (private mode); fall through
    return true;
  }
}

function writeDiffWrap(wrap: boolean) {
  try {
    localStorage.setItem(DIFF_WRAP_STORAGE_KEY, wrap ? "on" : "off");
  } catch {
    // preference just won't persist
  }
}

const SPEC_FOLD_STORAGE_KEY = "todou-spec-fold";

// A comparison is opened to see what changed, so the blocks that did not are
// folded until the reader says otherwise (T-222).
function readSpecFold(): boolean {
  try {
    return localStorage.getItem(SPEC_FOLD_STORAGE_KEY) !== "off";
  } catch {
    // storage may be unavailable (private mode); fall through
    return true;
  }
}

function writeSpecFold(fold: boolean) {
  try {
    localStorage.setItem(SPEC_FOLD_STORAGE_KEY, fold ? "on" : "off");
  } catch {
    // preference just won't persist
  }
}

/**
 * Display copy of the anchored source. The server re-cuts it
 * authoritatively on submit; this has to agree with that cut, columns and
 * all, or the composer would preview something else than it stages.
 */
function quoteOf(
  body: string,
  start: number,
  end: number,
  colStart: number | null = null,
  colEnd: number | null = null,
): string {
  const lines = body.split("\n").slice(start - 1, end);
  const last = lines.length - 1;
  if (colStart !== null && colEnd !== null && last >= 0) {
    if (last === 0) {
      lines[0] = (lines[0] ?? "").slice(colStart - 1, colEnd);
    } else {
      lines[0] = (lines[0] ?? "").slice(colStart - 1);
      lines[last] = (lines[last] ?? "").slice(0, colEnd);
    }
  }
  return lines.join("\n");
}

function SpecViewBody({
  slug,
  issueNumber,
  spec,
  version,
}: {
  slug: string;
  issueNumber: number;
  spec: SpecInfo;
  /**
   * The version on screen: the URL's, or, until the page pins it, the
   * current one it is about to be pinned to.
   */
  version: number;
}) {
  const search = useSearch({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  /**
   * Where the reader came from, to be handed to every navigation that stays
   * on this page. `search` and history `state` are independent fields: a
   * version switch or a file switch that rebuilds one and drops the other
   * leaves a reader who arrived from a search hit with nothing to go back to
   * after their first click (T-407).
   */
  const returnState = useReturnLinkState();
  // Below `sm` the header's nav carries the way back and this toolbar carries
  // none; from there the arrow travels with the identity, and past 1440px it
  // hangs in the gutter the centred column leaves (T-461).
  const toolbarCarriesBack = useMediaQuery(SM_UP);
  const backFloats = useMediaQuery(XL_UP);
  // Where the file rail joins the layout, and the toolbar's two rows can stay
  // pinned without costing a third of the screen (T-593).
  const wide = useMediaQuery(LG_UP);
  // Back and the ref are the same destination here, so they are one button —
  // but only while the ref leads. Placed after the title the two are not
  // adjacent, and one button reaching across would put the whole title inside
  // its hit area.
  const refLeads = useRefPlacement("detail") === "before";
  const mergedBack = toolbarCarriesBack && refLeads;
  const files = useSuspenseQuery(specFilesQuery(slug, issueNumber, version));
  const comments = useSuspenseQuery(specCommentsQuery(slug, issueNumber));
  const drafts = useSpecReviewDrafts(slug, issueNumber);
  // Field by field, and never the composer body or the review summary: this
  // component renders the whole document, and those two change per keystroke
  // (T-599). The composer and the dialog read them through the wrappers below.
  const { session, submitReview } = useSpecReviewSessionHandle(
    slug,
    issueNumber,
  );
  const staging = useSpecReviewSessionValue(session, (s) => s.staging);
  const finishOpen = useSpecReviewSessionValue(session, (s) => s.finishOpen);
  const newerDismissedAt = useSpecReviewSessionValue(
    session,
    (s) => s.newerDismissedAt,
  );
  const pendingVerdict = useSpecReviewSessionValue(
    session,
    (s) => s.pending?.verdict ?? null,
  );
  // The compare toggle's "off" position: a reading stance for this session,
  // which is why it stays out of the URL. A link that pins a baseline still
  // wins over it, so shared diff links open as their sender saw them (T-192).
  const [compareOff, setCompareOff] = useState(false);
  // …and the presentation picked while off, for the same reason: the URL
  // spells out comparisons only, so this quadrant needs its own home (T-200).
  const [offView, setOffView] = useState<SpecView>("rendered");
  const [wrap, setWrap] = useState(readDiffWrap);
  const [fold, setFold] = useState(readSpecFold);
  const [filesOpen, setFilesOpen] = useState(false);
  const contentRef = useRef<HTMLElement>(null);
  const rowBRef = useRef<HTMLDivElement>(null);

  const { baseline, view: urlView } = specMode(search, version, compareOff);
  const comparing = baseline !== null;
  const view = urlView ?? offView;
  /** Two versions side by side… */
  const sourceDiff = comparing && view === "source";
  /** …against one version's markdown, whole (T-200). */
  const fullSource = !comparing && view === "source";

  // Whatever the baseline came from — the menu, a link, or the automatic
  // previous version — turning comparing back on returns to it.
  const lastBaselineRef = useRef<number | null>(null);
  useEffect(() => {
    if (baseline !== null) lastBaselineRef.current = baseline;
  }, [baseline]);

  const messageOf = (n: number | null) =>
    n === null
      ? null
      : (spec.versions.find((v) => v.number === n)?.message ?? null);
  // The two triggers are sized against each other, which no CSS can express.
  // `wide` too: crossing lg puts row B in a new element.
  useLinkedTriggerWidths(rowBRef, [
    wide,
    version,
    baseline,
    messageOf(version),
    messageOf(baseline),
  ]);

  // The sticky stack: shell header, then this page's toolbar. Both heights
  // are runtime values — the header grows a nav row below sm, the toolbar
  // wraps to two lines when its buttons no longer fit (T-178).
  const toolbarRef = useRef<HTMLDivElement>(null);
  const headerHeight = useHeaderHeight();
  const toolbarHeight = useElementHeight(
    () => toolbarRef.current,
    TOOLBAR_FALLBACK_HEIGHT,
  );
  const stickyTop = headerHeight + toolbarHeight;

  // Below lg only the toolbar's first row is sticky (T-593). `collapsed`:
  // some of the controls after it have slid under it. `controlsPinned`: the
  // reader asked for them back.
  const controlsRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const controlsId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const [controlsPinned, setControlsPinned] = useState(false);
  useEffect(() => {
    if (wide) return;
    const measure = () => {
      const bar = toolbarRef.current;
      const controls = controlsRef.current;
      const layout = layoutRef.current;
      if (bar === null || controls === null || layout === null) return;
      // Read off what follows the controls, not off the controls: pinned,
      // they sit wherever sticky puts them, while the space they hold in the
      // flow keeps moving with the page.
      const gap = Number.parseFloat(getComputedStyle(controls).marginBottom);
      const naturalTop =
        layout.getBoundingClientRect().top -
        (Number.isFinite(gap) ? gap : 0) -
        controls.getBoundingClientRect().height;
      // A pixel of slack: at rest the two edges coincide, in fractions.
      setCollapsed(naturalTop < bar.getBoundingClientRect().bottom - 1);
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    // The row also moves with no scroll at all, when the header settles in or
    // out after the finger lifts (T-594).
    window.addEventListener(VIEWPORT_CHROME_EVENT, measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      window.removeEventListener(VIEWPORT_CHROME_EVENT, measure);
    };
  }, [wide]);
  // Back at the top the controls are in view anyway, and a pin left set would
  // spring them out again on the next scroll down.
  useEffect(() => {
    if (!collapsed) setControlsPinned(false);
  }, [collapsed]);

  // Kept apart from `stickyTop`, which serves CSS offsets that want the
  // toolbar's own edge rather than a strip to land things in (T-299).
  const composerRef = useRef<HTMLDivElement>(null);
  // The shell's header first: the insets count only what they are given.
  const header = useShellHeader();
  useScrollInsets({
    top: controlsPinned
      ? [header, toolbarRef, controlsRef]
      : [header, toolbarRef],
    bottom: [composerRef],
  });

  const issue = useQuery(issueQuery(slug, issueNumber));
  const navigate = useNavigate();

  /** Every anchor gesture — selection, line drag, "Comment file". */
  const stage = (next: ComposerStaging) => session.retarget(next);
  const editDraft = useCallback(
    (draft: SpecReviewDraft) => session.editDraft(draft),
    [session],
  );
  const editingDraft = drafts.drafts.find((d) => d.id === staging?.draftId);

  // The source diff stacks every differing file at once, so the rail marks a
  // file only once the reader has actually asked for one.
  const selectedPath = sourceDiff
    ? search.file
    : (search.file ?? files.data.files[0]?.path);
  const selected = files.data.files.find((f) => f.path === selectedPath);
  const params = { slug, number: String(issueNumber) };

  const fileSearch = (path: string): SpecSearch =>
    specSearchFor({ file: path, version, baseline, view });
  const baselineSearch = (next: number | null): SpecSearch =>
    specSearchFor({
      file: search.file,
      version,
      baseline: next,
      view,
    });
  /** Only ever called while comparing: off has no URL to write. */
  const viewSearch = (next: SpecView): SpecSearch =>
    specSearchFor({
      file: search.file,
      version,
      baseline,
      view: next,
    });
  /**
   * The one way in and out of comparing (T-200). Off is session state, so
   * only the way in writes a baseline to the URL; both carry the current
   * presentation across, which is what makes off↔on symmetric on either
   * side of the rendered/source switch.
   */
  const toggleComparing = () => {
    if (comparing) {
      setOffView(view);
      setCompareOff(true);
      void navigate({
        to: "/projects/$slug/issues/$number/spec",
        params,
        // A file only the baseline had has nowhere to land once the baseline
        // is gone; carrying it across would strand the reader on "File not
        // found" with no way back (T-203).
        search: specSearchFor({
          file: selected === undefined ? undefined : search.file,
          version,
          baseline: null,
          view,
        }),
        state: returnState,
      });
      return;
    }
    const last = lastBaselineRef.current;
    const next = last !== null && last < version ? last : version - 1;
    setCompareOff(false);
    void navigate({
      to: "/projects/$slug/issues/$number/spec",
      params,
      search: baselineSearch(next),
      state: returnState,
    });
  };

  const versionSearch = (target: number): SpecSearch => {
    // A baseline the reader pinned survives the switch as long as it still
    // sits behind the version being opened; otherwise the previous version
    // takes over, which is what the automatic posture would have picked.
    const pinned = search.compare;
    const next =
      !comparing || target <= 1
        ? null
        : pinned !== undefined && pinned < target
          ? pinned
          : target - 1;
    return specSearchFor({
      file: search.file,
      version: target,
      baseline: next,
      view,
    });
  };

  // Re-review aid: highlight what changed since the baseline. The same
  // snapshot answers the file list's diffstat and the new-file detection
  // (T-61), and in source mode it is the diff's left-hand side — one query
  // whichever way the comparison is drawn.
  const renderedCompare = comparing && view === "rendered";
  const baselineQuery = useQuery({
    ...specFilesQuery(slug, issueNumber, baseline ?? 0),
    enabled: comparing,
  });
  const baselineFiles = comparing ? baselineQuery.data : undefined;

  // Every file of the two versions, classified — computed here as well as in
  // `SpecDiff` so the rail and its ↑↓ cannot disagree with what is on screen.
  const entries = useMemo(() => {
    if (!baselineFiles) return [];
    return diffEntries(baselineFiles.files, files.data.files);
  }, [baselineFiles, files.data.files]);
  const differing = useMemo(() => entries.filter(isDifference), [entries]);
  const renamedFrom = useMemo(
    () =>
      new Map(
        entries.flatMap((entry) =>
          entry.from === undefined ? [] : [[entry.path, entry.from] as const],
        ),
      ),
    [entries],
  );

  // A file with no baseline counterpart is brand new: highlighting every
  // block tells the reviewer nothing (T-61) — render it normally and say
  // "new file" instead.
  const isNewFile =
    baselineFiles !== undefined &&
    selected !== undefined &&
    !baselineFiles.files.some((f) => f.path === selected.path);
  const renamedSource =
    selected === undefined ? undefined : renamedFrom.get(selected.path);
  // The baseline body drives BOTH aids: line ranges for the block-level
  // wash and the ↑↓ nav, and the word-level diff inside those blocks (T-142).
  // A renamed file takes it from the path it moved from, or every block of it
  // would wash up as new (T-203).
  const baselineBody = useMemo(() => {
    if (!renderedCompare || selected === undefined || !baselineFiles) {
      return undefined;
    }
    const source = renamedFrom.get(selected.path) ?? selected.path;
    return baselineFiles.files.find((f) => f.path === source)?.body;
  }, [renderedCompare, selected, baselineFiles, renamedFrom]);
  const changedRanges = useMemo(() => {
    if (baselineBody === undefined || selected === undefined) return [];
    return changedLineRanges(baselineBody, selected.body);
  }, [baselineBody, selected]);
  const compareLabels = useMemo(
    () =>
      baseline === null
        ? undefined
        : { before: `v${baseline}`, after: `v${version}` },
    [baseline, version],
  );

  // Files of the viewed version that differ from the baseline (new or
  // modified), in sidebar order — the rail the change navigation rides
  // across file boundaries (T-61).
  const changedFiles = useMemo(() => {
    if (!baselineFiles) return [];
    const before = new Map(baselineFiles.files.map((f) => [f.path, f.body]));
    return files.data.files
      .filter((f) => before.get(f.path) !== f.body)
      .map((f) => f.path);
  }, [baselineFiles, files.data.files]);

  // Files the baseline had and this version does not — a path the rename
  // pairing claimed is not one of them. The rendered view has no way to draw
  // a deletion, so the rail carries these to a notice that hands the reader
  // over to the source diff (T-192).
  const removedFiles = useMemo(
    () =>
      entries.filter((e) => e.kind === "removed").map((entry) => entry.path),
    [entries],
  );

  // The rail is the same element in every state; only its contents change.
  // The source diff follows the stack, file for file and in its order — the
  // stack holds every file now, so nothing is missing from either (T-203).
  const railEntries = useMemo(() => {
    if (sourceDiff) {
      return entries.map((entry) => ({
        path: entry.path,
        removed: entry.kind === "removed",
        from: entry.from,
      }));
    }
    return [
      ...files.data.files.map((f) => ({
        path: f.path,
        removed: false,
        from: renamedFrom.get(f.path),
      })),
      ...removedFiles.map((path) => ({
        path,
        removed: true,
        from: undefined,
      })),
    ];
  }, [sourceDiff, files.data.files, entries, removedFiles, renamedFrom]);

  // Diffstat beside every rail row, same visuals as the T-59 version card.
  const sidebarStats = useMemo(() => {
    if (!baselineFiles) return new Map<string, SpecFileStat>();
    const before = new Map(baselineFiles.files.map((f) => [f.path, f.body]));
    const after = new Map(files.data.files.map((f) => [f.path, f.body]));
    const stats = computeVersionStats(
      {
        added: files.data.files
          .filter((f) => !before.has(f.path))
          .map((f) => f.path),
        changed: files.data.files
          .filter((f) => {
            const old = before.get(f.path);
            return old !== undefined && old !== f.body;
          })
          .map((f) => f.path),
        removed: [...before.keys()].filter((path) => !after.has(path)),
      },
      before,
      after,
      diffLines,
    );
    return new Map(stats.map((s) => [s.path, s]));
  }, [baselineFiles, files.data.files]);

  // Held like every other landing (T-527). Native scroll anchoring already
  // keeps the stop here in Chromium; the hold is for engines without it.
  const keepHold = useOwnHold();
  const flashTo = (
    target: HTMLElement,
    mode: RevealMode = "auto",
    highlight = true,
  ) => {
    revealBlock(target, { mode, behavior: "smooth", flash: highlight });
    keepHold(holdRevealed(target, document.body, mode, "smooth"));
  };

  /**
   * False when this file has no further change that way, which is what hands
   * the step over to `jumpChange` and its file boundaries.
   */
  const jumpWithin = (direction: 1 | -1): boolean => {
    const root = contentRef.current;
    if (!root) return false;
    const els = stopsIn(root, CHANGED_SELECTOR);
    if (els.length === 0) return false;
    const target = els[stepIndex(stopsFor(els, false), direction)];
    if (!target) return false;
    flashTo(target);
    return true;
  };

  // Set before a cross-file hop; consumed once the new file's changed
  // blocks are stamped, landing on its first (next) or last (prev) change.
  const pendingJumpRef = useRef<1 | -1 | null>(null);
  const jumpChange = (direction: 1 | -1) => {
    if (jumpWithin(direction)) return;
    if (selectedPath === undefined || changedFiles.length === 0) return;
    const position = changedFiles.indexOf(selectedPath);
    const nextPath =
      position === -1
        ? direction === 1
          ? changedFiles[0]
          : changedFiles.at(-1)
        : changedFiles[position + direction];
    if (nextPath === undefined || nextPath === selectedPath) return;
    pendingJumpRef.current = direction;
    void navigate({
      to: "/projects/$slug/issues/$number/spec",
      params,
      search: fileSearch(nextPath),
      state: returnState,
    });
  };

  /** The source half of ↑↓ (T-190 §5): whole file diffs, no file boundaries. */
  const jumpFileDiff = (direction: 1 | -1) => {
    const root = contentRef.current;
    if (!root) return;
    const els = stopsIn(root, FILE_DIFF_SELECTOR);
    if (els.length === 0) return;
    const target = els[stepIndex(stopsFor(els, true), direction)];
    if (!target) return;
    flashTo(target, "start");
  };

  /**
   * ↑↓ never leave the toolbar (T-190) — only what they step over, and
   * whether there is anything to step over, changes with the state.
   */
  const changeNav = ((): { unit: string; reason?: string } => {
    if (sourceDiff) {
      if (differing.length > 1) return { unit: "file diff" };
      return {
        unit: "file diff",
        reason:
          differing.length === 1
            ? "Only one file differs between these versions"
            : `Nothing changed since v${baseline}`,
      };
    }
    if (version === 1) {
      return {
        unit: "change",
        reason: "v1 is the first version — nothing has changed yet",
      };
    }
    if (!comparing) {
      return {
        unit: "change",
        reason: "Turn comparing on to step through what changed",
      };
    }
    if (changedFiles.length === 0) {
      return { unit: "change", reason: `Nothing changed since v${baseline}` };
    }
    // A file with no highlighted block of its own — brand new in this
    // version, or untouched by it — steps across file boundaries instead,
    // which is what `jumpChange` falls back to anyway (T-190 §4).
    return { unit: changedRanges.length === 0 ? "changed file" : "change" };
  })();

  // What a step needs is rebuilt on every render; the listener reads it
  // through a ref rather than being torn down and re-attached each time.
  const navRef = useRef({ disabled: true, step: (_direction: 1 | -1) => {} });
  useEffect(() => {
    navRef.current = {
      disabled: changeNav.reason !== undefined,
      step: (direction) =>
        sourceDiff ? jumpFileDiff(direction) : jumpChange(direction),
    };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // `event.key` is "N" for shift+n, so the capitals miss on their own.
      const direction = event.key === "n" ? 1 : event.key === "p" ? -1 : null;
      if (direction === null) return;
      if (navRef.current.disabled) return;
      if (!acceptsShortcut(event)) return;
      event.preventDefault();
      navRef.current.step(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onlySourceChanged =
    changedRanges.length === 0 &&
    selected !== undefined &&
    baselineBody !== undefined &&
    baselineBody !== selected.body;
  /**
   * The display slot's rendered half is `fold`, and it is the one control of
   * the three that can be refused: a file with nothing marked would fold into
   * a single placeholder over the document the reader came to read.
   *
   * The rail beside such a file still reads `+3/−3`, counted in bytes, and
   * says nothing about where they went, so the source-only case names itself:
   * otherwise the reader takes the unmarked page for a fault (T-383).
   */
  const foldReason = !comparing
    ? "Turn comparing on to fold unchanged blocks"
    : selected === undefined
      ? `This file is not part of v${version}`
      : changedRanges.length === 0
        ? onlySourceChanged
          ? `Only the source changed in this file since v${baseline} — see the source diff`
          : `Nothing changed in this file since v${baseline}`
        : undefined;
  const foldUnchanged =
    renderedCompare && !isNewFile && foldReason === undefined && fold;
  /** …and `wrap` is the source half; the new-file note outranks both. */
  const showsFold = view === "rendered" && !(renderedCompare && isNewFile);

  const compareReason =
    version === 1
      ? `v${version} has no earlier version to compare against`
      : undefined;

  const commentFileReason = sourceDiff
    ? "Drag across the diff's line numbers to comment on a range"
    : selected === undefined
      ? `This file is not part of v${version}`
      : undefined;
  // Ahead of the cached current version is the cache lagging behind a push,
  // not an old version.
  const isCurrent = version >= spec.current_version;
  const finishReviewReason = isCurrent
    ? undefined
    : "Only the current version can be reviewed";

  /**
   * The counter beside ↑↓, measured the way they measure. The total comes off
   * the DOM every time rather than off `changedRanges`: one range can span
   * several blocks, the inner-first rule leaves ancestors unmarked, and
   * `.spec-ins-block` never passes through ranges at all — so any count
   * derived from the ranges would drift from what the arrows actually stop on.
   */
  // `stickyTop` is read back through `scroll-padding` rather than passed in,
  // but it is still what moves the strip the count is taken against — and the
  // sticky stack can grow a row with no window resize to notice it by.
  // biome-ignore lint/correctness/useExhaustiveDependencies: stickyTop above
  const measurePosition = useCallback((): ChangePosition | null => {
    if (changeNav.reason !== undefined) return null;
    // With no marked block of its own, this file's ↑↓ step over files, and
    // the position is the file's place among the changed ones.
    if (!sourceDiff && changedRanges.length === 0) {
      const total = changedFiles.length;
      if (total === 0) return null;
      const at =
        selectedPath === undefined ? -1 : changedFiles.indexOf(selectedPath);
      return { index: at + 1, total };
    }
    const root = contentRef.current;
    if (root === null) return null;
    const els = stopsIn(
      root,
      sourceDiff ? FILE_DIFF_SELECTOR : CHANGED_SELECTOR,
    );
    if (els.length === 0) return null;
    return {
      index: currentIndex(stopsFor(els, sourceDiff)),
      total: els.length,
    };
  }, [
    changeNav.reason,
    sourceDiff,
    changedRanges,
    changedFiles,
    selectedPath,
    stickyTop,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: changedRanges signals that the new file's highlights are stamped
  useEffect(() => {
    const direction = pendingJumpRef.current;
    if (direction === null) return;
    pendingJumpRef.current = null;
    const root = contentRef.current;
    if (!root) return;
    const els = stopsIn(root, CHANGED_SELECTOR);
    const target = direction === 1 ? els[0] : els[els.length - 1];
    if (target) flashTo(target);
    // A file with no highlighted blocks (e.g. brand new) starts at the top.
    else flashTo(root, "start", false);
  }, [selectedPath, changedRanges]);

  const queryClient = useQueryClient();
  const resolve = useMutation({
    mutationFn: (vars: Target) =>
      api.resolveSpecComments(vars.slug, vars.issueNumber, [vars.commentId]),
    onSuccess: (_result, vars) => {
      for (const key of [
        ["spec", vars.slug, vars.issueNumber],
        ["timeline", vars.slug, vars.issueNumber],
        ["issue", vars.slug, vars.issueNumber],
        ["issues", vars.slug],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: (error) => toast.error(error.message),
  });

  // Stable, because the document and every chip on it are memoised against
  // them: a fresh closure per render re-renders the lot (T-601).
  const stageRange = useCallback(
    (range: AnchorRange) => {
      if (selected === undefined) return;
      session.retarget({
        path: selected.path,
        version,
        lineStart: range.lineStart,
        lineEnd: range.lineEnd,
        colStart: range.colStart,
        colEnd: range.colEnd,
        quote: quoteOf(
          selected.body,
          range.lineStart,
          range.lineEnd,
          range.colStart,
          range.colEnd,
        ),
      });
    },
    [session, selected, version],
  );
  const { mutate: resolveMutate } = resolve;
  const resolveComment = useCallback(
    (commentId: number) => resolveMutate({ slug, issueNumber, commentId }),
    [resolveMutate, slug, issueNumber],
  );

  // Drafts staged on an older version follow the text onto the current one,
  // as their comments will once submitted. An older version on screen shows
  // only its own: what it would be reviewed against is not on screen.
  const draftVersions = isCurrent
    ? [
        ...new Set(
          drafts.drafts
            .map((draft) => draft.anchor.version)
            .filter((v) => v !== version),
        ),
      ].sort((a, b) => a - b)
    : [];
  const draftVersionFiles = useQueries({
    queries: draftVersions.map((v) => specFilesQuery(slug, issueNumber, v)),
  });
  const draftFilesKey = draftVersionFiles
    .map((query) => query.dataUpdatedAt || (query.isError ? -1 : 0))
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `draftFilesKey` stands for the query results, whose array is new on every render.
  const placements = useMemo(() => {
    const viewedFiles = new Map(
      files.data.files.map((file) => [file.path, file.body]),
    );
    const anchorFiles = new Map<number, ReadonlyMap<string, string>>();
    draftVersions.forEach((v, index) => {
      const query = draftVersionFiles[index];
      if (query?.data !== undefined) {
        anchorFiles.set(
          v,
          new Map(query.data.files.map((file) => [file.path, file.body])),
        );
      } else if (query?.isError) {
        // Nothing to carry it across with, so it has no place here.
        anchorFiles.set(v, new Map());
      }
    });
    const placements = new Map<string, DraftPlacement>();
    for (const draft of drafts.drafts) {
      if (!isCurrent && draft.anchor.version !== version) continue;
      placements.set(
        draft.id,
        placeDraft(
          draft,
          version,
          viewedFiles,
          anchorFiles.get(draft.anchor.version),
        ),
      );
    }
    return placements;
  }, [files.data, drafts.drafts, version, isCurrent, draftFilesKey]);
  const outdatedDraftIds = useMemo(
    () =>
      new Set(
        [...placements]
          .filter(([, placement]) => placement.kind === "unplaced")
          .map(([id]) => id),
      ),
    [placements],
  );

  // Comments that can hang inline on the viewed version of the selected
  // file; everything else (outdated, anchored to another version while an
  // old one is viewed) lands in the flat list below the document.
  const { displayed, unplaced, fileLevel } = useMemo(() => {
    const displayed: DisplayedAnnotation[] = [];
    const unplaced: SpecCommentItem[] = [];
    const fileLevel: SpecCommentItem[] = [];
    for (const item of comments.data.items) {
      if (item.anchor.path !== selectedPath) continue;
      if (item.anchor.line_start === null || item.anchor.line_end === null) {
        // File-level comments (T-61) sit above the document, not on a block.
        fileLevel.push(item);
      } else if (item.anchor.version === version) {
        displayed.push({
          key: `c${item.comment_id}`,
          kind: "comment",
          item,
          start: item.anchor.line_start,
          end: item.anchor.line_end,
          colStart: item.anchor.col_start,
          colEnd: item.anchor.col_end,
        });
      } else if (
        version === comments.data.current_version &&
        !item.outdated &&
        item.current_line_start !== null &&
        item.current_line_end !== null
      ) {
        displayed.push({
          key: `c${item.comment_id}`,
          kind: "comment",
          item,
          start: item.current_line_start,
          end: item.current_line_end,
          // A successful remap means the anchored lines read the same, so
          // the stored columns still cut them correctly (T-142) — there is
          // no separate current_col_* to carry.
          colStart: item.anchor.col_start,
          colEnd: item.anchor.col_end,
        });
      } else {
        unplaced.push(item);
      }
    }
    for (const draft of drafts.drafts) {
      if (draft.anchor.path !== selectedPath) continue;
      const placement = placements.get(draft.id);
      // File-level drafts render in the file-level strip below.
      if (placement?.kind !== "line") continue;
      displayed.push({
        key: draft.id,
        kind: "draft",
        draft,
        start: placement.start,
        end: placement.end,
        // Moved only when the lines read the same, so the columns still cut
        // them where they did.
        colStart: draft.anchor.col_start,
        colEnd: draft.anchor.col_end,
      });
    }
    return { displayed, unplaced, fileLevel };
  }, [comments.data, drafts.drafts, placements, selectedPath, version]);

  const draftsPlacedAs = (kind: DraftPlacement["kind"]) =>
    drafts.drafts.filter(
      (d) =>
        d.anchor.path === selectedPath && placements.get(d.id)?.kind === kind,
    );
  const fileLevelDrafts = draftsPlacedAs("file");
  const unplacedDrafts = draftsPlacedAs("unplaced");

  const unresolvedByPath = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of comments.data.items) {
      if (item.resolved !== null) continue;
      counts.set(item.anchor.path, (counts.get(item.anchor.path) ?? 0) + 1);
    }
    return counts;
  }, [comments.data]);

  const backControl = mergedBack ? (
    <SpecIssueReturnLink
      slug={slug}
      number={issueNumber}
      slot="back"
      floating={backFloats}
    />
  ) : (
    toolbarCarriesBack && (
      <SpecReturnLink
        slug={slug}
        number={issueNumber}
        slot="back"
        scale="compact"
        floating={backFloats}
      />
    )
  );
  /* The row's one shrinkable item, and it must remain the only one:
     shrink-only (the flex default), not flex-1, so a short title lets the
     badge sit right beside it rather than stranding it — a grown title eats
     the free space the elastic gap is there to hold.

     Shown at every width since T-407 moved the ref off the back control:
     hidden below lg, nothing on a narrow screen would say which card this spec
     belongs to. It truncates there instead, and the clip is on this box as
     well as on the title inside it — `min-w-0` lets the box shrink past its
     own minimum, and at 360px what it shrinks past is the ref, which would
     otherwise spill across the row rather than be cut. */
  const identity = (
    <CompactIssueIdentity
      slug={slug}
      number={issueNumber}
      title={issue.data && issueTitleText(issue.data)}
      untitled={issue.data?.title === ""}
      slot="title"
      className="truncate"
      omitRef={mergedBack}
    />
  );
  // The status is the current version's. Beside an older one it would read
  // as that version's own, so there is none, and the toast below says the
  // version is not the latest.
  const reviewStatus = isCurrent ? (
    <ToolbarSlot name="review-status">
      <SpecStatusBadge status={spec.review_status} />
    </ToolbarSlot>
  ) : null;
  const newerSearch = versionSearch(spec.current_version);
  const newerInfo = spec.versions.find(
    (v) => v.number === spec.current_version,
  );
  // Held back while the review dialog or the composer is open: the dialog
  // links the newer version itself, and on a phone the toast would sit on
  // the composer.
  useNewerVersionToast({
    open:
      !isCurrent &&
      newerInfo !== undefined &&
      !finishOpen &&
      staging === null &&
      newerDismissedAt !== spec.current_version,
    current: spec.current_version,
    contentKey: JSON.stringify(newerSearch),
    content: (close) =>
      newerInfo && (
        <NewerVersionCard
          version={newerInfo}
          onClose={close}
          action={
            <Button size="sm" asChild>
              <Link
                to="/projects/$slug/issues/$number/spec"
                params={params}
                search={newerSearch}
                state={returnState}
              >
                Open <VersionNumber version={spec.current_version} />
                <ArrowRightIcon data-icon="inline-end" aria-hidden />
              </Link>
            </Button>
          }
        />
      ),
    onReaderDismiss: session.setNewerDismissedAt,
  });
  // The same destination, offered where a push lands on an open review.
  const newerVersionLink = isCurrent ? null : (
    <Link
      to="/projects/$slug/issues/$number/spec"
      params={params}
      search={newerSearch}
      state={returnState}
      className="font-medium text-foreground underline underline-offset-2"
    >
      Review v{spec.current_version}
      <span aria-hidden> →</span>
    </Link>
  );
  /* Below lg the file rail is gone from the flow; this is where it went. In
     source mode it lists the files that differ, and its links carry the
     baseline so they land on that file's diff. */
  const filesControl = (
    <Popover open={filesOpen} onOpenChange={setFilesOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          data-toolbar-slot="files"
        >
          <span className="tabular-nums">Files ({railEntries.length})</span>
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[55vh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto"
      >
        <SpecFileList
          entries={railEntries}
          selectedPath={selectedPath}
          params={params}
          searchFor={fileSearch}
          unresolvedByPath={unresolvedByPath}
          sidebarStats={sidebarStats}
          onNavigate={() => setFilesOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
  const commentFile = (
    <ToolbarSlot name="comment-file" title={commentFileReason}>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        disabled={commentFileReason !== undefined}
        aria-label={
          commentFileReason === undefined
            ? "Comment file"
            : `Comment file — ${commentFileReason}`
        }
        onClick={() => {
          if (selected === undefined) return;
          stage({
            path: selected.path,
            version,
            lineStart: null,
            lineEnd: null,
            colStart: null,
            colEnd: null,
            quote: "",
          });
        }}
      >
        Comment file
      </Button>
    </ToolbarSlot>
  );
  const finishLabel =
    drafts.drafts.length > 0
      ? `Finish review (${drafts.drafts.length} staged)`
      : "Finish review";
  const finishReview = (
    <ToolbarSlot name="finish-review" title={finishReviewReason}>
      <Button
        size="sm"
        className="shrink-0"
        disabled={finishReviewReason !== undefined}
        aria-label={
          finishReviewReason === undefined
            ? finishLabel
            : `${finishLabel} — ${finishReviewReason}`
        }
        onClick={() => session.setFinishOpen(true)}
      >
        Finish review
        {/* T-190 reserved this box so staging the first draft would not
            widen the button — at the cost of 24px of hollow beside
            `Finish review` on every page with no drafts, which is every
            page most of the time. T-200 takes the one-off shift. */}
        {drafts.drafts.length > 0 && (
          <span
            aria-hidden
            className="inline-flex min-w-6 justify-center rounded-full bg-primary-foreground/20 px-1 tabular-nums"
          >
            {drafts.drafts.length}
          </span>
        )}
      </Button>
    </ToolbarSlot>
  );
  const viewToggle = (
    <ToolbarSlot name="view-toggle">
      <SpecViewToggle
        slug={slug}
        issueNumber={issueNumber}
        view={view}
        {...(comparing ? { searchFor: viewSearch } : { onSelect: setOffView })}
      />
    </ToolbarSlot>
  );
  /* shrink, not shrink-0: the message span's capped max-width is what a long
     push message truncates against, and this is what lets that happen rather
     than push the right-anchored cluster off the row. */
  const versionPicker = (
    <ToolbarSlot name="version" className="min-w-0 shrink">
      <SpecVersionPicker
        slug={slug}
        issueNumber={issueNumber}
        versions={spec.versions}
        version={version}
        searchFor={versionSearch}
      />
    </ToolbarSlot>
  );
  const compareToggle = (
    <ToolbarSlot name="compare" title={compareReason}>
      <SpecCompareToggle
        comparing={comparing}
        baseline={baseline}
        disabledReason={compareReason}
        onToggle={toggleComparing}
      />
    </ToolbarSlot>
  );
  const baselinePicker = baseline !== null && (
    <ToolbarSlot name="baseline" className="min-w-0 shrink">
      <SpecBaselinePicker
        slug={slug}
        issueNumber={issueNumber}
        versions={spec.versions}
        version={version}
        baseline={baseline}
        searchFor={baselineSearch}
      />
    </ToolbarSlot>
  );
  const displayToggle = (
    <ToolbarSlot
      name="display-toggle"
      title={showsFold ? foldReason : undefined}
    >
      {renderedCompare && isNewFile ? (
        // Nothing is highlighted on a file the baseline never had, and
        // saying why beats leaving the reader to wonder. A renamed one
        // does have a baseline — under its old name (T-203).
        <span
          className={cn(DISPLAY_SLOT, DISPLAY_SLOT_ON)}
          title={
            renamedSource === undefined
              ? `This file does not exist in v${baseline}`
              : `In v${baseline} this file was ${renamedSource}`
          }
        >
          {renamedSource === undefined
            ? `new in v${version}`
            : `renamed from ${renamedSource}`}
        </span>
      ) : showsFold ? (
        <button
          type="button"
          aria-pressed={fold}
          disabled={foldReason !== undefined}
          aria-label={
            foldReason === undefined
              ? "fold unchanged blocks"
              : `fold — ${foldReason}`
          }
          onClick={() => {
            setFold(!fold);
            writeSpecFold(!fold);
          }}
          className={cn(
            DISPLAY_SLOT,
            foldReason === undefined
              ? cn("cursor-pointer", fold ? DISPLAY_SLOT_ON : DISPLAY_SLOT_OFF)
              : DISPLAY_SLOT_DISABLED,
          )}
          title={
            foldReason !== undefined
              ? undefined
              : fold
                ? "Show every block again"
                : "Fold the blocks that did not change"
          }
        >
          <FoldVerticalIcon className="size-3.5" />
          fold
        </button>
      ) : (
        <button
          type="button"
          aria-pressed={wrap}
          aria-label="wrap long lines"
          onClick={() => {
            setWrap(!wrap);
            writeDiffWrap(!wrap);
          }}
          className={cn(
            DISPLAY_SLOT,
            "cursor-pointer",
            wrap ? DISPLAY_SLOT_ON : DISPLAY_SLOT_OFF,
          )}
          title="Wrap long lines instead of scrolling horizontally"
        >
          <WrapTextIcon className="size-3.5" />
          wrap
        </button>
      )}
    </ToolbarSlot>
  );
  /* One wrapping unit: two more controls landed in this row, and a narrow
     viewport was breaking the pair apart, stranding ↓ on a line of its own. */
  const changeNavigation = (
    <span className="inline-flex shrink-0 items-center gap-2">
      <ToolbarSlot name="prev-change" title={changeNav.reason}>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={changeNav.reason !== undefined}
          aria-label={
            changeNav.reason === undefined
              ? `previous ${changeNav.unit}`
              : `previous ${changeNav.unit} — ${changeNav.reason}`
          }
          aria-keyshortcuts="p"
          // A disabled button fires no pointer events, so the reason on
          // the slot around it is what shows through in that state.
          title={
            changeNav.reason === undefined
              ? `previous ${changeNav.unit} (p)`
              : undefined
          }
          onClick={() => (sourceDiff ? jumpFileDiff(-1) : jumpChange(-1))}
        >
          <ArrowUpIcon className="size-4" />
        </Button>
      </ToolbarSlot>
      <ChangeCount
        measure={measurePosition}
        contentRef={contentRef}
        fold={fold}
        unit={changeNav.unit}
        reason={changeNav.reason}
      />
      <ToolbarSlot name="next-change" title={changeNav.reason}>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={changeNav.reason !== undefined}
          aria-label={
            changeNav.reason === undefined
              ? `next ${changeNav.unit}`
              : `next ${changeNav.unit} — ${changeNav.reason}`
          }
          aria-keyshortcuts="n"
          title={
            changeNav.reason === undefined
              ? `next ${changeNav.unit} (n)`
              : undefined
          }
          onClick={() => (sourceDiff ? jumpFileDiff(1) : jumpChange(1))}
        >
          <ArrowDownIcon className="size-4" />
        </Button>
      </ToolbarSlot>
    </span>
  );

  return (
    <div className="space-y-4">
      {/* Sticky rather than in-flow: version switching, the change toggles
          and Finish review are all mid-read actions, and a document long
          enough to need them is long enough to have scrolled them away
          (T-178). Same surface as the issue page's floating title bar.

          One element in both layouts, so the height observers measuring it
          keep their target across the lg boundary. Below lg it holds a
          single row and the rest of the controls follow it in flow — five
          wrapped rows pinned there took 205 of a phone's 844px (T-593). */}
      <div
        ref={toolbarRef}
        data-header-follow=""
        style={{ top: belowHeader(headerHeight) }}
        className={cn(
          "sticky z-30 -mx-2 border-b bg-background/95 px-2 py-2 backdrop-blur",
          wide
            ? "space-y-1.5"
            : // Against `space-y-4`, whose margin would open a gap between
              // this row and the controls that continue it. The border only
              // shows once something has slid under the row: before that it
              // would cut the toolbar in two.
              cn(
                "mb-0",
                !(collapsed && !controlsPinned) && "border-transparent",
              ),
        )}
      >
        {wide ? (
          <>
            {/* Row A — who and what, then the actions. The row's one elastic
                gap sits after the review badge, so the title truncates
                instead of pushing the action cluster around: nothing to the
                right of the gap moves, in any state (T-190).

                No wrapping is what lets the truncation T-190 asked for
                actually happen: line breaking runs before flex shrinking and
                measures each item unshrunk, so a title wide enough to need an
                ellipsis pushed Finish review onto a second line instead — the
                row "fit" by wrapping, which left the title nothing to shrink
                for (T-206). */}
            {/* `relative` so the gutter arrow measures from the text column
                (T-470). The toolbar around this row would be the containing
                block otherwise — `backdrop-blur` makes one of it — and it is
                `-mx-2`, which put the arrow 8px further out here than on the
                issue page for the same `mr-2`. */}
            <div className="relative flex items-center gap-2">
              {backControl}
              {identity}
              {reviewStatus}
              <span className="ml-auto" />
              {commentFile}
              {finishReview}
            </div>

            {/* Row B — how the document is drawn, then what is being read
                against what. The presentation switch, the version range and
                the compare toggle sit left of the row's one elastic gap, each
                sized to its own content; the display slot and ↑↓ are anchored
                right (T-192, reordered by T-200). */}
            <div ref={rowBRef} className="flex flex-wrap items-center gap-2">
              {viewToggle}
              {versionPicker}
              {compareToggle}
              {baselinePicker}
              <span className="ml-auto" />
              {displayToggle}
              {changeNavigation}
            </div>
          </>
        ) : (
          // What a reader reaches for mid-read: which card, the next change,
          // and the way out. No wrapping, so the identity is what gives.
          <div className="relative flex items-center gap-2">
            {backControl}
            {identity}
            <span className="ml-auto" />
            {changeNavigation}
            {/* Rendered at the top of the page too, disabled, so ↑↓ do not
                step sideways the moment the reader starts scrolling (T-190). */}
            <Button
              size="icon-sm"
              variant="ghost"
              className="shrink-0"
              data-toolbar-slot="more-controls"
              disabled={!collapsed}
              aria-expanded={controlsPinned}
              aria-controls={controlsId}
              aria-label={
                controlsPinned
                  ? "Hide toolbar controls"
                  : "Show toolbar controls"
              }
              onClick={() => setControlsPinned(!controlsPinned)}
            >
              {controlsPinned ? (
                <ChevronUpIcon className="size-4" />
              ) : (
                <ChevronDownIcon className="size-4" />
              )}
            </Button>
            {finishReview}
          </div>
        )}
      </div>
      {!wide && (
        // Scrolls away under the row above, unless the reader asks for it
        // back — and then it pins right beneath that row, out of the flow it
        // already holds a place in, so nothing below it moves.
        <div
          id={controlsId}
          ref={controlsRef}
          data-header-follow=""
          style={controlsPinned ? { top: belowHeader(stickyTop) } : {}}
          className={cn(
            "-mx-2 space-y-1.5 border-b px-2 pb-2",
            controlsPinned && "sticky z-30 bg-background/95 backdrop-blur",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            {reviewStatus}
            <span className="ml-auto" />
            {filesControl}
            {commentFile}
          </div>
          <div ref={rowBRef} className="flex flex-wrap items-center gap-2">
            {viewToggle}
            {versionPicker}
            {compareToggle}
            {baselinePicker}
            <span className="ml-auto" />
            {displayToggle}
          </div>
        </div>
      )}

      {/* One skeleton behind both presentations: the rail stays put across a
          rendered↔source switch, only its contents narrow (T-192). That also
          keeps the Files popover's "below lg only" rule true in every state,
          which is what T-190 §5 wanted from the rail. */}
      <div ref={layoutRef} className="grid gap-6 lg:grid-cols-[260px_1fr]">
        {/* self-start, or the grid would stretch the rail to the row's
            height and leave sticky nothing to travel through. */}
        <aside
          style={{
            top: stickyTop + 16,
            maxHeight: `calc(100vh - ${stickyTop + 32}px)`,
          }}
          className="hidden self-start space-y-1 overflow-y-auto overscroll-contain lg:sticky lg:block"
        >
          <SpecFileList
            entries={railEntries}
            selectedPath={selectedPath}
            params={params}
            searchFor={fileSearch}
            unresolvedByPath={unresolvedByPath}
            sidebarStats={sidebarStats}
          />
        </aside>
        <main className="min-w-0 space-y-4" ref={contentRef}>
          {sourceDiff && baseline !== null ? (
            <SpecDiff
              slug={slug}
              issueNumber={issueNumber}
              fromVersion={baseline}
              toFiles={files.data.files}
              toVersion={version}
              comments={comments.data.items}
              onStage={stage}
              focusPath={search.file}
              wrap={wrap}
              stickyTop={stickyTop}
            />
          ) : (
            <>
              {(fileLevel.length > 0 || fileLevelDrafts.length > 0) && (
                <div className="space-y-2 rounded-lg border px-4 py-3">
                  <h3 className="text-xs font-medium text-muted-foreground uppercase">
                    File comments
                  </h3>
                  {fileLevel.map((item) => (
                    <UnplacedComment
                      key={item.comment_id}
                      slug={slug}
                      issueNumber={issueNumber}
                      item={item}
                      onResolve={(id) =>
                        resolve.mutate({ slug, issueNumber, commentId: id })
                      }
                      resolving={resolve.isPending}
                    />
                  ))}
                  {fileLevelDrafts.map((draft) => (
                    <div
                      key={draft.id}
                      className="rounded-md border border-primary/40 p-2 text-sm"
                    >
                      <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-medium text-primary">draft</span>
                        file comment
                        <span className="ml-auto" />
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() => editDraft(draft)}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() => drafts.remove(draft.id)}
                        >
                          Discard
                        </Button>
                      </div>
                      <p className="whitespace-pre-wrap">{draft.body}</p>
                    </div>
                  ))}
                </div>
              )}
              {fullSource && selected !== undefined ? (
                // Brings its own frame, so it stands outside the prose box.
                <SpecSourceFile
                  slug={slug}
                  issueNumber={issueNumber}
                  path={selected.path}
                  body={selected.body}
                  version={version}
                  annotations={displayed}
                  onStage={stage}
                  wrap={wrap}
                  stickyTop={stickyTop}
                />
              ) : (
                <div className="rounded-lg border px-5 py-4">
                  {selected === undefined ? (
                    selectedPath !== undefined &&
                    baseline !== null &&
                    removedFiles.includes(selectedPath) ? (
                      <RemovedFileNotice
                        path={selectedPath}
                        version={version}
                        params={params}
                        search={specSearchFor({
                          file: selectedPath,
                          version,
                          baseline,
                          view: "source",
                        })}
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground italic">
                        File not found in v{version}.
                      </p>
                    )
                  ) : (
                    <AnnotatedMarkdown
                      slug={slug}
                      issueNumber={issueNumber}
                      body={selected.body}
                      baselineBody={baselineBody}
                      annotations={displayed}
                      changedRanges={changedRanges}
                      foldUnchanged={foldUnchanged}
                      onStage={stageRange}
                      onEditDraft={editDraft}
                      onRemoveDraft={drafts.remove}
                      onResolve={resolveComment}
                      resolving={resolve.isPending}
                      compareLabels={compareLabels}
                    />
                  )}
                </div>
              )}
              {(unplaced.length > 0 || unplacedDrafts.length > 0) && (
                <div className="space-y-2 rounded-lg border px-4 py-3">
                  <h3 className="text-xs font-medium text-muted-foreground uppercase">
                    Comments without a place in v{version}
                  </h3>
                  {unplaced.map((item) => (
                    <UnplacedComment
                      key={item.comment_id}
                      slug={slug}
                      issueNumber={issueNumber}
                      item={item}
                      onResolve={(id) =>
                        resolve.mutate({ slug, issueNumber, commentId: id })
                      }
                      resolving={resolve.isPending}
                    />
                  ))}
                  {unplacedDrafts.map((draft) => (
                    <UnplacedDraft
                      key={draft.id}
                      draft={draft}
                      onEdit={() => editDraft(draft)}
                      onDiscard={() => drafts.remove(draft.id)}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {staging !== null && (
        <SessionSpecComposer
          key={`${staging.session}:${version}`}
          session={session}
          slug={slug}
          staging={staging}
          hostRef={composerRef}
          editing={staging.draftId !== undefined}
          onCancel={session.clearComposer}
          onBodyChange={session.setComposerBody}
          onStage={(body) => {
            const next = {
              anchor: {
                path: staging.path,
                version: staging.version,
                line_start: staging.lineStart,
                line_end: staging.lineEnd,
                col_start: staging.colStart,
                col_end: staging.colEnd,
              },
              quote: staging.quote,
              body,
            };
            if (editingDraft === undefined) drafts.add(next);
            else drafts.update(editingDraft.id, next);
            session.clearComposer();
          }}
        />
      )}

      <SessionReviewSubmitDialog
        session={session}
        slug={slug}
        issueNumber={issueNumber}
        currentVersion={version}
        drafts={drafts.drafts}
        outdatedDraftIds={outdatedDraftIds}
        newerVersionLink={newerVersionLink}
        open={finishOpen}
        pendingVerdict={pendingVerdict}
        onSummaryChange={session.setSummary}
        onClose={() => session.setFinishOpen(false)}
        onSubmit={(verdict) =>
          submitReview({
            version,
            verdict,
            drafts: drafts.drafts,
          })
        }
      />
    </div>
  );
}

function SessionSpecComposer({
  session,
  ...props
}: Omit<ComponentProps<typeof SpecComposer>, "body"> & {
  session: SpecReviewSession;
}) {
  const body = useSpecReviewSessionValue(session, (s) => s.composerBody);
  return <SpecComposer {...props} body={body} />;
}

function SessionReviewSubmitDialog({
  session,
  ...props
}: Omit<ComponentProps<typeof ReviewSubmitDialog>, "summary"> & {
  session: SpecReviewSession;
}) {
  const summary = useSpecReviewSessionValue(session, (s) => s.summary);
  return <ReviewSubmitDialog {...props} summary={summary} />;
}

/** One rail row: a file of the viewed version, or one the baseline had. */
type RailEntry = { path: string; removed: boolean; from?: string };

/**
 * The file rail, rendered twice: as the sticky aside from lg up, and inside
 * the toolbar's Files popover below it (T-178).
 */
function SpecFileList({
  entries,
  selectedPath,
  params,
  searchFor,
  unresolvedByPath,
  sidebarStats,
  onNavigate,
}: {
  entries: RailEntry[];
  selectedPath?: string;
  params: { slug: string; number: string };
  /** Carries the version, baseline and presentation across a file switch. */
  searchFor: (path: string) => SpecSearch;
  unresolvedByPath: Map<string, number>;
  sidebarStats: Map<string, SpecFileStat>;
  onNavigate?: () => void;
}) {
  // Read here rather than threaded down: the rail is the page's busiest way
  // of staying on the page, and a file switch that dropped the origin would
  // cost the reader the collection they came from (T-407).
  const returnState = useReturnLinkState();
  return (
    <div className="space-y-1">
      {entries.map((entry) => {
        const unresolved = unresolvedByPath.get(entry.path) ?? 0;
        const stat = sidebarStats.get(entry.path);
        return (
          <Link
            key={entry.path}
            to="/projects/$slug/issues/$number/spec"
            params={params}
            search={searchFor(entry.path)}
            state={returnState}
            title={
              entry.removed
                ? `${entry.path} (removed)`
                : entry.from !== undefined
                  ? `${entry.path} (renamed from ${entry.from})`
                  : entry.path
            }
            onClick={(event) => {
              // A modified click opens a background tab; tearing the
              // popover down under the reader's cursor would be wrong.
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              onNavigate?.();
            }}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
              entry.path === selectedPath
                ? "bg-muted font-medium"
                : "text-muted-foreground hover:bg-muted/50",
            )}
          >
            <FileTextIcon className="size-4 shrink-0" />
            {/* The old path goes on its own line rather than inline before
                the new one: at the rail's width `old → new` truncates away
                the half that is the file's current name. */}
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block truncate font-mono text-xs",
                  entry.removed && "text-muted-foreground line-through",
                )}
              >
                {entry.path}
              </span>
              {entry.from !== undefined && (
                <span className="block truncate font-mono text-[10px] text-muted-foreground">
                  ← {entry.from}
                </span>
              )}
            </span>
            <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
              {unresolved > 0 && (
                <span className="rounded-full border px-1.5 text-xs border-warning/40 bg-warning/10 text-[color-mix(in_oklab,var(--warning),var(--foreground)_65%)]">
                  {unresolved}
                </span>
              )}
              {stat && (
                <span className="inline-flex items-center gap-1.5 text-[11px]">
                  <StatNumbers stat={stat} />
                  <DiffstatBar stat={stat} />
                </span>
              )}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/**
 * Stand-in for a file the baseline had and this version does not. A rendered
 * document cannot draw a deletion, so the rail's removed rows land here and
 * hand the reader over to the one presentation that can (T-192).
 */
function RemovedFileNotice({
  path,
  version,
  params,
  search,
}: {
  path: string;
  version: number;
  params: { slug: string; number: string };
  search: SpecSearch;
}) {
  const returnState = useReturnLinkState();
  return (
    <div className="space-y-3 py-2 text-sm">
      <p>
        <span className="font-mono">{path}</span> was removed in v{version}.
      </p>
      <p className="text-muted-foreground">
        What it held is still readable as a deletion in the source diff.
      </p>
      <Button asChild size="sm" variant="outline">
        <Link
          to="/projects/$slug/issues/$number/spec"
          params={params}
          search={search}
          state={returnState}
        >
          Open the source diff
        </Link>
      </Button>
    </div>
  );
}

/** A staged comment whose lines no longer read the same here. */
function UnplacedDraft({
  draft,
  onEdit,
  onDiscard,
}: {
  draft: SpecReviewDraft;
  onEdit: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="rounded-md border border-primary/40 p-2 text-sm">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-primary">draft</span>
        <span>
          {formatAnchorRange(draft.anchor)} · v{draft.anchor.version}
        </span>
        <span className="rounded-full border px-1.5 text-muted-foreground">
          outdated
        </span>
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-xs"
          onClick={onEdit}
        >
          Edit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-xs"
          onClick={onDiscard}
        >
          Discard
        </Button>
      </div>
      {draft.quote !== "" && (
        <blockquote className="mb-1 border-l-2 pl-2 text-xs whitespace-pre-wrap text-muted-foreground">
          {draft.quote}
        </blockquote>
      )}
      <p className="whitespace-pre-wrap">{draft.body}</p>
    </div>
  );
}

function UnplacedComment({
  slug,
  issueNumber,
  item,
  onResolve,
  resolving,
}: {
  /**
   * Which issue this annotation's comment belongs to. Threaded from the page
   * rather than read off the location: comment ids repeat across projects,
   * and a header that guessed would keep linking somewhere plausible.
   */
  slug: string;
  issueNumber: number;
  item: SpecCommentItem;
  onResolve: (id: number) => void;
  resolving: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-md border p-2 text-sm",
        COMMENT_SURFACE,
        item.resolved !== null && "opacity-70",
      )}
    >
      <div
        className={cn(
          "mb-1 flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground",
          COMMENT_HEADER_ROW,
        )}
      >
        <CommentHeaderLine>
          <CommentHeaderIdentity>
            <UserChip user={item.author} />
            <span className={COMMENT_HEADER_ANCHOR}>
              {formatAnchorRange(item.anchor)} · v{item.anchor.version}
            </span>
          </CommentHeaderIdentity>
          {item.outdated && (
            <span className="self-center rounded-full border px-1.5 text-muted-foreground">
              outdated
            </span>
          )}
          {/* Stays, against every instinct to sweep it up: it is what pushes
              the meta right on the desktop row, and replacing it with an
              `ml-auto` on the meta itself would cost the row one `gap-2` and
              shift the desktop 8px (T-445). The grid below the breakpoint
              places its children itself, where an unplaced box of its own
              would take a cell. */}
          <span className="ml-auto max-sm:hidden" />
          <CommentHeaderMeta
            slug={slug}
            issueNumber={issueNumber}
            commentId={item.comment_id}
            createdAt={item.created_at}
          />
          {/* The mark sits on the header's baseline and the button does not,
              which is the whole of why the ternary is split across the line's
              edge (T-487). */}
          {item.resolved !== null && (
            <span className="text-success">resolved</span>
          )}
        </CommentHeaderLine>
        {item.resolved === null && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              "h-6 self-center px-2 text-xs",
              COMMENT_HEADER_ACTION,
            )}
            disabled={resolving}
            onClick={() => onResolve(item.comment_id)}
          >
            Resolve
          </Button>
        )}
      </div>
      {item.anchor.quote !== "" && (
        <div className="mb-1 rounded border-l-2 bg-muted/40 px-2 py-1 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
          {item.anchor.quote}
        </div>
      )}
      <p className="whitespace-pre-wrap">{item.body}</p>
    </div>
  );
}

/** Every file of two versions, one stack entry each — diff, note, or block. */
function SpecDiff({
  slug,
  issueNumber,
  fromVersion,
  toFiles,
  toVersion,
  comments,
  onStage,
  focusPath,
  wrap,
  stickyTop,
}: {
  slug: string;
  issueNumber: number;
  fromVersion: number;
  toFiles: SpecFile[];
  toVersion: number;
  comments: SpecCommentItem[];
  onStage: (staging: ComposerStaging) => void;
  /** Scroll this file's diff into view — the version card's per-file link (T-59). */
  focusPath?: string;
  wrap: boolean;
  /** Height of the shell header plus the page toolbar (T-178). */
  stickyTop: number;
}) {
  const from = useSuspenseQuery(specFilesQuery(slug, issueNumber, fromVersion));
  const focusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusPath === undefined) return;
    const el = focusRef.current;
    if (!el) return;
    // Top-aligned whether or not the diff would fit: what the reader came for
    // is the path header under the toolbar (T-190 §5).
    revealBlock(el, { mode: "start" });
    // The scroll just set is about to be pushed around: MultiFileDiff lays
    // out asynchronously, so at this point every diff above the target is
    // still ~0px tall and the viewport ends up back at the page top (T-188).
    return holdRevealed(el, el.parentElement ?? el, "start");
  }, [focusPath]);
  const entries = useMemo(
    () => diffEntries(from.data.files, toFiles),
    [from.data.files, toFiles],
  );
  const differing = entries.filter(isDifference);

  return (
    <div className="space-y-4">
      {differing.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">
          v{fromVersion} and v{toVersion} are identical.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Drag across line numbers to comment on a range (old side anchors to v
          {fromVersion}, new side to v{toVersion}).
        </p>
      )}
      {entries.map((entry) => (
        <div
          key={entry.path}
          // ↑↓ step over `data-file-diff`, so a file with nothing to show for
          // itself is marked apart rather than joining the rotation.
          {...(entry.kind === "unchanged"
            ? { "data-file-unchanged": entry.path }
            : { "data-file-diff": entry.path })}
          ref={entry.path === focusPath ? focusRef : undefined}
        >
          <SpecStackEntry
            slug={slug}
            issueNumber={issueNumber}
            entry={entry}
            fromVersion={fromVersion}
            toVersion={toVersion}
            comments={comments}
            onStage={onStage}
            focused={entry.path === focusPath}
            wrap={wrap}
            stickyTop={stickyTop}
          />
        </div>
      ))}
    </div>
  );
}

/** Picks the drawing that fits a file's fate between the two versions. */
function SpecStackEntry({
  slug,
  issueNumber,
  entry,
  fromVersion,
  toVersion,
  comments,
  onStage,
  focused,
  wrap,
  stickyTop,
}: {
  /** Carried only for the annotation headers `renderAnnotation` draws. */
  slug: string;
  issueNumber: number;
  entry: SpecDiffEntry;
  fromVersion: number;
  toVersion: number;
  comments: SpecCommentItem[];
  onStage: (staging: ComposerStaging) => void;
  /** The rail or a link pointed here: open a collapsed file on arrival. */
  focused: boolean;
  wrap: boolean;
  stickyTop: number;
}) {
  const { path, kind, from, oldBody, newBody } = entry;

  if (kind === "unchanged" || (kind === "renamed" && oldBody === newBody)) {
    return (
      <SpecUnfoldableFile
        slug={slug}
        issueNumber={issueNumber}
        path={path}
        oldPath={from}
        body={newBody}
        note={
          from === undefined
            ? `unchanged since v${fromVersion}`
            : `renamed from ${from} — contents unchanged`
        }
        fromVersion={fromVersion}
        toVersion={toVersion}
        comments={comments}
        onStage={onStage}
        openOnMount={focused}
        wrap={wrap}
        stickyTop={stickyTop}
      />
    );
  }

  if (oldBody === newBody) {
    // Both sides empty: pierre draws a header and nothing else for a diff
    // with no hunks, so the fact that the file came or went is stated here
    // instead of vanishing into an empty box (T-203).
    return (
      <SpecStackFrame header={path} stickyTop={stickyTop}>
        <p className="px-3 py-2 text-xs text-muted-foreground italic">
          Empty file — {kind === "added" ? "added" : "removed"} in v{toVersion}.
        </p>
      </SpecStackFrame>
    );
  }

  return (
    <AnnotatedFileDiff
      slug={slug}
      issueNumber={issueNumber}
      oldPath={from ?? path}
      newPath={path}
      oldBody={oldBody}
      newBody={newBody}
      fromVersion={fromVersion}
      toVersion={toVersion}
      comments={comments}
      onStage={onStage}
      wrap={wrap}
      stickyTop={stickyTop}
    />
  );
}

/**
 * The box every stack entry shares. `clip` rather than `hidden`: both round
 * the corners the same way, but an `overflow: hidden` ancestor becomes the
 * scrollport its sticky descendants are measured against, which pins the path
 * header to the top of the diff instead of the viewport (T-178).
 */
function SpecStackFrame({
  header,
  stickyTop,
  children,
}: {
  header: ReactNode;
  stickyTop: number;
  children: ReactNode;
}) {
  return (
    <div className="overflow-clip rounded-lg border">
      <div
        data-header-follow=""
        style={{ top: belowHeader(stickyTop) }}
        className="sticky z-20 border-b bg-background/95 px-3 py-1.5 font-mono text-xs backdrop-blur"
      >
        {header}
      </div>
      {children}
    </div>
  );
}

/**
 * A file the stack lists but has no diff to show for: untouched between the
 * two versions, or moved without an edit. Folded shut on arrival — the stack
 * covers the whole spec set now, and highlighting every untouched file on the
 * way in buys the reader nothing (T-203).
 */
function SpecUnfoldableFile({
  slug,
  issueNumber,
  path,
  oldPath,
  body,
  note,
  fromVersion,
  toVersion,
  comments,
  onStage,
  openOnMount,
  wrap,
  stickyTop,
}: {
  /** Carried only for the annotation headers `renderAnnotation` draws. */
  slug: string;
  issueNumber: number;
  path: string;
  /** Set only for a rename: where the baseline's comments are anchored. */
  oldPath?: string;
  body: string;
  note: string;
  fromVersion: number;
  toVersion: number;
  comments: SpecCommentItem[];
  onStage: (staging: ComposerStaging) => void;
  openOnMount: boolean;
  wrap: boolean;
  stickyTop: number;
}) {
  const [open, setOpen] = useState(openOnMount);
  // A rail click retargets `file` without remounting the stack, so arriving
  // at an already-mounted block has to open it too.
  useEffect(() => {
    if (openOnMount) setOpen(true);
  }, [openOnMount]);

  const lineAnnotations = useMemo(
    () =>
      comments
        .filter(
          (c) =>
            (c.anchor.path === path && c.anchor.version === toVersion) ||
            (c.anchor.path === (oldPath ?? path) &&
              c.anchor.version === fromVersion),
        )
        .map((c) => ({ lineNumber: c.anchor.line_start ?? 0, metadata: c })),
    [comments, path, oldPath, fromVersion, toVersion],
  );

  return (
    <SpecStackFrame
      header={
        oldPath === undefined ? (
          path
        ) : (
          <>
            <span className="text-muted-foreground">{oldPath}</span> → {path}
          </>
        )
      }
      stickyTop={stickyTop}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/40"
      >
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="truncate italic">{note}</span>
        <span className="ml-auto shrink-0 underline">
          {open ? "hide file" : "show file"}
        </span>
      </button>
      {open && (
        <SpecFileSource
          slug={slug}
          issueNumber={issueNumber}
          path={path}
          body={body}
          version={toVersion}
          lineAnnotations={lineAnnotations}
          onStage={onStage}
          wrap={wrap}
        />
      )}
    </SpecStackFrame>
  );
}

function AnnotatedFileDiff({
  slug,
  issueNumber,
  oldPath,
  newPath,
  oldBody,
  newBody,
  fromVersion,
  toVersion,
  comments,
  onStage,
  wrap,
  stickyTop,
}: {
  /** Carried only for the annotation headers `renderAnnotation` draws. */
  slug: string;
  issueNumber: number;
  /** Differs from `newPath` only across a rename. */
  oldPath: string;
  newPath: string;
  oldBody: string;
  newBody: string;
  fromVersion: number;
  toVersion: number;
  comments: SpecCommentItem[];
  onStage: (staging: ComposerStaging) => void;
  wrap: boolean;
  stickyTop: number;
}) {
  const oldFile = useMemo(
    () => ({ name: oldPath, contents: oldBody }),
    [oldPath, oldBody],
  );
  const newFile = useMemo(
    () => ({ name: newPath, contents: newBody }),
    [newPath, newBody],
  );
  const syntaxTheme = usePierreSyntaxTheme();
  const options = useMemo(
    () => ({
      theme: syntaxTheme ?? undefined,
      themeType: PIERRE_THEME_TYPE,
      diffStyle: "unified" as const,
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      onPostRender: redrawOnRemount,
      enableLineSelection: true,
      onLineSelectionEnd: (range: SelectedLineRange | null) => {
        if (!range) return;
        const deletion = range.side === "deletions";
        const version = deletion ? fromVersion : toVersion;
        const body = deletion ? oldBody : newBody;
        const lineStart = Math.min(range.start, range.end);
        const lineEnd = Math.max(range.start, range.end);
        onStage({
          // Each side anchors to the version it belongs to, and across a
          // rename that is a different path as well as a different version.
          path: deletion ? oldPath : newPath,
          version,
          lineStart,
          lineEnd,
          // pierre selects by line number; an in-line anchor comes from the
          // rendered view (T-142 §9).
          colStart: null,
          colEnd: null,
          quote: quoteOf(body, lineStart, lineEnd),
        });
      },
    }),
    [
      oldPath,
      newPath,
      oldBody,
      newBody,
      fromVersion,
      toVersion,
      onStage,
      syntaxTheme,
      wrap,
    ],
  );
  const lineAnnotations = useMemo(
    () =>
      comments
        .filter(
          (c) =>
            (c.anchor.path === oldPath && c.anchor.version === fromVersion) ||
            (c.anchor.path === newPath && c.anchor.version === toVersion),
        )
        .map((c) => ({
          side:
            c.anchor.version === fromVersion
              ? ("deletions" as const)
              : ("additions" as const),
          // pierre's contract: lineNumber 0 renders a side-level annotation
          // above the first hunk — exactly where file-level comments belong.
          lineNumber: c.anchor.line_start ?? 0,
          metadata: c,
        })),
    [comments, oldPath, newPath, fromVersion, toVersion],
  );

  return (
    <SpecStackFrame
      header={
        oldPath === newPath ? (
          newPath
        ) : (
          <>
            <span className="text-muted-foreground">{oldPath}</span> → {newPath}
          </>
        )
      }
      stickyTop={stickyTop}
    >
      {/* Not before the reader's syntax theme is known to pierre: drawn
          in pierre's own colours first, the whole file would be tokenized
          twice. */}
      {syntaxTheme !== null && (
        <MultiFileDiff<SpecCommentItem>
          oldFile={oldFile}
          newFile={newFile}
          options={options}
          lineAnnotations={lineAnnotations}
          renderAnnotation={(annotation) => (
            <DiffAnnotation
              slug={slug}
              issueNumber={issueNumber}
              item={annotation.metadata}
            />
          )}
        />
      )}
    </SpecStackFrame>
  );
}

/**
 * One version's file, drawn whole. Three places need it: the source view with
 * nothing to compare against (T-200), and the stack's unchanged and
 * pure-rename blocks once unfolded (T-203).
 *
 * pierre's `File` rather than a diff of the file against itself: identical
 * sides produce zero hunks, and a hunkless `MultiFileDiff` renders its header
 * and nothing else (`expandUnchanged` expands the context around hunks, so it
 * has nothing to work with either). `File` costs nothing in return — line
 * selection, annotations and wrapping all behave as they do in the diff.
 */
function SpecFileSource({
  slug,
  issueNumber,
  path,
  body,
  version,
  lineAnnotations,
  onStage,
  wrap,
}: {
  /** Carried only for the annotation headers `renderAnnotation` draws. */
  slug: string;
  issueNumber: number;
  path: string;
  body: string;
  /** What a line selection here anchors to. */
  version: number;
  lineAnnotations: Array<{ lineNumber: number; metadata: SpecCommentItem }>;
  onStage: (staging: ComposerStaging) => void;
  wrap: boolean;
}) {
  const file = useMemo(() => ({ name: path, contents: body }), [path, body]);
  const syntaxTheme = usePierreSyntaxTheme();
  const options = useMemo(
    () => ({
      theme: syntaxTheme ?? undefined,
      themeType: PIERRE_THEME_TYPE,
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      disableFileHeader: true,
      /**
       * pierre's `File` abandons its first render while the shared
       * highlighter is still loading, and re-arms itself only through the
       * header: a remount finds the empty `<pre>` the abandoned render left
       * behind, and with the header disabled it concludes there is nothing
       * left to draw and takes the already-hydrated path — where the
       * highlighter's completion callback can no longer reach it. The box
       * then stays blank for good. Any remount does it and StrictMode
       * remounts everything, so in development it is the normal case. One
       * `rerender` puts the instance back on the rendering path. The diff
       * has its own version of this trap; see `redrawOnRemount`.
       */
      onPostRender: (
        node: HTMLElement,
        instance: { rerender: () => void },
        phase: "mount" | "update" | "unmount",
      ) => {
        if (phase === "unmount" || body.length === 0) return;
        const pre = node.shadowRoot?.querySelector("pre");
        if (pre == null || pre.childElementCount > 0) return;
        instance.rerender();
      },
      enableLineSelection: true,
      onLineSelectionEnd: (range: SelectedLineRange | null) => {
        if (!range) return;
        const lineStart = Math.min(range.start, range.end);
        const lineEnd = Math.max(range.start, range.end);
        onStage({
          path,
          version,
          lineStart,
          lineEnd,
          // pierre selects by line number; an in-line anchor comes from the
          // rendered view (T-142 §9).
          colStart: null,
          colEnd: null,
          quote: quoteOf(body, lineStart, lineEnd),
        });
      },
    }),
    [path, body, version, onStage, syntaxTheme, wrap],
  );

  // As the diff: not before pierre knows the reader's syntax theme.
  if (syntaxTheme === null) return null;
  return (
    <PierreFile<SpecCommentItem>
      file={file}
      options={options}
      lineAnnotations={lineAnnotations}
      renderAnnotation={(annotation) => (
        <DiffAnnotation
          slug={slug}
          issueNumber={issueNumber}
          item={annotation.metadata}
        />
      )}
    />
  );
}

/** The whole source of one version, framed like a stack entry (T-200). */
function SpecSourceFile({
  slug,
  issueNumber,
  path,
  body,
  version,
  annotations,
  onStage,
  wrap,
  stickyTop,
}: {
  /** Carried only for the annotation headers `renderAnnotation` draws. */
  slug: string;
  issueNumber: number;
  path: string;
  body: string;
  version: number;
  /** As remapped for the rendered view — the same comments, same lines. */
  annotations: DisplayedAnnotation[];
  onStage: (staging: ComposerStaging) => void;
  wrap: boolean;
  /** Height of the shell header plus the page toolbar (T-178). */
  stickyTop: number;
}) {
  // Drafts stay out, as they do in the source diff; file-level comments have
  // their own strip above and never reach `annotations`.
  const lineAnnotations = useMemo(
    () =>
      annotations
        .filter((a) => a.kind === "comment")
        .map((a) => ({ lineNumber: a.start, metadata: a.item })),
    [annotations],
  );

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Drag across line numbers to comment on a range (anchors to v{version}).
      </p>
      <SpecStackFrame header={path} stickyTop={stickyTop}>
        <SpecFileSource
          slug={slug}
          issueNumber={issueNumber}
          path={path}
          body={body}
          version={version}
          lineAnnotations={lineAnnotations}
          onStage={onStage}
          wrap={wrap}
        />
      </SpecStackFrame>
    </div>
  );
}

function DiffAnnotation({
  slug,
  issueNumber,
  item,
}: {
  /** The annotation's own issue, threaded down as `UnplacedComment` explains. */
  slug: string;
  issueNumber: number;
  item: SpecCommentItem;
}) {
  return (
    <div
      className={cn(
        "border-y bg-background px-3 py-2 text-sm",
        COMMENT_SURFACE,
      )}
    >
      <div
        className={cn(
          "mb-1 flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground",
          COMMENT_HEADER_ROW,
        )}
      >
        <CommentHeaderLine>
          <CommentHeaderIdentity>
            <UserChip user={item.author} />
            <span className={COMMENT_HEADER_ANCHOR}>
              {formatAnchorRange(item.anchor)} · v{item.anchor.version}
            </span>
          </CommentHeaderIdentity>
          {item.resolved !== null && (
            <span className="text-success">resolved</span>
          )}
          <CommentHeaderMeta
            className="ml-auto"
            slug={slug}
            issueNumber={issueNumber}
            commentId={item.comment_id}
            createdAt={item.created_at}
          />
        </CommentHeaderLine>
      </div>
      <p className="whitespace-pre-wrap">{item.body}</p>
    </div>
  );
}
