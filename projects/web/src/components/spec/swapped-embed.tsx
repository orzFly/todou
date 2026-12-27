import { stripAnsi } from "@orz/ui-ansi/parse";
import {
  FENCE_COLLAPSE_LINES,
  LARGE_DIFF_LINES,
  PIERRE_DIFF_CSS,
  PIERRE_HIGHLIGHTER,
  PIERRE_THEME_TYPE,
  redrawOnRemount,
  usePierreSyntaxTheme,
} from "@orz/ui-code";
import {
  ContentLoading,
  type ContentRenderer,
  ContentRenderers,
  type ContentView,
  downloadUrlOf,
  isHtmlFile,
  isImageFile,
  isMailFile,
  isMarkdownFile,
  isMermaidFile,
  isTextFile,
  TEXT_PREVIEW_MAX_BYTES,
  useContentDepth,
  useContentDisplayOf,
  useContentMaxDepth,
  useSourceText,
} from "@orz/ui-content";
import {
  ContentCopy,
  ContentDownload,
  ContentFrame,
  ContentHeader,
  ContentName,
  ContentOpen,
  ContentSourceToggle,
  type FileSource,
  fileIcon,
  useAttachmentViewer,
  useCanPreview,
  useViewHref,
} from "@orz/ui-content/attachment";
import {
  type ElementProps,
  MARKDOWN_RENDER_MAX_CHARS,
  Markdown,
  type MarkdownPlugin,
  MarkdownPluginsContext,
} from "@orz/ui-markdown";
import { MARKDOWN_SYNTAX_PLUGINS } from "@orz/ui-markdown/lib/markdown-processor";
import { cls } from "@orz/ui-markdown/names";
import { MermaidCompare } from "@orz/ui-mermaid";
import { FileDiff } from "@pierre/diffs/react";
import { countChangedLines } from "@todou/shared";
import { clsx } from "clsx";
import {
  type ComponentType,
  type MouseEvent,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import type { PluggableList } from "unified";
import {
  ImageSwapCompare,
  type SwapSide,
  useSwapSide,
} from "@/components/issue/attachment-markdown.tsx";
import {
  DiagramImages,
  IMAGE_GATE,
  ImageTextProvider,
} from "@/components/shared/external-image.tsx";
import { useRefRemarkPlugins } from "@/components/shared/markdown-view.tsx";
import { useDocumentChanges } from "@/components/spec/use-document-changes.ts";
import { attachmentImages } from "@/lib/external-content.ts";
import { fileDiffOf } from "@/lib/file-diff.ts";
import {
  hasDecorations,
  INS_BLOCK_CLASS,
  rehypeDecorations,
  type SwapPlace,
} from "@/lib/rehype-decorations.ts";
import { rehypeFenceBaselines } from "@/lib/rehype-fence-baselines.ts";
import {
  FOLD_CLASS,
  FOLD_KEY_ATTR,
  rehypeExpandDetails,
  rehypeFoldUnchanged,
} from "@/lib/rehype-fold-unchanged.ts";
import { changedLineRanges, type LineRange } from "@/lib/spec-changes.ts";

const PARAGRAPH = cls("orz-markdown-paragraph");
const EMBED = cls("orz-markdown-embed");

type Embed = ElementProps<"img">;
type Written = { src: string; alt: string };
type Labels = { before: string; after: string };

/** What two text files that replaced one another are compared as. */
type TextSwap = "diagram" | "markdown" | "lines";

/** Drawn line for line, as a card draws it: not as a page, a message or a document. */
function drawnInLines(file: FileSource): boolean {
  return (
    isTextFile(file) &&
    !isImageFile(file) &&
    !isHtmlFile(file) &&
    !isMailFile(file) &&
    !isMarkdownFile(file) &&
    !isMermaidFile(file)
  );
}

/** Null where a comparison of the two texts would say nothing, or cost too much. */
function textSwapOf(before: SwapSide, after: SwapSide): TextSwap | null {
  if (!("file" in before) || !("file" in after)) return null;
  const files = [before.file, after.file];
  // As a card does: a text of unknown size, or a large one, is not read until
  // the reader asks. A file still looked up has no size to go by yet.
  if (
    files.some(
      ({ pending, size }) =>
        !pending && (size === undefined || size > TEXT_PREVIEW_MAX_BYTES),
    )
  ) {
    return null;
  }
  if (files.every(isMermaidFile)) return "diagram";
  if (files.every(isMarkdownFile)) return "markdown";
  return files.every(drawnInLines) ? "lines" : null;
}

/**
 * An embed the compared version replaced (T-722, T-1037): two pictures as
 * their comparison, two texts as what changed between them, and anything else
 * as the old one struck out above the new one, the way an embed that only
 * went or only came is drawn.
 */
export function SwappedEmbed({
  slug,
  issueNumber,
  before,
  after,
  labels,
  place,
  foldUnchanged,
  elements,
  embed,
  Next,
}: {
  slug: string;
  issueNumber: number;
  before: Written;
  after: Written;
  labels: Labels;
  place: SwapPlace;
  foldUnchanged: boolean;
  /** What draws the changes inside an embedded document. */
  elements: MarkdownPlugin;
  /** The new embed, as the document would draw it had nothing been replaced. */
  embed: Embed;
  Next: ComponentType<Embed>;
}) {
  const beforeSide = useSwapSide(slug, issueNumber, before);
  const afterSide = useSwapSide(slug, issueNumber, after);
  // At the depth where an embedded document is a link, so is a changed one.
  const linked = useContentDepth() >= (useContentMaxDepth() ?? 1);
  if (beforeSide.picture && afterSide.picture) {
    return (
      <div className={clsx(EMBED, embed.className)}>
        <ImageSwapCompare
          slug={slug}
          issueNumber={issueNumber}
          before={before}
          after={after}
          labels={labels}
        />
      </div>
    );
  }
  const apart = (
    <OldAndNew
      before={before}
      sides={[beforeSide, afterSide]}
      place={place}
      embed={embed}
      Next={Next}
    />
  );
  const swap =
    linked || place === "inside" ? null : textSwapOf(beforeSide, afterSide);
  if (swap === null || !("file" in beforeSide) || !("file" in afterSide)) {
    return apart;
  }
  return (
    <SwappedText
      slug={slug}
      swap={swap}
      before={beforeSide.file}
      after={afterSide.file}
      labels={labels}
      foldUnchanged={foldUnchanged}
      elements={elements}
      apart={apart}
      same={
        <div className={embed.className}>
          <NewEmbed embed={embed} Next={Next} />
        </div>
      }
      className={embed.className}
    />
  );
}

/**
 * The new embed, marked as new from a paragraph of its own around it, as the
 * old one above it is marked as gone: what draws it has corners and a ground
 * of its own, which a mark on the same element would take away.
 */
function NewEmbed({
  embed,
  Next,
}: {
  embed: Embed;
  Next: ComponentType<Embed>;
}) {
  return (
    <div className={clsx(PARAGRAPH, INS_BLOCK_CLASS)}>
      <Next {...embed} className={undefined} />
    </div>
  );
}

const sourceOf = (side: SwapSide): FileSource =>
  "file" in side ? side.file : { kind: "file", name: side.name };

function OldAndNew({
  before,
  sides,
  place,
  embed,
  Next,
}: {
  before: Written;
  sides: [SwapSide, SwapSide];
  place: SwapPlace;
  embed: Embed;
  Next: ComponentType<Embed>;
}) {
  const displayOf = useContentDisplayOf();
  const old = (
    <Next {...embed} src={before.src} alt={before.alt} className={undefined} />
  );
  // Two links to files stay in the sentence they were written in.
  const inline =
    place === "inside" ||
    (place === "beside" &&
      sides.every((side) => displayOf(sourceOf(side), "document") === null));
  if (inline) {
    return (
      <>
        <del className="spec-del">{old}</del>{" "}
        <ins className="spec-ins">
          <Next {...embed} className={undefined} />
        </ins>
      </>
    );
  }
  return (
    <div className={embed.className}>
      <div className={clsx(PARAGRAPH, "spec-del-structure")}>{old}</div>
      <NewEmbed embed={embed} Next={Next} />
    </div>
  );
}

type TextSwapProps = {
  slug: string;
  before: FileSource;
  after: FileSource;
  labels: Labels;
  foldUnchanged: boolean;
  elements: MarkdownPlugin;
  className?: string;
};

function SwappedText({
  swap,
  apart,
  same,
  ...props
}: TextSwapProps & {
  swap: TextSwap;
  /** The two one above the other, where their texts cannot be compared. */
  apart: ReactNode;
  /** The new file alone, where they say the same. */
  same: ReactNode;
}) {
  const old = useSourceText(props.before);
  const fresh = useSourceText(props.after);
  const texts = { before: old.text, after: fresh.text };
  // Each card says what went wrong with its own file, and retries it.
  if (old.status === "error" || fresh.status === "error") return apart;
  if (texts.before === undefined || texts.after === undefined) {
    return (
      <SwappedFile {...props}>
        <ContentLoading className="p-3" />
      </SwappedFile>
    );
  }
  if (texts.before === texts.after) return same;
  const read = { ...props, from: texts.before, to: texts.after };
  if (swap === "diagram") return <SwappedDiagram {...read} />;
  if (
    swap === "markdown" &&
    Math.max(read.from.length, read.to.length) <= MARKDOWN_RENDER_MAX_CHARS
  ) {
    return <SwappedMarkdown {...read} />;
  }
  return <SwappedLines {...read} apart={apart} same={same} />;
}

type ReadSwapProps = TextSwapProps & { from: string; to: string };

const nameOfSwap = (before: FileSource, after: FileSource) =>
  before.name === after.name ? after.name : `${before.name} → ${after.name}`;

/** The card a swapped file is drawn in: a file's own, named after both. */
function SwappedFile({
  before,
  after,
  to,
  view,
  actions,
  className,
  children,
}: {
  before: FileSource;
  after: FileSource;
  /** The new text, to copy. */
  to?: string;
  /** The view the viewer opens the new file in. */
  view?: ContentView;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const viewer = useAttachmentViewer();
  const canPreview = useCanPreview(after);
  const href = useViewHref(after);
  const downloadUrl = downloadUrlOf(after);
  const open =
    viewer !== null && canPreview
      ? () => viewer.show(after, { view })
      : undefined;
  const Icon = fileIcon(after);
  return (
    <div className={clsx(EMBED, className)}>
      <ContentFrame data-slot="swapped-file">
        <ContentHeader
          icon={<Icon />}
          name={
            <ContentName href={href} onOpen={open}>
              {nameOfSwap(before, after)}
            </ContentName>
          }
        >
          {actions}
          {downloadUrl !== undefined && (
            <ContentDownload name={after.name} href={downloadUrl} />
          )}
          {open !== undefined && <ContentOpen href={href} onOpen={open} />}
          {to !== undefined && <ContentCopy text={to} />}
        </ContentHeader>
        {children}
      </ContentFrame>
    </div>
  );
}

/** A terminal's colours would read as noise between the words of a diff. */
const withoutColours = (text: string) =>
  text.includes("\u001b") ? stripAnsi(text) : text;

function SwappedLines({
  from,
  to,
  apart,
  same,
  ...props
}: ReadSwapProps & { apart: ReactNode; same: ReactNode }) {
  const old = useMemo(() => withoutColours(from), [from]);
  const fresh = useMemo(() => withoutColours(to), [to]);
  const changed = useMemo(() => {
    const { added, removed } = countChangedLines(old, fresh);
    return added + removed;
  }, [old, fresh]);
  if (changed === 0) return same;
  // Every changed line is drawn, and past this many nobody reads them.
  if (changed > LARGE_DIFF_LINES) return apart;
  return (
    <SwappedFile {...props} to={to}>
      <ChangedLines
        before={props.before}
        after={props.after}
        from={old}
        to={fresh}
      />
    </SwappedFile>
  );
}

/** Two texts line by line, a long one without the lines that stayed. */
function ChangedLines({
  before,
  after,
  from,
  to,
}: {
  before: FileSource;
  after: FileSource;
  from: string;
  to: string;
}) {
  const theme = usePierreSyntaxTheme();
  const fileDiff = useMemo(
    () =>
      fileDiffOf(
        { name: before.name, contents: from },
        { name: after.name, contents: to },
      ),
    [before.name, after.name, from, to],
  );
  const short =
    Math.max(from.split("\n").length, to.split("\n").length) <=
    FENCE_COLLAPSE_LINES + 1;
  const options = useMemo(
    () => ({
      theme: theme ?? undefined,
      themeType: PIERRE_THEME_TYPE,
      diffStyle: "unified" as const,
      disableFileHeader: true,
      overflow: "wrap" as const,
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      onPostRender: redrawOnRemount,
      unsafeCSS: PIERRE_DIFF_CSS,
      expandUnchanged: short,
    }),
    [theme, short],
  );
  // Drawn before pierre knows the theme, it would be drawn a second time.
  if (theme === null) return <ContentLoading className="p-3" />;
  return <FileDiff fileDiff={fileDiff} options={options} />;
}

/** A changed diagram is its two versions side by side, as a fence's is (T-724). */
function SwappedDiagram({
  before,
  after,
  from,
  to,
  labels,
  className,
}: ReadSwapProps) {
  const images = useMemo(
    () => attachmentImages(after.url, before.url),
    [after.url, before.url],
  );
  return (
    <div className={clsx(EMBED, className)}>
      <DiagramImages text={images} drawing={`${from}\n\n${to}`}>
        <MermaidCompare
          before={from}
          after={to}
          labels={labels}
          title={nameOfSwap(before, after)}
        />
      </DiagramImages>
    </div>
  );
}

function SwappedMarkdown({
  slug,
  from,
  to,
  foldUnchanged,
  elements,
  ...props
}: ReadSwapProps) {
  const [source, setSource] = useState(false);
  return (
    <SwappedFile
      {...props}
      to={to}
      view={source ? "source" : "rendered"}
      actions={
        <ContentSourceToggle
          on={source}
          onToggle={() => setSource((shown) => !shown)}
        />
      }
    >
      {source ? (
        <ChangedLines
          before={props.before}
          after={props.after}
          from={from}
          to={to}
        />
      ) : (
        <ChangedDocument
          slug={slug}
          before={props.before}
          after={props.after}
          from={from}
          to={to}
          foldUnchanged={foldUnchanged}
          elements={elements}
        />
      )}
    </SwappedFile>
  );
}

const NO_RENDERERS: readonly ContentRenderer[] = [];
const NO_PLUGINS: readonly MarkdownPlugin[] = [];
const NO_RANGES: LineRange[] = [];

/**
 * An embedded document with what changed in it marked, as the document under
 * review marks its own changes. Its blocks carry no source lines: a stamp in
 * here would be taken for a line of the document around (T-1036).
 */
function ChangedDocument({
  slug,
  before,
  after,
  from,
  to,
  foldUnchanged,
  elements,
}: {
  slug: string;
  before: FileSource;
  after: FileSource;
  from: string;
  to: string;
  foldUnchanged: boolean;
  elements: MarkdownPlugin;
}) {
  const host = useContext(MarkdownPluginsContext) ?? NO_PLUGINS;
  const maxDepth = useContentMaxDepth() ?? 1;
  const refRemark = useRefRemarkPlugins(slug);
  const remarkPlugins = useMemo<PluggableList>(
    () => [...MARKDOWN_SYNTAX_PLUGINS, ...(refRemark ?? [])],
    [refRemark],
  );
  const { changes, fenceBaselines } = useDocumentChanges(
    to,
    from,
    remarkPlugins,
  );
  const changedRanges = useMemo(() => changedLineRanges(from, to), [from, to]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const plugins = useMemo(() => {
    const interest = { changedRanges, annotationRanges: NO_RANGES };
    const passes: PluggableList = [
      [rehypeDecorations, changes],
      [rehypeExpandDetails, interest],
    ];
    // With nothing marked, all of it would fold into one line.
    if (foldUnchanged && (changedRanges.length > 0 || hasDecorations(changes)))
      passes.push([
        rehypeFoldUnchanged,
        { ...interest, expanded, keepHeading: true },
      ]);
    if (fenceBaselines !== undefined && fenceBaselines.size > 0)
      passes.push([rehypeFenceBaselines, { baselines: fenceBaselines }]);
    return [
      // The gate goes first in every document, ahead of whatever draws an image.
      ...host.flatMap((plugin) =>
        plugin === IMAGE_GATE ? [plugin, elements] : [plugin],
      ),
      { name: "swapped-passes", inherited: false, rehypePlugins: passes },
    ];
  }, [
    host,
    elements,
    changes,
    fenceBaselines,
    changedRanges,
    foldUnchanged,
    expanded,
  ]);
  const images = useMemo(
    () => attachmentImages(after.url, before.url),
    [after.url, before.url],
  );
  const onClick = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const key = event.target
      .closest(`.${FOLD_CLASS}`)
      ?.getAttribute(FOLD_KEY_ATTR);
    if (key === null || key === undefined) return;
    // The document around names its own folds the same way.
    event.stopPropagation();
    setExpanded((prev) => new Set([...prev, key]));
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click only delegates to the fold placeholders
    // biome-ignore lint/a11y/useKeyWithClickEvents: the placeholders are real <button>s, which answer Enter and Space by firing this same click
    <div className="p-3" onClick={onClick}>
      {/* A document drawn by `<Content>` is one level deep already; this one
          is not drawn by it, so its own embeds are held to one level less. */}
      <ContentRenderers renderers={NO_RENDERERS} maxDepth={maxDepth - 1}>
        <ImageTextProvider text={images}>
          <Markdown plugins={plugins} collapseLongFences={false}>
            {to}
          </Markdown>
        </ImageTextProvider>
      </ContentRenderers>
    </div>
  );
}
