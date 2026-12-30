import { isTextEmbed, useContentDisplayOf } from "@orz/ui-content";
import {
  AttachmentLinkDownload,
  type FileSource,
} from "@orz/ui-content/attachment";
import {
  attachmentLinks,
  type ElementProps,
  externalLinks,
  type FileResolver,
  imagePairs,
  Markdown,
  type MarkdownPlugin,
  markdownEmbeds,
} from "@orz/ui-markdown";
import { useQuery } from "@tanstack/react-query";
import {
  type ComponentType,
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
} from "react";
import type { PluggableList } from "unified";
import { useOpenExternalLinksInNewTab } from "@/api/prefs.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  refConfigFor,
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "@/api/references.ts";
import {
  useAttachmentResolver,
  viewHrefOf,
} from "@/components/issue/attachment-markdown.tsx";
import {
  IMAGE_GATE,
  IMAGE_GATE_PARAGRAPHS,
  ImageTextProvider,
  InlineTextContext,
} from "@/components/shared/external-image.tsx";
import { MarkdownLink } from "@/components/shared/issue-link.tsx";
import {
  parseAttachmentHref,
  plainAttachmentHref,
} from "@/lib/attachment-refs.ts";
import type { ImageText } from "@/lib/external-content.ts";
import { BELOW_TITLE } from "@/lib/rehype-below-title.ts";
import { remarkIssueRefs } from "@/lib/remark-issue-refs.ts";
import {
  REF_REPEAT_ATTR,
  remarkRefOccurrences,
} from "@/lib/remark-ref-occurrences.ts";
import { takeWholeParagraph } from "@/lib/whole-paragraph.ts";

/**
 * A fence rendered as a diff of two versions (T-343). It keeps `.spec-changed`
 * so the ↑↓ navigation still stops on it, and this marks where the block-level
 * wash is redundant — the diff's own red and green say the same thing per line.
 */
export const FENCE_DIFF_CLASS = "spec-fence-diff";

/** The page a document is read on, for the wrappers that need it. */
type MarkdownPage = {
  slug: string;
  /** The card being read, when there is one. */
  issueNumber?: number;
};

const MarkdownPageContext = createContext<MarkdownPage | null>(null);

/** The page the enclosing `MarkdownView` is read on; null outside a project. */
export function useMarkdownPage(): MarkdownPage | null {
  return useContext(MarkdownPageContext);
}

/**
 * A plugin that belongs to the document it is passed to alone: an embedded
 * document never inherits it. `elements` goes outermost, so its wrappers see
 * an element before every other plugin; `passes` runs after the image pairs
 * are folded, so its marks land on the pair as the reader gets it.
 */
export type MarkdownHost = {
  elements?: MarkdownPlugin;
  passes?: MarkdownPlugin;
};

type MarkdownViewProps = {
  children: string;
  /**
   * Which stored text this is, for the reader to let its outside images in
   * (T-1021), or null for a text that is stored nowhere: its images stay out,
   * with nothing to press. Never left out, so that a new place to read a text
   * cannot forget to say.
   */
  source: ImageText | null;
  /** True where the text is one line of a row: an image in it is part of it. */
  inline?: boolean;
  /** Enables #N → issue link rendering; omit where there is no project. */
  slug?: string;
  /**
   * True for text that has NOT been through the resolve pass — a draft.
   *
   * Stored text carries its references as real links, resolved when it was
   * saved; a bare token still in it is one that did not resolve, and drawing
   * it as a link would put the guess back (T-266). A draft has been through
   * nothing, so its tokens are shown under exactly the anchor the submission
   * will use: this project, this instant.
   *
   * No surface passes it today — the composer is a plain editor with no
   * preview pane. It is the seam one would render through, and what keeps
   * the tokenizer's behaviour under test while the read path stops using it.
   */
  preview?: boolean;
  /**
   * True when the text is a file — a spec document or an attached `.md` — in
   * which a single newline stays a space, as on github.com. Everything else
   * is a message, where it is a line break (T-702).
   */
  document?: boolean;
  /**
   * The card being read: enables attachment references (links, embedded
   * files, image pairs) and marks a reference to this card as current. Omit
   * outside an issue.
   */
  issueNumber?: number;
  /** Plugins for this document alone; keep the object and its plugins stable. */
  host?: MarkdownHost;
  /**
   * Cap a long code block to scroll inside its frame (default). The spec
   * document turns it off: a review reads every line, and an annotation on
   * a line scrolled out of the frame could be neither seen nor selected.
   */
  collapseLongFences?: boolean;
};

