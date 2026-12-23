import {
  type ContentSource,
  type Dimensions,
  isImageFile,
} from "@orz/ui-content";
import {
  type AttachmentItem,
  AttachmentViewerProvider,
  type AttachmentViewerState,
  type ComparePair,
  DeletedAttachmentMark,
  type FileSource,
  MissingAttachmentMark,
  PendingAttachmentMark,
  useStoredImageLook,
  useViewerCompare,
} from "@orz/ui-content/attachment";
import {
  type CompareSide,
  DEFAULT_COMPARE_LABELS,
  MediaCompare,
} from "@orz/ui-content/compare";
import {
  type FileResolver,
  pairableImage,
  type SourceLookup,
} from "@orz/ui-markdown";
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { Attachment } from "@todou/shared";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachmentsQuery,
  attachmentTextQuery,
  deletedAttachmentsQuery,
  useAttachmentAddress,
  useAttachmentDeleted,
  useAttachmentForRef,
} from "@/api/attachments.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  attachmentAddresses,
  opensInBrowserTab,
  parseAttachmentHref,
  plainAttachmentHref,
  variantHref,
} from "@/lib/attachment-refs.ts";
import {
  useViewerHistory,
  type ViewerAddress,
} from "@/lib/use-viewer-history.ts";
import { namesAttachment } from "@/lib/viewer-history.ts";

/**
 * One of this card's files as orz's components take it, its text read
 * through the same cache the rest of the page reads it through. `url` is the
 * address its embed, Download and raw reads are made from (T-937): the
 * canonical one unless the page drew the file from another it answers on.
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
    dimensions: attachment.dimensions,
    ...attachmentAddresses(url, {
      name: attachment.filename,
      mime: attachment.content_type,
    }),
    createdAt: attachment.created_at,
    load: () => queryClient.fetchQuery(attachmentTextQuery(url)),
  };
}

/**
 * Where a tab shows the file: /view for what it renders inline (T-201), by
 * its name where the page knows no type for it (T-937).
 */
export function viewHrefOf(file: FileSource): string | undefined {
  if (file.url === undefined) return undefined;
  return opensInBrowserTab({ content_type: file.mime, name: file.name })
    ? variantHref(file.url, "view")
    : undefined;
}

/** The image look the viewer keeps across reloads, under the key it always had. */
const IMAGE_LOOK_STORAGE_KEY = "todou:image-look:v1";

