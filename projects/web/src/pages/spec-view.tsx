import { Button } from "@orz/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import {
  holdRevealed,
  type RevealMode,
  restingScrollY,
  revealBlock,
  usableViewport,
  useOwnHold,
} from "@orz/ui/hooks/scroll-insets";
import { useElementHeight } from "@orz/ui/hooks/use-element-height";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import {
  PIERRE_DIFF_CSS,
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
import { FileDiff, File as PierreFile } from "@pierre/diffs/react";
import {
  useMutation,
  usePrefetchQuery,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  formatAnchorRange,
  type SpecCommentItem,
  type SpecFile,
  type SpecInfo,
} from "@todou/shared";
import { clsx } from "clsx";
import {
  ArrowRightIcon,
  BookOpenTextIcon,
  ChevronRightIcon,
  GitCompareIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { attachmentsQuery } from "@/api/attachments.ts";
import { issueQuery } from "@/api/issues.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import { api, useCanIfLoaded } from "@/api/queries.ts";
import { specCommentsQuery, specFilesQuery, specQuery } from "@/api/spec.ts";
import { CardAttachmentViewer } from "@/components/issue/attachment-markdown.tsx";
import { SpecStatusBadge } from "@/components/issue/spec-entry.tsx";
import {
  SPEC_ROUTE,
  SpecLink,
  useCardSearch,
} from "@/components/shared/card-link.tsx";
import {
  COMMENT_HEADER_ANCHOR,
  COMMENT_HEADER_WORDS,
  COMMENT_SURFACE,
  CommentHeaderIdentity,
  CommentHeaderLine,
  CommentHeaderMeta,
} from "@/components/shared/comment-header-meta.tsx";
import { issueTitleText } from "@/components/shared/issue-title.tsx";
import { PINNED_EDGE, PinnedEdge } from "@/components/shared/pinned-edge.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import {
  CollectionCloseLink,
  CompactIssueIdentity,
  SpecEmptyReturnButton,
  SpecIssueReturnLink,
  SpecReturnLink,
} from "@/components/shared/return-link.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { WholeParagraphs } from "@/components/shared/whole-paragraphs.tsx";
import {
  type AnchorRange,
  AnnotatedMarkdown,
  type DisplayedAnnotation,
} from "@/components/spec/annotated-markdown.tsx";
import {
  AnnotationBody,
  DraftBody,
} from "@/components/spec/annotation-body.tsx";
import {
  NewerVersionCard,
  useNewerVersionToast,
  VersionNumber,
} from "@/components/spec/newer-version-toast.tsx";
import {
  PassageStatus,
  PassagesContext,
  SourcePassages,
  useSourcePassage,
} from "@/components/spec/passages.tsx";
import { ReviewSubmitDialog } from "@/components/spec/review-submit.tsx";
import {
  type ComposerStaging,
  SpecComposer,
} from "@/components/spec/spec-composer.tsx";
import { SpecFileTree } from "@/components/spec/spec-file-tree.tsx";
import {
  SpecReviewSessionScope,
  useSpecReviewSessionHandle,
  useSpecReviewSessionValue,
} from "@/components/spec/spec-review-session-provider.tsx";
import {
  type ChangePosition,
  type DisplayToggle,
  SpecToolbar,
} from "@/components/spec/spec-toolbar.tsx";
import type { Target } from "@/components/timeline/comment-item.tsx";
import { StatNumbers } from "@/components/timeline/spec-version-card.tsx";
import { LG_UP, SM_UP, XL_UP } from "@/lib/breakpoints.ts";
import { useReportSettled } from "@/lib/card-transition.ts";
import { useLayoutContext, useWidthQuery } from "@/lib/content-width.tsx";
import type { ImageText } from "@/lib/external-content.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { fileDiffOf } from "@/lib/file-diff.ts";
import { useGutterFits } from "@/lib/layout.ts";
import { usePageInsets } from "@/lib/low-window.ts";
import { readWindowPlace } from "@/lib/return-view-history.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { smoothly } from "@/lib/smoothly.ts";
import { PASSAGE_ROWS_CSS, type PierreLines } from "@/lib/source-passages.ts";
import {
  acceptsShortcut,
  CHANGE_STEPPED,
  type Walk,
  walkCount,
  walkStep,
} from "@/lib/spec-change-nav.ts";
import { changedLineRanges } from "@/lib/spec-changes.ts";
import {
  diffEntries,
  fileTreeStatus,
  isDifference,
  type SpecDiffEntry,
} from "@/lib/spec-diff-entries.ts";
import { type DraftPlacement, placeDraft } from "@/lib/spec-draft-placement.ts";
import {
  type SpecReviewDraft,
  useSpecReviewDrafts,
} from "@/lib/spec-drafts.ts";
import { createPassages, type Passages } from "@/lib/spec-passages.ts";
import type { SpecReviewSession } from "@/lib/spec-review-session.ts";
import {
  type SpecSearch,
  type SpecView,
  specMode,
  specSearchFor,
} from "@/lib/spec-search.ts";
import { useSpecToolbarLayout } from "@/lib/spec-toolbar-layout.ts";
import { shownMessage } from "@/lib/spec-version-message.ts";
import {
  computeVersionStats,
  type SpecFileStat,
} from "@/lib/spec-version-stats.ts";
import { useCommentPlace } from "@/lib/use-comment-place.ts";
import { useHeaderHeight } from "@/lib/use-header-height.ts";
import { usePinnedEdges } from "@/lib/use-pinned-edges.ts";

/** What ↑↓ stops on: both kinds of "changed since the baseline" mark (T-158). */
const CHANGED_SELECTOR = ".spec-changed, .spec-ins-block";

/** What ↑↓ stops on in source-diff mode: one per file pair (T-190). */
const FILE_DIFF_SELECTOR = "[data-file-diff]";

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
 * With them, how far the page scrolls and the stop ↓ last reached at its
 * bottom, which no position can tell apart from the stops beside it (T-801).
 *
 * `sourceDiff` is the mode: whole file diffs are the one thing top-aligned
 * whether they fit or not (T-190 §5).
 */
function walkOver(
  els: HTMLElement[],
  sourceDiff: boolean,
  walked: number | null,
): Walk {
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
    max: maxScrollY(),
    walked,
  };
}

/** The furthest the page scrolls, as `window.scrollY` counts. */
function maxScrollY(): number {
  return document.documentElement.scrollHeight - window.innerHeight;
}