/**
 * The reference syntax of a project: the remark passes that turn its refs
 * into links and count repeats. Shared with the spec's baseline tree, which
 * has to parse the old version the way the document is drawn. Stable across
 * renders that change nothing, since a new list reparses the document.
 */
export function useRefRemarkPlugins(
  slug: string | undefined,
  { preview = false } = {},
): PluggableList | null {
  const refQuery = useQuery({
    ...referenceConfigQuery(slug ?? ""),
    enabled: slug !== undefined,
  });
  const directoryQuery = useQuery({
    ...referenceDirectoryQuery,
    enabled: slug !== undefined,
  });
  const readableQuery = useQuery({
    ...projectsQuery,
    enabled: slug !== undefined,
  });
  return useMemo(() => {
    if (slug === undefined) return null;
    const directory = directoryQuery.data;
    const readable = readableQuery.data;
    const config = {
      ...refConfigFor(
        refQuery.data,
        directory == null || readable === undefined
          ? undefined
          : { slugs: readable.map((project) => project.slug), directory },
      ),
      // Draft previews resolve @mentions; stored reading surfaces do not.
      mentions: preview,
    };
    return [
      // Its position relative to frontmatter is not a constraint: issue refs
      // treat frontmatter as opaque regardless of this order.
      [remarkIssueRefs, config, { autolinksOnly: !preview }],
      // Count after tokenization, including the links it just created.
      remarkRefOccurrences,
    ];
  }, [slug, preview, refQuery.data, directoryQuery.data, readableQuery.data]);
}

/**
 * Issue references, permalinks and mentions: `MarkdownLink`'s business. At
 * module scope, so the three queries above arriving one by one reparse the
 * document without remounting a single link (UI-236).
 */
function RefLink({
  Next,
  node,
  ...props
}: ElementProps<"a"> & { Next: ComponentType<ElementProps<"a">> }) {
  const page = useContext(MarkdownPageContext);
  if (page === null) return <Next node={node} {...props} />;
  const repeat =
    (props as Record<string, unknown>)[REF_REPEAT_ATTR] !== undefined;
  // `issueNumber` doubles as "the card being read", which is what lets a
  // reference to it render as "current". Every surface that passes one is
  // reading that very card; one that ever passes an issue number it is NOT
  // on would silently point this rule at the wrong card.
  return (
    <MarkdownLink
      slug={page.slug}
      pageNumber={page.issueNumber}
      repeat={repeat}
      node={node}
      Next={Next}
      {...props}
    />
  );
}

/**
 * Off a card (the comment hover card), an address that names a text file
 * stays a link to it: left an `<img>`, it would draw the browser's broken
 * image icon. Whether it names one is the address's to say.
 */
function TextAttachmentAsLink({
  Next,
  node,
  ...props
}: ElementProps<"img"> & { Next: ComponentType<ElementProps<"img">> }) {
  const target = parseAttachmentHref(props.src);
  if (
    props.src !== undefined &&
    target?.name != null &&
    isTextEmbed({ name: target.name })
  ) {
    return <a href={plainAttachmentHref(props.src, "link")}>{target.name}</a>;
  }
  return <Next node={node} {...props} />;
}

const OFF_CARD_IMAGES: MarkdownPlugin = {
  name: "off-card-images",
  components: { img: TextAttachmentAsLink },
};

/**
 * The attachment addresses that reach a plain `<a>` or `<img>`: another
 * project's on a card, and every one off a card. The page knows no type for
 * them, so the name in the address picks the use (T-937). Innermost, and
 * blind to what `resolver` takes: an image the embeds plugin hands on inside
 * a link already carries its file's address.
 */
function plainAttachments(resolver: FileResolver | null): MarkdownPlugin {
  const own = (href: string) =>
    resolver !== null && resolver.resolve(href) !== null;
  function PlainAttachmentLink({
    Next,
    ...props
  }: ElementProps<"a"> & { Next: ComponentType<ElementProps<"a">> }) {
    const href =
      props.href === undefined || own(props.href)
        ? props.href
        : plainAttachmentHref(props.href, "link");
    return <Next {...props} href={href} />;
  }
  function PlainAttachmentImage({
    Next,
    ...props
  }: ElementProps<"img"> & { Next: ComponentType<ElementProps<"img">> }) {
    const src =
      typeof props.src !== "string" || own(props.src)
        ? props.src
        : plainAttachmentHref(props.src, "embed");
    return <Next {...props} src={src} />;
  }
  return {
    name: "plain-attachments",
    components: { a: PlainAttachmentLink, img: PlainAttachmentImage },
  };
}

