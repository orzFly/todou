import { Button } from "@orz/ui/components/button";
import type { ContentSource } from "@orz/ui-content";
import {
  type AttachmentItem,
  AttachmentViewerProvider,
  type FileSource,
  useStoredImageLook,
} from "@orz/ui-content/attachment";
import type { FileResolver, SourceLookup } from "@orz/ui-markdown";
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { Attachment } from "@todou/shared";
import { Maximize2Icon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachmentsQuery,
  attachmentTextQuery,
  useAttachmentAddress,
  useAttachmentDeleted,
  useAttachmentForRef,
} from "@/api/attachments.ts";
import { projectsQuery } from "@/api/queries.ts";
import { AttachmentDocumentEmbed } from "@/components/issue/attachment-embed.tsx";
import {
  AttachmentInlineImage,
  AttachmentRichLink,
  DeletedAttachmentMark,
} from "@/components/issue/attachment-list.tsx";
import {
  AttachmentViewerDialog,
  type ComparePair,
  type DiagramView,
  type ViewerState,
} from "@/components/issue/attachment-viewer.tsx";
import { MarkdownLink } from "@/components/shared/issue-link.tsx";
import {
  CompareLabelsContext,
  type CompareSide,
  MediaCompare,
} from "@/components/shared/media-compare.tsx";
import { isTextEmbedName } from "@/lib/attachment-preview.ts";
import {
  type AttachmentRef,
  opensInBrowserTab,
  parseAttachmentHref,
  viewHrefFromDownload,
} from "@/lib/attachment-refs.ts";

/**
 * One of this card's files as orz's components take it, its text read
 * through the same cache the rest of the page reads it through. `url` is
 * where the bytes are fetched from: the canonical address unless the page
 * drew the file from another one it answers on.
 */
export function attachmentItem(
  attachment: Attachment,
  queryClient: QueryClient,
  url: string = attachment.url,
): AttachmentItem {
  return {
    kind: "file",
    key: attachment.id,
    name: attachment.filename,
    mime: attachment.content_type,
    size: attachment.size,
    url,
    createdAt: attachment.created_at,
    load: () => queryClient.fetchQuery(attachmentTextQuery(url)),
  };
}

/** Where a tab shows the file: /view for what it renders inline (T-201). */
function viewHrefOf(file: FileSource): string | undefined {
  if (file.url === undefined) return undefined;
  return opensInBrowserTab({ content_type: file.mime })
    ? viewHrefFromDownload(file.url)
    : undefined;
}

/** The image look the viewer keeps across reloads, under the key it always had. */
const IMAGE_LOOK_STORAGE_KEY = "todou:image-look:v1";

/**
 * The one attachment viewer for a card's page: a file opened from anywhere
 * below pages through the card's whole list, and the comparisons below page
 * as one set (T-733).
 */