/**
 * The one attachment viewer for a card's page: a file opened from anywhere
 * below pages through the card's whole list, and the comparisons below page
 * as one set (T-733). It is held in the browser history, and a card file
 * open in it is named in the address (T-807).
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
  const items = useMemo(
    () => attachments?.map((a) => attachmentItem(a, queryClient)),
    [attachments, queryClient],
  );
  const group = useMemo(() => {
    if (items === undefined) return undefined;
    return (file: FileSource) => {
      const index = items.findIndex((item) => item.key === file.key);
      return index < 0 ? null : { items, index };
    };
  }, [items]);
  const address = useMemo<ViewerAddress<AttachmentViewerState>>(
    () => ({
      attachmentOf: (state) => {
        if (!("items" in state)) return undefined;
        const shown = state.items[state.index];
        if (shown?.kind !== "file" || shown.key === undefined) return undefined;
        return items?.find((item) => item.key === shown.key)?.name;
      },
      valueFor: (name) => {
        if (items === undefined) return null;
        const index = items.findIndex((item) =>
          namesAttachment(name, item.name),
        );
        return index < 0 ? null : { items, index };
      },
    }),
    [items],
  );
  const [state, setState] = useViewerHistory(
    `card:${slug}/${issueNumber}`,
    address,
  );
  return (
    <AttachmentViewerProvider
      viewHref={viewHrefOf}
      group={group}
      state={state}
      onStateChange={setState}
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
  const name = ref.name ?? "attachment";
  const file: FileSource = {
    kind: "file",
    name,
    ...attachmentAddresses(href, { name }),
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
 * drawn from the written address by its name: the address still works.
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
  // A lookup that failed has nothing more to tell: the address is drawn as
  // written, rather than waiting on an answer that is not coming.
  const projectsFailed = useQuery(projectsQuery).isError;
  const listFailed = useQuery(attachmentsQuery(slug, issueNumber)).isError;
  const failed = projectsFailed || listFailed;
  const deletedFailed = useQuery(
    deletedAttachmentsQuery(slug, issueNumber),
  ).isError;
  if (source.kind !== "file" || ref === null) return source;
  if (found === undefined) return failed ? source : undefined;
  if (found !== null) {
    // An address written before a move, or by project id as the resolve pass
    // stores it (T-266), costs every reader a redirect; the canonical one
    // saves the round trip. One already canonical is the address the file's
    // embed, Download and raw reads are made from, whichever use the author
    // wrote it for (T-937).
    const canonical =
      here && ref.project.kind === "slug" && ref.id === found.id;
    const url = canonical ? href : found.url;
    return attachmentItem(found, queryClient, url);
  }
  if (!here) return source;
  if (deleted === undefined) return deletedFailed ? source : undefined;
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

/** An attachment address in a markdown text, up to its download or view segment. */
const ATTACHMENT_ADDRESS =
  /\/api\/projects\/[^/\s"'()<>]+\/attachments\/\d+\/(?:download|view)\b/g;

/** An address's project segment and id, as `ATTACHMENT_ADDRESS` reads them. */
function addressKey(href: string): string | null {
  const ref = parseAttachmentHref(href);
  if (ref === null) return null;
  const project =
    ref.project.kind === "slug" ? ref.project.slug : String(ref.project.id);
  return `${project}/${ref.id}`;
}

/**
 * How the markdown plugins read attachment addresses in `text` on this card:
 * one object for links, embeds and image pairs, or null where there is no
 * card to look files up on.
 *
 * Its identity is what the plugins are rebuilt on, and a rebuilt plugin
 * remounts every element it wraps — paragraphs, list items, links, images.
 * So it changes only when the answer for an address `text` actually holds
 * changes: once the directory and the card's list arrive, another project's
 * address nothing here moved from stops being a file. A card's text that
 * holds none — nearly every one — keeps one resolver from the first render.
 */
export function useAttachmentResolver(
  slug: string | undefined,
  issueNumber: number | undefined,
  text: string,
): FileResolver | null {
  const enabled = slug !== undefined && issueNumber !== undefined;
  const projects = useQuery({ ...projectsQuery, enabled }).data;
  const attachments = useQuery({
    ...attachmentsQuery(slug ?? "", issueNumber ?? 0),
    enabled,
  }).data;
  const refused = useMemo(() => {
    if (slug === undefined) return "";
    const movedFrom =
      attachments === undefined
        ? undefined
        : new Set(
            attachments.flatMap((a) =>
              a.aliases.map((old) => `${old.project}/${old.id}`),
            ),
          );
    const known = { slug, projects, movedFrom };
    const keys = new Set<string>();
    for (const match of text.matchAll(ATTACHMENT_ADDRESS)) {
      const href = match[0];
      if (resolveAttachmentHref(href, known) === null) {
        const key = addressKey(href);
        if (key !== null) keys.add(key);
      }
    }
    return [...keys].sort().join(" ");
  }, [slug, projects, attachments, text]);
  return useMemo(() => {
    if (slug === undefined || issueNumber === undefined) return null;
    const refusedKeys = new Set(refused === "" ? [] : refused.split(" "));
    return {
      resolve: (href: string) => {
        const key = addressKey(href);
        if (key !== null && refusedKeys.has(key)) return null;
        return resolveAttachmentHref(href, { slug });
      },
      useSource: sourceLookupFor(slug, issueNumber),
    };
  }, [slug, issueNumber, refused]);
}

/**
 * Whether an address written in an editor is one the reader pairs as a
 * picture (UI-562), by the test the reader's `imagePairs` puts to it. No card
 * is asked: an editor marks its text as it is typed, and one of a card not
 * filed yet has none. `useSource` is what the reader has too, and never
 * called here: it says a file whose name shows no kind may be a picture.
 */
export const isPairedPicture = pairableImage({
  resolve: (href) => resolveAttachmentHref(href, { slug: "" }),
  useSource: sourceLookupFor("", 0),
});

/** One side of a swap as drawn: its file once known, or why it is not drawn. */
type SwapDrawn =
  | { state: "drawn"; file: FileSource }
  | { state: "pending"; file: FileSource }
  | { state: "missing"; name: string }
  | { state: "deleted"; name: string };

/** One side of any swapped embed, and whether an `<img>` draws it. */
export type SwapSide = SwapDrawn & { picture: boolean };

export function useSwapSide(
  slug: string,
  issueNumber: number,
  image: { src: string; alt: string },
): SwapSide {
  const drawn = useSwapDrawn(slug, issueNumber, image);
  const picture =
    // An address that is no file of the project's is an `<img>` in any text.
    resolveAttachmentHref(image.src, { slug }) === null ||
    isImageFile("file" in drawn ? drawn.file : drawn);
  return { ...drawn, picture };
}

function useSwapDrawn(
  slug: string,
  issueNumber: number,
  image: { src: string; alt: string },
): SwapDrawn {
  const resolved = resolveAttachmentHref(image.src, { slug });
  const asWritten: FileSource = resolved ?? {
    kind: "file",
    name: image.alt || "image",
    url: plainAttachmentHref(image.src, "embed"),
  };
  const answer = useAttachmentSource(slug, issueNumber, image.src, asWritten);
  if (resolved === null) return { state: "drawn", file: asWritten };
  if (answer === undefined) {
    return { state: "pending", file: { ...asWritten, pending: true } };
  }
  if (answer === null) return { state: "missing", name: asWritten.name };
  if (answer.kind !== "file") return { state: "drawn", file: asWritten };
  if (answer.deleted) return { state: "deleted", name: answer.name };
  return {
    state: "drawn",
    file: answer.url === undefined ? { ...answer, url: image.src } : answer,
  };
}

/** The address a side's `<img>` loads; `written` where nothing better is known. */
function swapSrcOf(drawn: SwapDrawn, written: string): string {
  return ("file" in drawn ? drawn.file.url : undefined) ?? written;
}

/** What one side's `<img>` said: its size, or null once it failed. */
type SwapReport = { src: string; size: Dimensions | null };

/**
 * How large to draw a side: as its `<img>` reported, and until then as the
 * server measured the file. A report is kept with its address, so a side
 * moved on to another picture does not keep the last one's size.
 */
function swapSizeOf(
  drawn: SwapDrawn,
  src: string,
  report: SwapReport | undefined,
): Pick<CompareSide, "size" | "loading" | "failed"> {
  if (drawn.state === "missing" || drawn.state === "deleted") {
    return { size: null, failed: true };
  }
  const known = drawn.file.dimensions ?? null;
  if (report?.src !== src) return { size: known, loading: known !== null };
  return { size: report.size ?? known, failed: report.size === null };
}

function SwapImage({
  src,
  alt,
  held,
  onReport,
  anchor,
}: {
  src: string;
  alt: string;
  /** The size it is drawn at until it can say its own; null when unknown. */
  held: Dimensions | null;
  onReport: (report: SwapReport) => void;
  /** Where the comparison sits in the page's order of comparisons. */
  anchor?: RefObject<HTMLImageElement | null>;
}) {
  const loaded = useCallback(
    (img: HTMLImageElement) =>
      onReport({
        src,
        size: { width: img.naturalWidth, height: img.naturalHeight },
      }),
    [src, onReport],
  );
  // An image the browser already holds may have loaded, or failed, before
  // React attached its listeners.
  const ref = useCallback(
    (img: HTMLImageElement | null) => {
      if (anchor !== undefined) anchor.current = img;
      if (!img?.complete) return;
      if (img.naturalWidth > 0) loaded(img);
      else img.decode().catch(() => onReport({ src, size: null }));
    },
    [src, loaded, onReport, anchor],
  );
  return (
    <img
      ref={ref}
      // Lazy only with a size to hold its place, and ahead of `src`: one
      // that took its room on arrival would push away what is being read.
      {...(held !== null && { ...held, loading: "lazy" })}
      referrerPolicy="no-referrer"
      src={src}
      alt={alt}
      draggable={false}
      onLoad={(e) => loaded(e.currentTarget)}
      onError={() => onReport({ src, size: null })}
    />
  );
}

/**
 * A swapped image in the spec comparison (T-722): the baseline's picture and
 * the viewed version's, compared. Each side is looked up as any markdown
 * image on the card is, so a deleted file shows its mark; a click on either
 * opens the pair in the page's viewer, paging through the page's other
 * comparisons in document order (T-733).
 */
export function ImageSwapCompare({
  slug,
  issueNumber,
  before,
  after,
  labels = DEFAULT_COMPARE_LABELS,
  className,
}: {
  slug: string;
  issueNumber: number;
  before: { src: string; alt: string };
  after: { src: string; alt: string };
  labels?: { before: string; after: string };
  className?: string;
}) {
  const beforeSide = useSwapDrawn(slug, issueNumber, before);
  const afterSide = useSwapDrawn(slug, issueNumber, after);
  const [beforeReport, setBeforeReport] = useState<SwapReport>();
  const [afterReport, setAfterReport] = useState<SwapReport>();
  const beforeSrc = swapSrcOf(beforeSide, before.src);
  const afterSrc = swapSrcOf(afterSide, after.src);
  const beforeSize = swapSizeOf(beforeSide, beforeSrc, beforeReport);
  const afterSize = swapSizeOf(afterSide, afterSrc, afterReport);
  const pair: ComparePair | null =
    beforeSide.state !== "drawn" ||
    afterSide.state !== "drawn" ||
    beforeSize.failed ||
    afterSize.failed ||
    beforeSize.size === null ||
    afterSize.size === null
      ? null
      : {
          before: {
            label: labels.before,
            size: beforeSize.size,
            file: beforeSide.file,
          },
          after: {
            label: labels.after,
            size: afterSize.size,
            file: afterSide.file,
          },
        };
  // The new side's picture: drawn whenever the pair can open at all, and
  // inside the comparison, so no wrapper stands between it and the paragraph.
  const anchor = useRef<HTMLImageElement>(null);
  const open = useViewerCompare(pair, anchor);
  const side = (
    label: string,
    alt: string,
    src: string,
    drawn: SwapDrawn,
    sized: ReturnType<typeof swapSizeOf>,
    onReport: (report: SwapReport) => void,
    imageAnchor?: RefObject<HTMLImageElement | null>,
  ): CompareSide => {
    if (drawn.state === "pending") {
      return {
        label,
        size: null,
        content: <PendingAttachmentMark file={drawn.file} />,
      };
    }
    if (drawn.state === "missing" || drawn.state === "deleted") {
      const Mark =
        drawn.state === "missing"
          ? MissingAttachmentMark
          : DeletedAttachmentMark;
      return { label, ...sized, content: <Mark name={drawn.name} /> };
    }
    return {
      label,
      ...sized,
      content: (
        <SwapImage
          src={src}
          alt={alt}
          held={sized.loading || sized.failed ? sized.size : null}
          onReport={onReport}
          anchor={imageAnchor}
        />
      ),
    };
  };
  return (
    <MediaCompare
      before={side(
        labels.before,
        before.alt,
        beforeSrc,
        beforeSide,
        beforeSize,
        setBeforeReport,
      )}
      after={side(
        labels.after,
        after.alt,
        afterSrc,
        afterSide,
        afterSize,
        setAfterReport,
        anchor,
      )}
      onOpen={open}
      className={className}
    />
  );
}