/**
 * What stands at the end of a file's name in a text: its download, where a
 * press on the name opens the file. A name that only saves it has nothing
 * beside it, so that a reader knows which of the two a press will do (T-1214).
 *
 * Opened by the viewer, or by the browser at its address, which is all there
 * is while the card's list is on its way: what has the icon in the end has it
 * from the start, and no word is moved by it.
 */
function useDownloadBesideOpen(): (file: FileSource) => ReactNode {
  const displayOf = useContentDisplayOf();
  return useCallback(
    (file) =>
      displayOf(file, "viewer") !== null || viewHrefOf(file) !== undefined ? (
        <AttachmentLinkDownload file={file} />
      ) : null,
    [displayOf],
  );
}

const EXTERNAL_LINKS = externalLinks();

/** A ref, at module scope as every prop of `Markdown` is to be stable. */
function takingWholeParagraphs(root: HTMLDivElement | null) {
  if (root === null) return;
  const onClick = ({ detail }: MouseEvent) => {
    if (detail >= 3) takeWholeParagraph(root);
  };
  root.addEventListener("click", onClick);
  return () => root.removeEventListener("click", onClick);
}

/**
 * todou's markdown: orz's `Markdown` with the project's references, the
 * card's attachments and the reader's link preference plugged in.
 *
 * Memoized, and orz's `Markdown` under it is too: hosts re-render for reasons
 * that never touch the text — each keystroke in the spec composer — and on a
 * long spec a reparse cost a frame or more per key (T-599). Every prop is
 * required to be referentially stable, which is what makes that sound.
 */
export const MarkdownView = memo(function MarkdownView({
  children,
  source,
  inline = false,
  slug,
  preview = false,
  document = false,
  issueNumber,
  host,
  collapseLongFences = true,
}: MarkdownViewProps) {
  const refRemark = useRefRemarkPlugins(slug, { preview });
  const resolver = useAttachmentResolver(slug, issueNumber, children);
  const newTab = useOpenExternalLinksInNewTab();

  const refs = useMemo<MarkdownPlugin | null>(
    () =>
      refRemark === null
        ? null
        : {
            name: "issue-refs",
            remarkPlugins: refRemark,
            components: { a: RefLink },
          },
    [refRemark],
  );
  const action = useDownloadBesideOpen();
  // Each call makes new wrappers, so these follow the resolver, and the
  // app's renderers, which stay what they are.
  const files = useMemo<MarkdownPlugin[]>(
    () =>
      resolver === null
        ? [OFF_CARD_IMAGES]
        : [
            imagePairs(resolver),
            markdownEmbeds({ ...resolver, action }),
            attachmentLinks({ ...resolver, action }),
          ],
    [resolver, action],
  );
  const plain = useMemo(() => plainAttachments(resolver), [resolver]);
  const plugins = useMemo(
    () =>
      [
        IMAGE_GATE,
        host?.elements,
        ...files,
        refs,
        host?.passes,
        newTab ? EXTERNAL_LINKS : null,
        plain,
        IMAGE_GATE_PARAGRAPHS,
        // A document's `#` is the page's title; a message stands under one.
        document ? null : BELOW_TITLE,
      ].filter((plugin): plugin is MarkdownPlugin => plugin != null),
    [host, files, refs, newTab, plain, document],
  );
  const page = useMemo(
    () => (slug === undefined ? null : { slug, issueNumber }),
    [slug, issueNumber],
  );

  return (
    <MarkdownPageContext.Provider value={page}>
      <ImageTextProvider text={source}>
        <InlineTextContext.Provider value={inline}>
          <Markdown
            ref={takingWholeParagraphs}
            plugins={plugins}
            breaks={!document}
            collapseLongFences={collapseLongFences}
          >
            {children}
          </Markdown>
        </InlineTextContext.Provider>
      </ImageTextProvider>
    </MarkdownPageContext.Provider>
  );
});