export function CardAttachmentViewer({
  slug,
  issueNumber,
  children,
}: {
  slug: string;
  issueNumber: number;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const attachments = useQuery(attachmentsQuery(slug, issueNumber)).data;
  const [imageLook, setImageLook] = useStoredImageLook(IMAGE_LOOK_STORAGE_KEY);
  const group = useMemo(() => {
    if (attachments === undefined) return undefined;
    const items = attachments.map((a) => attachmentItem(a, queryClient));
    return (file: FileSource) => {
      const index = items.findIndex((item) => item.key === file.key);
      return index < 0 ? null : { items, index };
    };
  }, [attachments, queryClient]);
  return (
    <AttachmentViewerProvider
      viewHref={viewHrefOf}
      group={group}
      imageLook={imageLook}
      onImageLookChange={setImageLook}
    >
      {children}
    </AttachmentViewerProvider>
  );
}

/** What `resolveAttachmentHref` needs to know beyond the address. */
export type AttachmentResolveContext = {
  /** The project being read. */
  slug: string;
  /** The reader's project directory; undefined while it loads. */
  projects?: readonly { id: number; slug: string }[];
  /**
   * The addresses, as `slug/id`, that files on this card answered on in
   * another project before they moved here; undefined while the list loads.
   */
  movedFrom?: ReadonlySet<string>;
};

/**
 * Whether an address is one of this card's files, judged from the address and
 * from what is already known, never by waiting: whether the paragraph around
 * an embed is a `<p>` is decided from the answer during render (T-60).
 *
 * This project's addresses are files. Another project's are files only when
 * a file on this card moved here from that address (T-242); the rest stay
 * plain links. Until the directory and the card's list are in, an address
 * that could still turn out to be a moved file is laid out as one: a link to
 * it is the chip, an embed of it waits, and nothing loads the old address
 * only to be redirected.
 */
export function resolveAttachmentHref(
  href: string,
  { slug, projects, movedFrom }: AttachmentResolveContext,
): FileSource | null {
  const ref = parseAttachmentHref(href);
  if (ref === null) return null;
  const file: FileSource = {
    kind: "file",
    name: ref.name ?? "attachment",
    url: href,
  };
  const project = ref.project;
  const landed =
    project.kind === "slug"
      ? project.slug
      : projects?.find((p) => p.id === project.id)?.slug;
  if (landed === slug) return file;
  if (movedFrom === undefined) return file;
  if (landed === undefined) return projects === undefined ? file : null;
  return movedFrom.has(`${landed}/${ref.id}`) ? file : null;
}

/**
 * What the app knows of an address `resolveAttachmentHref` called a file: the
 * file as this card has it, undefined while that is still being looked up,
 * and `source` itself for a file of this project that is not on this card,
 * drawn as written: the address still works.
 */
function useAttachmentSource(
  slug: string,
  issueNumber: number,
  href: string,
  source: ContentSource,
): ContentSource | null | undefined {
  const queryClient = useQueryClient();
  const ref = parseAttachmentHref(href);
  const address = useAttachmentAddress(ref);
  const found = useAttachmentForRef(slug, issueNumber, address);
  const here = address != null && address.slug === slug;
  // Asked only once the live list has answered without it, so a file that
  // is still here never waits on the second query.
  const deleted = useAttachmentDeleted(
    slug,
    issueNumber,
    found === null && here && ref !== null ? ref.id : null,
  );
  if (source.kind !== "file" || ref === null) return source;
  if (found === undefined) return undefined;
  if (found !== null) {
    // An address written before a move would 301; the canonical one saves
    // every reader the round trip. One already canonical keeps the exact
    // address the author wrote, which may be the /view twin.
    const url = here && ref.id === found.id ? href : found.url;
    return attachmentItem(found, queryClient, url);
  }
  if (!here) return source;
  if (deleted === undefined) return undefined;
  if (deleted !== null) {
    return { ...source, key: ref.id, name: deleted.filename, deleted: true };
  }
  return source;
}

function sourceLookupFor(slug: string, issueNumber: number): SourceLookup {
  return function useSource(href, source) {
    return useAttachmentSource(slug, issueNumber, href, source);
  };
}

/**
 * How the markdown plugins read attachment addresses on this card: one object
 * for links, embeds and image pairs. It changes when the directory or the
 * set of moved files does, which reparses the document and remounts nothing:
 * the plugins' wrappers stay the same functions.
 */
export function useAttachmentResolver(
  slug: string,
  issueNumber: number,
): FileResolver {
  const projects = useQuery(projectsQuery).data;
  const attachments = useQuery(attachmentsQuery(slug, issueNumber)).data;
  // A string, so an upload that moved nothing here keeps the resolver.
  const moved =
    attachments === undefined
      ? undefined
      : attachments
          .flatMap((a) => a.aliases)
          .filter((old) => old.project !== slug)
          .map((old) => `${old.project}/${old.id}`)
          .join(" ");
  const useSource = useMemo(
    () => sourceLookupFor(slug, issueNumber),
    [slug, issueNumber],
  );
  return useMemo(() => {
    const movedFrom =
      moved === undefined
        ? undefined
        : new Set(moved === "" ? [] : moved.split(" "));
    return {
      resolve: (href: string) =>
        resolveAttachmentHref(href, { slug, projects, movedFrom }),
      useSource,
    };
  }, [slug, projects, moved, useSource]);
}

/**
 * The markdown overrides for attachment addresses (T-242).
 *
 * They exist as components rather than as logic inside `markdown-view.tsx`'s
 * override map because resolving an address takes a hook, and that map has
 * to keep its identity across renders — see the T-60 note there.
 *
 * Both pick the id the same way:
 *
 *   const id = found?.id ?? (here ? ref.id : null)
 *
 * where `here` means the reference landed on the project being read. Landing
 * a slug spelling asks nothing, so such an address still renders byte-for-byte
 * as it did before the attachment list arrives. An id spelling waits for the
 * project directory instead, which the surrounding `MarkdownView` has already
 * put in flight; the frame before it answers is the plain link a foreign
 * address has always shown.
 */

type Resolved = {
  /** The attachment id to hand the rich components, or null to stay plain. */
  id: number | null;
  /** True when `address` reached this file by an address it no longer uses. */
  viaAlias: boolean;
  /** The resolved attachment's canonical URL, when there is one. */
  url: string | undefined;
  /** The file was deleted from this card (T-567). */
  deleted: boolean;
};

function useResolved(
  slug: string,
  issueNumber: number,
  ref: AttachmentRef,
): Resolved {
  const address = useAttachmentAddress(ref);
  const found = useAttachmentForRef(slug, issueNumber, address);
  const here = address != null && address.slug === slug;
  // Asked only once the live list has answered without it, so a file that
  // is still here never waits on the second query.
  const deleted = useAttachmentDeleted(
    slug,
    issueNumber,
    found === null && here ? ref.id : null,
  );
  return {
    id: found?.id ?? (here ? ref.id : null),
    viaAlias: found != null && !(here && ref.id === found.id),
    url: found?.url,
    deleted: deleted != null,
  };
}

export function MarkdownAttachmentAnchor({
  slug,
  issueNumber,
  address,
  children,
  ...props
}: ComponentProps<"a"> & {
  slug: string;
  issueNumber: number;
  address: AttachmentRef;
  node?: { children?: Array<{ type: string; value?: string }> };
}): ReactNode {
  const { id, deleted } = useResolved(slug, issueNumber, address);
  if (deleted) {
    return <DeletedAttachmentMark name={address.name ?? "attachment"} />;
  }
  if (id === null) {
    return (
      <MarkdownLink slug={slug} {...props}>
        {children}
      </MarkdownLink>
    );
  }
  return (
    <AttachmentRichLink
      slug={slug}
      issueNumber={issueNumber}
      attachmentId={id}
      href={props.href ?? ""}
      fallbackName={address.name ?? "attachment"}
    >
      {children}
    </AttachmentRichLink>
  );
}

type ImageSize = { width: number; height: number };

/** `onLoad`/`onError` for an `<img>` whose natural size someone is waiting on. */
function sizeHandlers(onSize: ((size: ImageSize | null) => void) | undefined) {
  if (onSize === undefined) return {};
  return {
    onLoad: (e: SyntheticEvent<HTMLImageElement>) =>
      onSize({
        width: e.currentTarget.naturalWidth,
        height: e.currentTarget.naturalHeight,
      }),
    onError: () => onSize(null),
  };
}

export function MarkdownAttachmentImage({
  slug,
  issueNumber,
  address,
  embedded,
  onSize,
  node: _node,
  ...props
}: ComponentProps<"img"> & {
  slug: string;
  issueNumber: number;
  address: AttachmentRef;
  /** Inside a document card already: embeds become links, not nested cards. */
  embedded: boolean;
  /** The natural size once loaded; null when there is nothing to load (T-722). */
  onSize?: (size: ImageSize | null) => void;
  node?: unknown;
}): ReactNode {
  const { id, viaAlias, url, deleted } = useResolved(
    slug,
    issueNumber,
    address,
  );
  useEffect(() => {
    if (deleted) onSize?.(null);
  }, [deleted, onSize]);
  if (deleted) {
    return (
      <DeletedAttachmentMark
        name={address.name ?? (props.alt || "image")}
        className={props.className}
      />
    );
  }
  if (id === null) {
    // biome-ignore lint/a11y/useAltText: alt is forwarded via props when the markdown provides one
    return <img {...props} {...sizeHandlers(onSize)} />;
  }
  // An alias was written when the file lived elsewhere; its canonical URL
  // saves every reader a 301 and is certainly readable from this project.
  // A reference already spelled canonically keeps the exact address the
  // author wrote — it may be the /view twin or carry a different name.
  const src = viaAlias && url !== undefined ? url : (props.src ?? "");
  const name = address.name ?? "";

  if (isTextEmbedName(name)) {
    if (embedded) {
      return (
        <AttachmentRichLink
          slug={slug}
          issueNumber={issueNumber}
          attachmentId={id}
          href={src}
          fallbackName={name}
          className={props.className}
        />
      );
    }
    return (
      <AttachmentDocumentEmbed
        slug={slug}
        issueNumber={issueNumber}
        attachmentId={id}
        href={src}
        fallbackName={name}
        className={props.className}
      />
    );
  }
  return (
    <AttachmentInlineImage
      slug={slug}
      issueNumber={issueNumber}
      attachmentId={id}
      src={src}
      alt={props.alt ?? name}
      // The spec diff marks a swapped image on the `<img>` itself rather
      // than on a wrapper, so the classes have to survive this swap or the
      // decoration is lost (T-223).
      className={props.className}
      onSize={onSize}
    />
  );
}

/** One side of a swap: an attachment when the address names one, else a plain image. */
function SwapSide({
  slug,
  issueNumber,
  src,
  alt,
  onSize,
}: {
  slug: string;
  issueNumber: number;
  src: string;
  alt: string;
  onSize: (size: ImageSize | null) => void;
}) {
  const address = parseAttachmentHref(src);
  if (address === null) {
    return <img src={src} alt={alt} {...sizeHandlers(onSize)} />;
  }
  return (
    <MarkdownAttachmentImage
      slug={slug}
      issueNumber={issueNumber}
      address={address}
      embedded={false}
      src={src}
      alt={alt}
      onSize={onSize}
    />
  );
}

export type CompareEntry = {
  /** Where the comparison sits in the document. */
  anchor: () => HTMLElement | null;
  /** Null while either side has no size, or failed. */
  pair: () => ComparePair | null;
};

type CompareViewer = {
  register: (key: symbol, entry: CompareEntry) => () => void;
  open: (key: symbol) => void;
  /** One diagram, on its own: nothing to page to (T-773). */
  openDiagram: (view: DiagramView) => void;
};

/**
 * The comparisons on one page — images (T-733) and diagrams (T-773) — and the
 * one viewer they open in, so ‹ › there pages through them all in document
 * order.
 */
export const CompareViewerContext = createContext<CompareViewer | null>(null);

export function CompareViewerProvider({
  slug,
  issueNumber,
  children,
}: {
  slug: string;
  issueNumber: number;
  children: ReactNode;
}) {
  const entries = useRef(new Map<symbol, CompareEntry>());
  const [state, setState] = useState<ViewerState | null>(null);
  // Never a new value: the document under the provider must not re-render
  // because a viewer opened over it.
  const [viewer] = useState<CompareViewer>(() => ({
    register: (key, entry) => {
      entries.current.set(key, entry);
      return () => {
        entries.current.delete(key);
      };
    },
    open: (key) => {
      // Taken as the page stands now and kept while the viewer is open.
      const shown = [...entries.current]
        .map(([k, entry]) => ({
          k,
          anchor: entry.anchor(),
          pair: entry.pair(),
        }))
        .filter(
          (e): e is { k: symbol; anchor: HTMLElement; pair: ComparePair } =>
            e.anchor !== null && e.pair !== null,
        )
        .sort((a, b) =>
          a.anchor.compareDocumentPosition(b.anchor) &
          Node.DOCUMENT_POSITION_FOLLOWING
            ? -1
            : 1,
        );
      const index = shown.findIndex((e) => e.k === key);
      if (index < 0) return;
      setState({ compare: shown.map((e) => e.pair), index });
    },
    openDiagram: (view) => setState({ diagram: view }),
  }));
  return (
    <CompareViewerContext.Provider value={viewer}>
      {children}
      <AttachmentViewerDialog
        state={state}
        onNavigate={(index) => setState((s) => s && { ...s, index })}
        onClose={() => setState(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </CompareViewerContext.Provider>
  );
}

/** What the viewer needs of one side beyond its size: name, type, bytes. */
function useSwapTarget(
  slug: string,
  issueNumber: number,
  image: { src: string; alt: string },
) {
  const ref = parseAttachmentHref(image.src);
  const address = useAttachmentAddress(ref);
  const found = useAttachmentForRef(slug, issueNumber, address);
  const here = address != null && address.slug === slug;
  // The address the page drew it from, as MarkdownAttachmentImage picks it,
  // so the viewer reuses the loaded image rather than fetching it again.
  const viaAlias =
    found != null && !(here && ref !== null && ref.id === found.id);
  return {
    src: viaAlias ? found.url : image.src,
    filename: found?.filename ?? (image.alt || "image"),
    contentType: found?.content_type,
    bytes: found?.size,
  };
}

/**
 * A swapped image in the spec comparison (T-722): the image adapter for
 * `MediaCompare`. Each side resolves its address as any markdown image does,
 * so a deleted file shows its mark and a click opens the viewer; the sizes
 * they report are what let the overlay modes line the two up. The head's
 * button opens the pair in the viewer instead, at one zoom (T-733).
 */
export function ImageSwapCompare({
  slug,
  issueNumber,
  before,
  after,
  labels: authored,
  className,
}: {
  slug: string;
  issueNumber: number;
  before: { src: string; alt: string };
  after: { src: string; alt: string };
  /** An author's own names for the sides (T-767), over the page's versions. */
  labels?: { before: string; after: string };
  className?: string;
}) {
  const pageLabels = useContext(CompareLabelsContext);
  const labels = authored ?? pageLabels;
  // undefined until reported; null once it failed.
  const [beforeSize, setBeforeSize] = useState<ImageSize | null>();
  const [afterSize, setAfterSize] = useState<ImageSize | null>();
  const beforeTarget = useSwapTarget(slug, issueNumber, before);
  const afterTarget = useSwapTarget(slug, issueNumber, after);
  const pair: ComparePair | null =
    beforeSize == null || afterSize == null
      ? null
      : {
          before: { ...beforeTarget, label: labels.before, size: beforeSize },
          after: { ...afterTarget, label: labels.after, size: afterSize },
        };

  const viewer = useContext(CompareViewerContext);
  const anchor = useRef<HTMLButtonElement>(null);
  const latest = useRef(pair);
  useLayoutEffect(() => {
    latest.current = pair;
  });
  const [key] = useState(() => Symbol("comparison"));
  useEffect(
    () =>
      viewer?.register(key, {
        anchor: () => anchor.current,
        pair: () => latest.current,
      }),
    [viewer, key],
  );
  // Outside a page that provides one, a comparison views alone.
  const [own, setOwn] = useState<ViewerState | null>(null);
  const side = (
    label: string,
    image: { src: string; alt: string },
    size: ImageSize | null | undefined,
    onSize: (size: ImageSize | null) => void,
  ): CompareSide => ({
    label,
    content: (
      <SwapSide
        slug={slug}
        issueNumber={issueNumber}
        src={image.src}
        alt={image.alt}
        onSize={onSize}
      />
    ),
    size: size ?? null,
    failed: size === null,
  });
  return (
    <>
      <MediaCompare
        before={side(labels.before, before, beforeSize, setBeforeSize)}
        after={side(labels.after, after, afterSize, setAfterSize)}
        align="start"
        backdrop="checker"
        actions={
          <Button
            ref={anchor}
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Open in the viewer"
            title="Open in the viewer"
            className="text-muted-foreground"
            disabled={pair === null}
            onClick={() => {
              if (viewer !== null) viewer.open(key);
              else if (pair !== null) setOwn({ compare: [pair], index: 0 });
            }}
          >
            <Maximize2Icon className="size-3.5" />
          </Button>
        }
        className={className}
      />
      {viewer === null && (
        <AttachmentViewerDialog
          state={own}
          onNavigate={() => {}}
          onClose={() => setOwn(null)}
          slug={slug}
          issueNumber={issueNumber}
        />
      )}
    </>
  );
}