/** How far short of `maxScrollY` the page still counts as at its bottom. */
const BOTTOM_SLACK = 8;

/**
 * A stop ↓ reached at the bottom of the page, which scrolling cannot tell
 * from the stops around it. `arrived` waits out the smooth scroll that takes
 * the page there, so passing through on the way does not count as leaving.
 */
type BottomWalk = { index: number; arrived: boolean };

/** Two toolbar rows, or one, until the measurement lands. */
const TOOLBAR_FALLBACK_HEIGHT = { rows: 78, row: 52 };

export function SpecViewPage() {
  const { slug, number: numberParam } = useParams({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  const search = useSearch({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  const issueNumber = Number(numberParam);
  // Ahead of the reads that suspend, as on the card's own page (T-1022).
  usePrefetchQuery(attachmentsQuery(slug, issueNumber));
  const spec = useSuspenseQuery(specQuery(slug, issueNumber));
  const navigate = useNavigate();
  const [passages] = useState(createPassages);
  // Drawn with the file and version the address names: a transition opening
  // it can show it now (T-962).
  const reportShown = useReportSettled("card");
  useLayoutEffect(() => reportShown(), [reportShown]);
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
      to: SPEC_ROUTE,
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
      <EmptyState
        icon={BookOpenTextIcon}
        title="This issue has no spec yet"
        className="py-16"
        action={
          // The same destination the toolbar's back has, and it carries the
          // entry's origin on to the issue the same way, so a reader who
          // reached a spec-less spec from a search still gets the rest of
          // the way home (T-407). It keeps its words where the toolbar's
          // dropped them: there is no title beside this one to say where
          // back goes (T-461).
          <SpecEmptyReturnButton slug={slug} number={issueNumber} />
        }
      />
    );
  }
  return (
    <CardAttachmentViewer slug={slug} issueNumber={issueNumber}>
      <SpecReviewSessionScope slug={slug} issueNumber={issueNumber}>
        <PassagesContext.Provider value={passages}>
          <SpecViewBody
            slug={slug}
            issueNumber={issueNumber}
            spec={spec.data}
            version={search.v ?? spec.data.current_version}
            passages={passages}
          />
        </PassagesContext.Provider>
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

/** One array for the page's life: the document is memoised against it. */
const NO_DRAFTS: SpecReviewDraft[] = [];

/** Starts a comment on an anchor; absent where the reader may not review. */
type StageAnchor = (staging: ComposerStaging) => void;

function SpecViewBody({
  slug,
  issueNumber,
  spec,
  version,
  passages,
}: {
  slug: string;
  issueNumber: number;
  spec: SpecInfo;
  /**
   * The version on screen: the URL's, or, until the page pins it, the
   * current one it is about to be pinned to.
   */
  version: number;
  passages: Passages;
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
  // hangs in the gutter the centred column leaves (T-461), if the sidebar
  // leaves one too.
  // Beside the collection the card was opened from it carries none: the
  // spec closes with a ✕ at the bar's end instead (T-936).
  const layout = useLayoutContext();
  const withCollection = layout.card === "beside" ? layout.collection : null;
  const toolbarCarriesBack = useMediaQuery(SM_UP) && withCollection === null;
  const gutter = useGutterFits(layout);
  const backFloats = useMediaQuery(XL_UP) && gutter;
  // Where the file rail joins the layout, and the Files sheet goes. Both this
  // and the next are asked of the box the page is in, which beside the pane
  // is not the window (T-904).
  const rail = useWidthQuery(LG_UP);
  const toolbarLayout = useSpecToolbarLayout();
  // Back and the ref are the same destination here, so they are one button —
  // but only while the ref leads. Placed after the title the two are not
  // adjacent, and one button reaching across would put the whole title inside
  // its hit area.
  const refLeads = useRefPlacement("detail") === "before";
  const mergedBack = toolbarCarriesBack && refLeads;
  // The version it opens compared with is asked for ahead of the read that
  // suspends, so that the two arrive together. Later, and the whole document
  // is drawn once without the comparison and then again with it (T-1033).
  const opensAgainst = specMode(search, version, false).baseline;
  usePrefetchQuery(specFilesQuery(slug, issueNumber, opensAgainst ?? version));
  const files = useSuspenseQuery(specFilesQuery(slug, issueNumber, version));
  const comments = useSuspenseQuery(specCommentsQuery(slug, issueNumber));
  // Not another read to wait for: the shell asked for the project before this
  // page asked for its spec, and the comments come two reads after that.
  const canResolve = useCanIfLoaded(slug, "spec.resolve");
  // A reader who may not review reads the document and what others said of
  // it, and is given nothing to write with (T-1092).
  const canReview = useCanIfLoaded(slug, "spec.review");
  const drafts = useSpecReviewDrafts(slug, issueNumber);
  // Kept in this browser from when they could, for when they can again.
  const stagedDrafts = canReview ? drafts.drafts : NO_DRAFTS;
  // Field by field, and never the composer body or the review summary: this
  // component renders the whole document, and those two change per keystroke
  // (T-599). The composer and the dialog read them through the wrappers below.
  const { session, submitReview } = useSpecReviewSessionHandle(
    slug,
    issueNumber,
  );
  const staging = useSpecReviewSessionValue(session, (s) =>
    canReview ? s.staging : null,
  );
  const finishOpen = useSpecReviewSessionValue(
    session,
    (s) => canReview && s.finishOpen,
  );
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
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => passages.connect(), [passages]);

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

  // The sticky stack: shell header, then this page's toolbar. Both heights
  // are runtime values — the header grows a nav row below sm, the toolbar is
  // two rows from md up and one below (T-178, T-801).
  const toolbarRef = useRef<HTMLDivElement>(null);
  const headerHeight = useHeaderHeight();
  const toolbarHeight = useElementHeight(
    () => toolbarRef.current,
    toolbarLayout === "row"
      ? TOOLBAR_FALLBACK_HEIGHT.row
      : TOOLBAR_FALLBACK_HEIGHT.rows,
  );
  const stickyTop = headerHeight + toolbarHeight;

  // Kept apart from `stickyTop`, which serves CSS offsets that want the
  // toolbar's own edge rather than a strip to land things in (T-299).
  const composerRef = useRef<HTMLDivElement>(null);
  // The shell's header first: the insets count only what they are given.
  const header = useShellHeader();
  // What the newer version's toast stands over (T-1167): it stays until it is
  // closed, and what Tab brought to the window's foot lay under it whole.
  const [newerCover, setNewerCover] = useState(0);
  const newerCoverRef = useRef<HTMLDivElement>(null);
  usePinnedEdges(contentRef);
  usePageInsets({
    top: [header, { ref: toolbarRef, gap: PINNED_EDGE }],
    bottom: [composerRef, newerCoverRef],
  });

  const issue = useQuery(issueQuery(slug, issueNumber));
  const navigate = useNavigate();
  const cardSearch = useCardSearch();

  const composing = staging !== null;
  const keepPlace = useCommentPlace(composing, composerRef);
  /** Every anchor gesture — selection, line drag, "Comment file". */
  const stageComment = useCallback(
    (next: ComposerStaging) => {
      const selection = window.getSelection();
      keepPlace(
        passages.whereabouts(
          {
            path: next.path,
            start: next.lineStart,
            end: next.lineEnd,
            old: next.version !== version,
          },
          selection === null || selection.isCollapsed
            ? null
            : selection.getRangeAt(0).cloneRange(),
        ),
      );
      session.retarget(next);
    },
    [keepPlace, passages, session, version],
  );
  const stage = canReview ? stageComment : undefined;
  const editDraft = useCallback(
    (draft: SpecReviewDraft) => {
      const { anchor } = draft;
      keepPlace(
        passages.whereabouts({
          path: anchor.path,
          start: anchor.line_start,
          end: anchor.line_end,
          old: anchor.version !== version,
        }),
      );
      session.editDraft(draft);
    },
    [keepPlace, passages, session, version],
  );
  const editingDraft = stagedDrafts.find((d) => d.id === staging?.draftId);
  useEffect(() => {
    if (!composing) passages.resume();
  }, [composing, passages]);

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
        to: SPEC_ROUTE,
        params,
        // A file only the baseline had has nowhere to land once the baseline
        // is gone; carrying it across would strand the reader on "File not
        // found" with no way back (T-203).
        search: {
          ...specSearchFor({
            file: selected === undefined ? undefined : search.file,
            version,
            baseline: null,
            view,
          }),
          ...cardSearch(),
        },
        state: returnState,
      });
      return;
    }
    const last = lastBaselineRef.current;
    const next = last !== null && last < version ? last : version - 1;
    setCompareOff(false);
    void navigate({
      to: SPEC_ROUTE,
      params,
      search: { ...baselineSearch(next), ...cardSearch() },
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

  // The baseline body drives BOTH aids: line ranges for the block-level
  // wash and the ↑↓ nav, and the word-level diff inside those blocks (T-142).
  // A renamed file takes it from the path it moved from, or every block of it
  // would wash up as new (T-203).
  const baselineFile = useMemo(() => {
    if (!renderedCompare || selected === undefined || !baselineFiles) {
      return undefined;
    }
    const source = renamedFrom.get(selected.path) ?? selected.path;
    return baselineFiles.files.find((f) => f.path === source);
  }, [renderedCompare, selected, baselineFiles, renamedFrom]);
  const baselineBody = baselineFile?.body;
  const images = useMemo<ImageText | null>(() => {
    if (selected === undefined) return null;
    const file = (version: number, path: string) =>
      ({ kind: "spec", issue: issueNumber, version, path }) as const;
    const own = file(version, selected.path);
    return baselineFile === undefined || baseline === null
      ? { slug, at: [own], signed: [selected.external_images] }
      : {
          slug,
          at: [own, file(baseline, baselineFile.path)],
          signed: [selected.external_images, baselineFile.external_images],
        };
  }, [slug, issueNumber, version, selected, baseline, baselineFile]);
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

  // Files of the viewed version that differ from the baseline (new,
  // modified or moved), in the rail's order — the rail the change navigation
  // rides across file boundaries (T-61).
  const changedFiles = useMemo(
    () =>
      entries
        .filter((e) => e.kind !== "removed" && e.kind !== "unchanged")
        .map((e) => e.path),
    [entries],
  );

  // Files the baseline had and this version does not — a path the rename
  // pairing claimed is not one of them. The rendered view has no way to draw
  // a deletion, so the rail carries these to a notice that hands the reader
  // over to the source diff (T-192).
  const removedFiles = useMemo(
    () =>
      entries.filter((e) => e.kind === "removed").map((entry) => entry.path),
    [entries],
  );

  // The same files in every view of a comparison, the removed ones included,
  // so the rail does not change under a rendered↔source switch (T-192,
  // T-203); the tree orders them itself.
  const railPaths = useMemo(
    () =>
      baselineFiles === undefined
        ? files.data.files.map((f) => f.path)
        : entries.map((e) => e.path),
    [baselineFiles, entries, files.data.files],
  );
  const railStatus = useMemo(
    () => (baselineFiles === undefined ? undefined : fileTreeStatus(entries)),
    [baselineFiles, entries],
  );

  // Held like every other landing (T-527). Native scroll anchoring already
  // keeps the stop here in Chromium; the hold is for engines without it.
  const keepHold = useOwnHold();
  const flashTo = (
    target: HTMLElement,
    mode: RevealMode = "auto",
    highlight = true,
  ) => {
    passages.landOn(target);
    const behavior = smoothly();
    revealBlock(target, { mode, behavior, flash: highlight });
    keepHold(holdRevealed(target, document.body, mode, behavior));
  };

  // The stop ↓ reached at the bottom of the page, while the reader stays
  // there; see `walkStep`. A ref, because the counter and the rail read it
  // as they measure, and neither should re-render the page.
  const walkRef = useRef<BottomWalk | null>(null);
  // What tells the counter and the rail about a step that scrolled nothing.
  const [stepped] = useState(() => new EventTarget());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a walk belongs to the stops on screen, and these replace them
  useEffect(() => {
    walkRef.current = null;
  }, [selectedPath, sourceDiff, version, baseline]);
  useEffect(() => {
    const onScroll = () => {
      const walk = walkRef.current;
      if (walk === null) return;
      if (window.scrollY >= maxScrollY() - BOTTOM_SLACK) walk.arrived = true;
      else if (walk.arrived) walkRef.current = null;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  /** One step among `els`; false when nothing is that way. */
  const stepAmong = (
    els: HTMLElement[],
    direction: 1 | -1,
    mode: RevealMode,
  ): boolean => {
    const walk = walkOver(
      els,
      mode === "start",
      walkRef.current?.index ?? null,
    );
    const step = walkStep(walk, direction);
    const target = step === null ? undefined : els[step.index];
    if (step === null || target === undefined) return false;
    walkRef.current =
      step.walked === null
        ? null
        : { index: step.walked, arrived: !step.scroll };
    flashTo(target, mode);
    // Every step, not only the ones that walk: a step meant to scroll may
    // find the page already where it would go, and send no scroll event.
    stepped.dispatchEvent(new Event(CHANGE_STEPPED));
    return true;
  };

  /**
   * False when this file has no further change that way, which is what hands
   * the step over to `jumpChange` and its file boundaries.
   */
  const jumpWithin = (direction: 1 | -1): boolean => {
    const root = contentRef.current;
    if (!root) return false;
    return stepAmong(stopsIn(root, CHANGED_SELECTOR), direction, "auto");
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
      to: SPEC_ROUTE,
      params,
      search: { ...fileSearch(nextPath), ...cardSearch() },
      state: returnState,
    });
  };

  /** The source half of ↑↓ (T-190 §5): whole file diffs, no file boundaries. */
  const jumpFileDiff = (direction: 1 | -1) => {
    const root = contentRef.current;
    if (!root) return;
    stepAmong(stopsIn(root, FILE_DIFF_SELECTOR), direction, "start");
  };

  /**
   * What ↑↓ step over, and whether there is anything to step over. From v2
   * on they never leave the toolbar (T-190), only grey out; v1 has nothing
   * before it, so they are not drawn at all there (T-801).
   */
  const changeNav = ((): { unit: string; disabled: boolean } => {
    if (sourceDiff)
      return { unit: "file diff", disabled: differing.length < 2 };
    if (!comparing || changedFiles.length === 0) {
      return { unit: "change", disabled: true };
    }
    // A file with no highlighted block of its own — brand new in this
    // version, or untouched by it — steps across file boundaries instead,
    // which is what `jumpChange` falls back to anyway (T-190 §4).
    return {
      unit: changedRanges.length === 0 ? "changed file" : "change",
      disabled: false,
    };
  })();

  // What a step needs is rebuilt on every render; the listener reads it
  // through a ref rather than being torn down and re-attached each time.
  const navRef = useRef({ disabled: true, step: (_direction: 1 | -1) => {} });
  useEffect(() => {
    navRef.current = {
      disabled: version === 1 || changeNav.disabled,
      step: (direction) =>
        sourceDiff ? jumpFileDiff(direction) : jumpChange(direction),
    };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // `event.key` is "N" for shift+n, so the capitals miss on their own.
      if (event.key === "c" && acceptsShortcut(event) && passages.enter()) {
        event.preventDefault();
        return;
      }
      const direction = event.key === "n" ? 1 : event.key === "p" ? -1 : null;
      if (direction === null) return;
      if (navRef.current.disabled) return;
      if (!acceptsShortcut(event)) return;
      event.preventDefault();
      navRef.current.step(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [passages]);

  /**
   * Different from the baseline, and nothing marked: the change is one the
   * rendered document does not show, such as trailing spaces. The rail marks
   * the file M all the same, so the page says where the change went, or the
   * reader takes the unmarked page for a fault (T-383).
   */
  const onlySourceChanged =
    changedRanges.length === 0 &&
    selected !== undefined &&
    baselineBody !== undefined &&
    baselineBody !== selected.body;
  /**
   * The one display toggle that can be refused: a file with nothing marked
   * would fold into a single placeholder over the document the reader came
   * to read.
   */
  const foldDisabled =
    !comparing || selected === undefined || changedRanges.length === 0;
  const foldUnchanged = renderedCompare && !foldDisabled && fold;
  const display: DisplayToggle | null =
    view === "source"
      ? {
          kind: "wrap",
          pressed: wrap,
          onToggle: () => {
            setWrap(!wrap);
            writeDiffWrap(!wrap);
          },
        }
      : version === 1
        ? null
        : {
            kind: "fold",
            pressed: fold,
            disabled: foldDisabled,
            onToggle: () => {
              setFold(!fold);
              writeSpecFold(!fold);
            },
          };

  // Ahead of the cached current version is the cache lagging behind a push,
  // not an old version.
  const isCurrent = version >= spec.current_version;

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
    if (changeNav.disabled) return null;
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
      index: walkCount(
        walkOver(els, sourceDiff, walkRef.current?.index ?? null),
      ),
      total: els.length,
    };
  }, [
    changeNav.disabled,
    sourceDiff,
    changedRanges,
    changedFiles,
    selectedPath,
    stickyTop,
  ]);

  /**
   * In the source diff the rail follows the reader: the file at the line the
   * counter measures against, every file in the stack counted, or the one
   * ↓ stepped onto at the bottom of the page. Above the first file, the
   * first.
   */
  const locateFile = useCallback((): string | undefined => {
    const root = contentRef.current;
    if (root === null) return undefined;
    const walk = walkRef.current;
    if (walk !== null && window.scrollY >= maxScrollY() - BOTTOM_SLACK) {
      const walked = stopsIn(root, FILE_DIFF_SELECTOR)[walk.index];
      const path = walked?.getAttribute("data-file-diff");
      if (path) return path;
    }
    const frames = [
      ...root.querySelectorAll<HTMLElement>(
        "[data-file-diff], [data-file-unchanged]",
      ),
    ];
    const line = usableViewport().top + BOTTOM_SLACK;
    const at =
      frames.findLast((frame) => frame.getBoundingClientRect().top <= line) ??
      frames[0];
    return (
      at?.getAttribute("data-file-diff") ??
      at?.getAttribute("data-file-unchanged") ??
      undefined
    );
  }, []);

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
    onError: (error) => toastFailure("Couldn't resolve the comment", error),
  });

  // Stable, because the document and every chip on it are memoised against
  // them: a fresh closure per render re-renders the lot (T-601).
  const stageRange = useCallback(
    (range: AnchorRange) => {
      if (selected === undefined) return;
      stageComment({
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
    [stageComment, selected, version],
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
          stagedDrafts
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
    for (const draft of stagedDrafts) {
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
  }, [files.data, stagedDrafts, version, isCurrent, draftFilesKey]);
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
    for (const draft of stagedDrafts) {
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
  }, [comments.data, stagedDrafts, placements, selectedPath, version]);

  const sourceComments = useMemo(
    () => [...comments.data.items, ...stagedDrafts],
    [comments.data, stagedDrafts],
  );

  const draftsPlacedAs = (kind: DraftPlacement["kind"]) =>
    stagedDrafts.filter(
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
    <SpecStatusBadge status={spec.review_status} />
  ) : null;
  const newerSearch = versionSearch(spec.current_version);
  const newerInfo = spec.versions.find(
    (v) => v.number === spec.current_version,
  );
  // Held back while the review dialog or the composer is open: the dialog
  // links the newer version itself, and on a phone the toast would sit on
  // the composer.
  const newerToastOpen =
    !isCurrent &&
    newerInfo !== undefined &&
    !finishOpen &&
    staging === null &&
    newerDismissedAt !== spec.current_version;
  useNewerVersionToast({
    open: newerToastOpen,
    current: spec.current_version,
    contentKey: JSON.stringify(newerSearch),
    content: (close) =>
      newerInfo && (
        <NewerVersionCard
          version={newerInfo}
          onClose={close}
          onCover={setNewerCover}
          action={
            <Button size="sm" asChild>
              <SpecLink
                slug={params.slug}
                number={params.number}
                search={newerSearch}
                state={returnState}
              >
                Open <VersionNumber version={spec.current_version} />
                <ArrowRightIcon data-icon="inline-end" aria-hidden />
              </SpecLink>
            </Button>
          }
        />
      ),
    onReaderDismiss: session.setNewerDismissedAt,
  });
  // The same destination, offered where a push lands on an open review.
  const newerVersionLink = isCurrent ? null : (
    <SpecLink
      slug={params.slug}
      number={params.number}
      search={newerSearch}
      state={returnState}
      className="todou-spec-view-newer"
    >
      Review v{spec.current_version}
      <span aria-hidden> →</span>
    </SpecLink>
  );
  const fileTree = (onNavigate?: () => void) => (
    <SpecFileTree
      paths={railPaths}
      status={railStatus}
      renamedFrom={renamedFrom}
      unresolved={unresolvedByPath}
      current={selectedPath}
      locate={sourceDiff ? locateFile : undefined}
      stepped={stepped}
      params={params}
      searchFor={fileSearch}
      loading={comparing && baselineQuery.isPending}
      skeletonRows={files.data.files.length}
      onNavigate={onNavigate}
    />
  );
  /** Rendered or source: while comparing, a new address; off, session state. */
  const changeView = (next: SpecView) => {
    if (!comparing) {
      setOffView(next);
      return;
    }
    // The page's own search params, which is where `navigate` stays right
    // (AGENTS.md, "Navigation is links").
    void navigate({
      to: SPEC_ROUTE,
      params,
      search: { ...viewSearch(next), ...cardSearch() },
      state: returnState,
    });
  };

  return (
    <div className="space-y-4">
      {/* Sticky rather than in-flow: version switching, the change toggles
          and Finish review are all mid-read actions, and a document long
          enough to need them is long enough to have scrolled them away
          (T-178). */}
      <SpecToolbar
        layout={toolbarLayout}
        rail={rail}
        barRef={toolbarRef}
        top={belowHeader(headerHeight)}
        back={backControl}
        close={
          withCollection === null ? undefined : (
            <CollectionCloseLink collection={withCollection} slot="close" />
          )
        }
        identity={identity}
        reviewStatus={reviewStatus}
        fileTree={fileTree}
        slug={slug}
        issueNumber={issueNumber}
        versions={spec.versions}
        version={version}
        versionSearch={versionSearch}
        message={shownMessage(
          spec.versions.find((v) => v.number === version)?.message ?? null,
          version,
        )}
        view={view}
        onViewChange={changeView}
        compare={
          version === 1
            ? null
            : {
                comparing,
                baseline,
                baselineSearch,
                onToggle: toggleComparing,
              }
        }
        display={display}
        nav={
          version === 1
            ? null
            : {
                unit: changeNav.unit,
                disabled: changeNav.disabled,
                onStep: (direction) =>
                  sourceDiff ? jumpFileDiff(direction) : jumpChange(direction),
                measure: measurePosition,
                contentRef,
                fold,
                stepped,
              }
        }
        commentFile={
          stage && {
            disabled: sourceDiff || selected === undefined,
            onClick: () => {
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
            },
          }
        }
        passages={
          canReview && (sourceDiff || selected !== undefined) ? passages : null
        }
        finish={
          canReview
            ? {
                disabled: !isCurrent,
                staged: stagedDrafts.length,
                onClick: () => session.setFinishOpen(true),
              }
            : undefined
        }
      />

      {/* One skeleton behind both presentations: the rail stays put across a
          rendered↔source switch, only its contents change (T-192). */}
      <div className={clsx("grid gap-6", rail && "grid-cols-[260px_1fr]")}>
        {rail && (
          // self-start, or the grid would stretch the rail to the row's
          // height and leave sticky nothing to travel through.
          <div
            style={{
              top: stickyTop + 16,
              maxHeight: `calc(100vh - ${stickyTop + 32}px)`,
            }}
            className="sticky self-start overflow-y-auto overscroll-contain"
          >
            {fileTree()}
          </div>
        )}
        <div className="min-w-0 space-y-4" ref={contentRef}>
          {/* Not in the toolbar, which reaches over the files beside this
              column: they do not scroll, and are not to fade. */}
          <div
            data-header-follow=""
            data-makes-room="gone"
            style={{ top: belowHeader(stickyTop) }}
            className="sticky z-25 -mx-px mb-0 h-0"
          >
            <PinnedEdge />
          </div>
          {sourceDiff && baseline !== null ? (
            <SpecDiff
              slug={slug}
              issueNumber={issueNumber}
              fromVersion={baseline}
              toFiles={files.data.files}
              toVersion={version}
              comments={sourceComments}
              onStage={stage}
              focusPath={search.file}
              wrap={wrap}
              stickyTop={stickyTop}
            />
          ) : (
            <>
              {(fileLevel.length > 0 || fileLevelDrafts.length > 0) && (
                <Card className="todou-spec-thread-card">
                  <CardHeader>
                    <CardTitle>
                      <h2>File comments</h2>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="todou-spec-thread-list">
                    <WholeParagraphs>
                      {fileLevel.map((item) => (
                        <UnplacedComment
                          key={item.comment_id}
                          slug={slug}
                          issueNumber={issueNumber}
                          item={item}
                          onResolve={canResolve ? resolveComment : undefined}
                          resolving={resolve.isPending}
                        />
                      ))}
                      {fileLevelDrafts.map((draft) => (
                        <DraftThread
                          key={draft.id}
                          slug={slug}
                          issueNumber={issueNumber}
                          draft={draft}
                          place="file comment"
                        />
                      ))}
                    </WholeParagraphs>
                  </CardContent>
                </Card>
              )}
              {onlySourceChanged &&
                selected !== undefined &&
                baseline !== null && (
                  <div className="todou-spec-view-notice todou-spec-view-notice--kind-source-only flex flex-wrap items-center">
                    <p>Only the markdown source changed since v{baseline}.</p>
                    <Button asChild size="sm" variant="outline">
                      <SpecLink
                        slug={params.slug}
                        number={params.number}
                        search={specSearchFor({
                          file: selected.path,
                          version,
                          baseline,
                          view: "source",
                        })}
                        state={returnState}
                      >
                        Open the source diff
                      </SpecLink>
                    </Button>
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
                // The sheet the document is read on: a card on the page's
                // ground (orz's Surfaces, T-883).
                <Card className="todou-spec-document block">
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
                      <p className="todou-spec-view-missing">
                        File not found in v{version}.
                      </p>
                    )
                  ) : (
                    <AnnotatedMarkdown
                      source={images}
                      slug={slug}
                      issueNumber={issueNumber}
                      body={selected.body}
                      baselineBody={baselineBody}
                      annotations={displayed}
                      changedRanges={changedRanges}
                      foldUnchanged={foldUnchanged}
                      onStage={canReview ? stageRange : undefined}
                      onEditDraft={editDraft}
                      onRemoveDraft={drafts.remove}
                      onResolve={canResolve ? resolveComment : undefined}
                      resolving={resolve.isPending}
                      compareLabels={compareLabels}
                    />
                  )}
                </Card>
              )}
              {(unplaced.length > 0 || unplacedDrafts.length > 0) && (
                <Card className="todou-spec-thread-card">
                  <CardHeader>
                    <CardTitle>
                      <h2>Comments without a place in v{version}</h2>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="todou-spec-thread-list">
                    <WholeParagraphs>
                      {unplaced.map((item) => (
                        <UnplacedComment
                          key={item.comment_id}
                          slug={slug}
                          issueNumber={issueNumber}
                          item={item}
                          onResolve={canResolve ? resolveComment : undefined}
                          resolving={resolve.isPending}
                        />
                      ))}
                      {unplacedDrafts.map((draft) => (
                        <DraftThread
                          key={draft.id}
                          slug={slug}
                          issueNumber={issueNumber}
                          draft={draft}
                          place={
                            <>
                              <span>{placeOf(draft)}</span>
                              <span className="todou-spec-tag">outdated</span>
                            </>
                          }
                          quoted
                        />
                      ))}
                    </WholeParagraphs>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
      {canReview && <PassageStatus passages={passages} />}

      {staging !== null && (
        <SessionSpecComposer
          key={`${staging.session}:${version}`}
          session={session}
          slug={slug}
          issueNumber={issueNumber}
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

      {canReview && (
        <SessionReviewSubmitDialog
          session={session}
          slug={slug}
          issueNumber={issueNumber}
          currentVersion={version}
          drafts={stagedDrafts}
          outdatedDraftIds={outdatedDraftIds}
          newerVersionLink={newerVersionLink}
          open={finishOpen}
          pendingVerdict={pendingVerdict}
          onSummaryChange={session.setSummary}
          onClose={() => session.setFinishOpen(false)}
          onSubmit={(verdict, onRefused) =>
            submitReview({
              version,
              verdict,
              drafts: stagedDrafts,
              onRefused,
            })
          }
        />
      )}

      {/* Room for the last lines to come out from under the toast. It stays
          once the toast is closed, or a reader at the page's end would see
          the page fall; it only stops being counted. A height and no width:
          the toasts keep off what `useScrollInsets` is told of across from
          them, and this one would keep off its own room, over the last lines. */}
      {!isCurrent && (
        <div
          ref={newerToastOpen ? newerCoverRef : undefined}
          aria-hidden
          data-testid="newer-version-room"
          style={{ height: newerCover, width: 0 }}
        />
      )}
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
    <div className="todou-spec-view-notice todou-spec-view-notice--kind-removed">
      <p>
        <span className="todou-code">{path}</span> was removed in v{version}.
      </p>
      <Button asChild size="sm" variant="outline">
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={search}
          state={returnState}
        >
          Open the source diff
        </SpecLink>
      </Button>
    </div>
  );
}

const placeOf = ({ anchor }: SpecCommentItem | SpecReviewDraft) =>
  `${formatAnchorRange(anchor)} · v${anchor.version}`;

/** A comment the reader has staged, wherever the page draws one. */
function DraftThread({
  slug,
  issueNumber,
  draft,
  place,
  quoted = false,
  className,
}: {
  /** The card the spec belongs to. */
  slug: string;
  issueNumber: number;
  draft: SpecReviewDraft;
  /** Where it is, in the head beside the word "draft". */
  place: ReactNode;
  /** With the words it is about, which are not beside it. */
  quoted?: boolean;
  className?: string;
}) {
  const { session } = useSpecReviewSessionHandle(slug, issueNumber);
  const { remove } = useSpecReviewDrafts(slug, issueNumber);
  return (
    <div className={clsx("todou-spec-thread", className)} data-draft="">
      <div className="todou-spec-thread-head mb-1 flex flex-wrap items-center">
        <span className="todou-spec-thread-draft-mark">draft</span>
        {place}
        <span className="ml-auto" />
        <Button
          size="sm"
          variant="ghost"
          className="todou-spec-thread-button touch:h-field-touch"
          onClick={() => session.editDraft(draft)}
        >
          Edit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="todou-spec-thread-button touch:h-field-touch"
          onClick={() => remove(draft.id)}
        >
          Discard
        </Button>
      </div>
      {quoted && draft.quote !== "" && (
        <blockquote className="todou-spec-thread-quote mb-1 whitespace-pre-wrap">
          {draft.quote}
        </blockquote>
      )}
      <DraftBody inPage>{draft.body}</DraftBody>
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
  /** Absent for a reader who may not resolve. */
  onResolve?: (id: number) => void;
  resolving: boolean;
}) {
  return (
    <div
      className={clsx("todou-spec-thread", COMMENT_SURFACE)}
      data-resolved={item.resolved !== null ? "" : undefined}
    >
      <div className="todou-spec-thread-head mb-1 flex flex-wrap items-baseline">
        <CommentHeaderLine>
          <CommentHeaderIdentity>
            <UserChip user={item.author} />
            <span className={COMMENT_HEADER_ANCHOR}>{placeOf(item)}</span>
          </CommentHeaderIdentity>
          {item.outdated && (
            <span className="todou-spec-tag self-center">outdated</span>
          )}
          <CommentHeaderMeta
            comment={{ slug, issueNumber, id: item.comment_id }}
            createdAt={item.created_at}
          >
            {item.resolved !== null ? (
              <span className="todou-spec-thread-resolved-mark">resolved</span>
            ) : (
              onResolve && (
                <span className={COMMENT_HEADER_WORDS}>
                  <Button
                    size="sm"
                    variant="outline"
                    className="todou-spec-thread-button touch:h-field-touch"
                    disabled={resolving}
                    onClick={() => onResolve(item.comment_id)}
                  >
                    Resolve
                  </Button>
                </span>
              )
            )}
          </CommentHeaderMeta>
        </CommentHeaderLine>
      </div>
      {item.anchor.quote !== "" && (
        <div className="todou-spec-thread-quote mb-1 whitespace-pre-wrap">
          {item.anchor.quote}
        </div>
      )}
      <AnnotationBody
        slug={slug}
        issueNumber={issueNumber}
        annotation={item}
        inPage
      />
    </div>
  );
}

/** What the source draws under a line: a comment, or a draft of one. */
type SourceComment = SpecCommentItem | SpecReviewDraft;
/** In a box: pierre takes a union apart into one type of annotation each. */
type SourceAnnotation = { comment: SourceComment };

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
  comments: SourceComment[];
  onStage?: StageAnchor;
  /** Scroll this file's diff into view — the version card's per-file link (T-59). */
  focusPath?: string;
  wrap: boolean;
  /** Height of the shell header plus the page toolbar (T-178). */
  stickyTop: number;
}) {
  const from = useSuspenseQuery(specFilesQuery(slug, issueNumber, fromVersion));
  const focusRef = useRef<HTMLDivElement>(null);
  // Focused tests and embeds draw this without a router.
  const router = useRouter({ warn: false });
  useEffect(() => {
    if (focusPath === undefined) return;
    const el = focusRef.current;
    if (!el) return;
    // The reader has read on from here since, and is put back there (T-1139).
    if (router && readWindowPlace(router) !== null) return;
    // Top-aligned whether or not the diff would fit: what the reader came for
    // is the path header under the toolbar (T-190 §5).
    revealBlock(el, { mode: "start" });
    // The scroll just set is about to be pushed around: FileDiff lays
    // out asynchronously, so at this point every diff above the target is
    // still ~0px tall and the viewport ends up back at the page top (T-188).
    return holdRevealed(el, el.parentElement ?? el, "start");
  }, [focusPath, router]);
  const entries = useMemo(
    () => diffEntries(from.data.files, toFiles),
    [from.data.files, toFiles],
  );
  const differing = entries.filter(isDifference);
  // The +N −M each diff's header carries, counted as the timeline's version
  // card counts them (T-59), now that pierre's own header is gone.
  const stats = useMemo(() => {
    const before = new Map(from.data.files.map((f) => [f.path, f.body]));
    const after = new Map(toFiles.map((f) => [f.path, f.body]));
    return new Map(
      computeVersionStats(
        {
          added: toFiles.filter((f) => !before.has(f.path)).map((f) => f.path),
          changed: toFiles
            .filter((f) => {
              const old = before.get(f.path);
              return old !== undefined && old !== f.body;
            })
            .map((f) => f.path),
          removed: [...before.keys()].filter((path) => !after.has(path)),
        },
        before,
        after,
      ).map((stat) => [stat.path, stat]),
    );
  }, [from.data.files, toFiles]);

  return (
    <SourcePassages className="space-y-4">
      {differing.length === 0 ? (
        <EmptyState
          orientation="horizontal"
          icon={GitCompareIcon}
          title={`v${fromVersion} and v${toVersion} are identical`}
        />
      ) : (
        onStage !== undefined && (
          <p className="todou-note todou-note--size-xs">
            Drag across line numbers to comment on a range (old side anchors to
            v{fromVersion}, new side to v{toVersion}).
          </p>
        )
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
            stat={stats.get(entry.path)}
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
    </SourcePassages>
  );
}

/** Picks the drawing that fits a file's fate between the two versions. */
function SpecStackEntry({
  slug,
  issueNumber,
  entry,
  stat,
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
  stat: SpecFileStat | undefined;
  fromVersion: number;
  toVersion: number;
  comments: SourceComment[];
  onStage?: StageAnchor;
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
        <p className="todou-spec-file-empty">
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
      stat={stat}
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
  aside,
  stickyTop,
  children,
}: {
  header: ReactNode;
  /** At the header's far end. */
  aside?: ReactNode;
  stickyTop: number;
  children: ReactNode;
}) {
  return (
    <Card className="todou-spec-file">
      <CardHeader
        data-header-follow=""
        data-makes-room=""
        style={{ top: belowHeader(stickyTop) }}
        className="todou-spec-file-head sticky z-20 flex-nowrap items-baseline"
      >
        <span className="min-w-0 break-words">{header}</span>
        {aside !== undefined && (
          <span className="ml-auto shrink-0">{aside}</span>
        )}
        <PinnedEdge />
      </CardHeader>
      {children}
    </Card>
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
  comments: SourceComment[];
  onStage?: StageAnchor;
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
        .map((c) => ({
          lineNumber: c.anchor.line_start ?? 0,
          metadata: { comment: c },
        })),
    [comments, path, oldPath, fromVersion, toVersion],
  );

  return (
    <SpecStackFrame
      header={
        oldPath === undefined ? (
          path
        ) : (
          <>
            <span className="todou-spec-file-from">{oldPath}</span> → {path}
          </>
        )
      }
      stickyTop={stickyTop}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="todou-spec-unchanged flex w-full items-center text-left"
      >
        <ChevronRightIcon className="todou-spec-unchanged-chevron shrink-0" />
        <span className="todou-spec-unchanged-note truncate">{note}</span>
        <span className="todou-spec-unchanged-toggle ml-auto shrink-0">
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
  stat,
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
  stat: SpecFileStat | undefined;
  fromVersion: number;
  toVersion: number;
  comments: SourceComment[];
  onStage?: StageAnchor;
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
  const fileDiff = useMemo(
    () => fileDiffOf(oldFile, newFile),
    [oldFile, newFile],
  );
  const syntaxTheme = usePierreSyntaxTheme();
  const { rootRef, onDrawn } = useSourcePassage({
    path: newPath,
    body: newBody,
    onStage:
      onStage &&
      (({ start, end, old }) =>
        onStage({
          path: old ? oldPath : newPath,
          version: old ? fromVersion : toVersion,
          lineStart: start,
          lineEnd: end,
          colStart: null,
          colEnd: null,
          quote: quoteOf(old ? oldBody : newBody, start, end),
        })),
  });
  const options = useMemo(
    () => ({
      theme: syntaxTheme ?? undefined,
      themeType: PIERRE_THEME_TYPE,
      diffStyle: "unified" as const,
      // The frame's header already names the file; pierre's would say it a
      // second time, right under it.
      disableFileHeader: true,
      // One column of line numbers holds both versions' numbers, and the
      // + / − before each line is what says which version a number counts.
      diffIndicators: "classic" as const,
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      onPostRender: (...drawn: Parameters<typeof redrawOnRemount>) => {
        onDrawn(drawn[1], drawn[2]);
        redrawOnRemount(...drawn);
      },
      unsafeCSS: PIERRE_DIFF_CSS + PASSAGE_ROWS_CSS,
      enableLineSelection: onStage !== undefined,
      onLineSelectionEnd:
        onStage &&
        ((range: SelectedLineRange | null) => {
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
        }),
    }),
    [
      oldPath,
      newPath,
      oldBody,
      newBody,
      fromVersion,
      toVersion,
      onStage,
      onDrawn,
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
          metadata: { comment: c },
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
            <span className="todou-spec-file-from">{oldPath}</span> → {newPath}
          </>
        )
      }
      aside={stat && <StatNumbers stat={stat} />}
      stickyTop={stickyTop}
    >
      {/* Not before the reader's syntax theme is known to pierre: drawn
          in pierre's own colours first, the whole file would be tokenized
          twice. */}
      <div ref={rootRef} className="contents">
        {syntaxTheme !== null && (
          <FileDiff<SourceAnnotation>
            fileDiff={fileDiff}
            options={options}
            lineAnnotations={lineAnnotations}
            renderAnnotation={(annotation) => (
              <DiffAnnotation
                slug={slug}
                issueNumber={issueNumber}
                item={annotation.metadata.comment}
              />
            )}
          />
        )}
      </div>
    </SpecStackFrame>
  );
}

/**
 * One version's file, drawn whole. Three places need it: the source view with
 * nothing to compare against (T-200), and the stack's unchanged and
 * pure-rename blocks once unfolded (T-203).
 *
 * pierre's `File` rather than a diff of the file against itself: identical
 * sides produce zero hunks, and a hunkless `FileDiff` renders its header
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
  lineAnnotations: Array<{ lineNumber: number; metadata: SourceAnnotation }>;
  onStage?: StageAnchor;
  wrap: boolean;
}) {
  const file = useMemo(() => ({ name: path, contents: body }), [path, body]);
  const syntaxTheme = usePierreSyntaxTheme();
  const { rootRef, onDrawn } = useSourcePassage({
    path,
    body,
    onStage:
      onStage &&
      (({ start, end }) =>
        onStage({
          path,
          version,
          lineStart: start,
          lineEnd: end,
          colStart: null,
          colEnd: null,
          quote: quoteOf(body, start, end),
        })),
  });
  const options = useMemo(
    () => ({
      theme: syntaxTheme ?? undefined,
      themeType: PIERRE_THEME_TYPE,
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      disableFileHeader: true,
      unsafeCSS: PASSAGE_ROWS_CSS,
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
        instance: PierreLines & { rerender: () => void },
        phase: "mount" | "update" | "unmount",
      ) => {
        onDrawn(instance, phase);
        if (phase === "unmount" || body.length === 0) return;
        const pre = node.shadowRoot?.querySelector("pre");
        if (pre == null || pre.childElementCount > 0) return;
        instance.rerender();
      },
      enableLineSelection: onStage !== undefined,
      onLineSelectionEnd:
        onStage &&
        ((range: SelectedLineRange | null) => {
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
        }),
    }),
    [path, body, version, onStage, onDrawn, syntaxTheme, wrap],
  );

  // As the diff: not before pierre knows the reader's syntax theme.
  return (
    <div ref={rootRef} className="contents">
      {syntaxTheme !== null && (
        <PierreFile<SourceAnnotation>
          file={file}
          options={options}
          lineAnnotations={lineAnnotations}
          renderAnnotation={(annotation) => (
            <DiffAnnotation
              slug={slug}
              issueNumber={issueNumber}
              item={annotation.metadata.comment}
            />
          )}
        />
      )}
    </div>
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
  onStage?: StageAnchor;
  wrap: boolean;
  /** Height of the shell header plus the page toolbar (T-178). */
  stickyTop: number;
}) {
  // File-level comments have their own strip above and never reach
  // `annotations`.
  const lineAnnotations = useMemo(
    () =>
      annotations.map((a) => ({
        lineNumber: a.start,
        metadata: { comment: a.kind === "comment" ? a.item : a.draft },
      })),
    [annotations],
  );

  return (
    <SourcePassages className="space-y-4">
      {onStage !== undefined && (
        <p className="todou-note todou-note--size-xs">
          Drag across line numbers to comment on a range (anchors to v{version}
          ).
        </p>
      )}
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
    </SourcePassages>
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
  item: SourceComment;
}) {
  if (!("comment_id" in item)) {
    return (
      <DraftThread
        slug={slug}
        issueNumber={issueNumber}
        draft={item}
        place={placeOf(item)}
        className="todou-spec-thread--place-source"
      />
    );
  }
  return (
    <div
      className={clsx(
        "todou-spec-thread todou-spec-thread--place-source",
        COMMENT_SURFACE,
      )}
      data-resolved={item.resolved !== null ? "" : undefined}
    >
      <div className="todou-spec-thread-head mb-1 flex flex-wrap items-baseline">
        <CommentHeaderLine>
          <CommentHeaderIdentity>
            <UserChip user={item.author} />
            <span className={COMMENT_HEADER_ANCHOR}>{placeOf(item)}</span>
          </CommentHeaderIdentity>
          {item.resolved !== null && (
            <span className="todou-spec-thread-resolved-mark">resolved</span>
          )}
          <CommentHeaderMeta
            comment={{ slug, issueNumber, id: item.comment_id }}
            createdAt={item.created_at}
          />
        </CommentHeaderLine>
      </div>
      <AnnotationBody
        slug={slug}
        issueNumber={issueNumber}
        annotation={item}
        inPage
      />
    </div>
  );
}
