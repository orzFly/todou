import { cn } from "@orz/ui";
import { SelectSlot } from "@orz/ui/components/checkbox";
import { List, ListItem } from "@orz/ui/components/list";
import { useSelection } from "@orz/ui/hooks/use-selection";
import { useSweepSelect } from "@orz/ui/hooks/use-sweep-select";
import { useQuery } from "@tanstack/react-query";
import {
  AppWindowIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  FileArchiveIcon,
  FileHeadphoneIcon,
  FileIcon,
  FilePlayIcon,
  FileTextIcon,
  FileXIcon,
  ImageIcon,
  PaperclipIcon,
} from "lucide-react";
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { attachmentsQuery, useAttachmentDeleted } from "@/api/attachments.ts";
import { useBoxedRefLinks } from "@/api/prefs.ts";
import { AttachmentBulkActions } from "@/components/issue/attachment-bulk.tsx";
import { AttachmentDeleteButton } from "@/components/issue/attachment-delete.tsx";
import {
  AttachmentViewerDialog,
  type ViewerState,
  viewerStateFor,
} from "@/components/issue/attachment-viewer.tsx";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";
import {
  RICH_CHIP_ICON,
  RICH_CHIP_LABEL,
  RICH_CHIP_SKIN,
  RICH_CHIP_STRUCTURE,
} from "@/components/shared/rich-chip.ts";
import {
  formatSize,
  isArchiveFile,
  isAudioFile,
  isHtmlDocument,
  isTextDocument,
  isVideoFile,
  type PreviewTarget,
  previewKind,
} from "@/lib/attachment-preview.ts";
import { attachmentAnchorHref, attachmentHref } from "@/lib/attachment-refs.ts";

/** Modifier-clicks (new tab, forced download) keep native link behavior. */
function isPlainLeftClick(e: MouseEvent): boolean {
  return !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
}

/**
 * One table behind every attachment icon on the page — body list, sidebar,
 * markdown rich link and timeline row — so a file cannot wear two hats in
 * one viewport.
 *
 * The three binary kinds are tested last, after the three that were here
 * first: only files that fall through to `FileIcon` today can move. `.ts` is
 * why that ordering is load-bearing rather than merely cautious — it is a
 * TypeScript source and an MPEG transport stream, and `isTextDocument` has
 * to get the first look at it.
 */
export function attachmentIcon(attachment: {
  filename: string;
  content_type?: string;
}) {
  if (previewKind(attachment) === "image") return ImageIcon;
  if (isHtmlDocument(attachment)) return AppWindowIcon;
  if (isTextDocument(attachment)) return FileTextIcon;
  if (isArchiveFile(attachment)) return FileArchiveIcon;
  // `FileHeadphone` and `FilePlay` are lucide's current names for the audio
  // and video file glyphs; `FileAudio` and `FileVideo` still import, as
  // aliases, but render under the new names — which is what the class in the
  // DOM says, and what the tests therefore have to match.
  if (isAudioFile(attachment)) return FileHeadphoneIcon;
  if (isVideoFile(attachment)) return FilePlayIcon;
  return FileIcon;
}

/** Rows a folded list keeps on screen — its newest end. */
const CAP = 5;
/**
 * Below this many hidden rows, folding is a worse deal than the scroll it
 * saves: the toggle is a row of its own and as tall as one (37px), so hiding
 * one row saves nothing at all and hiding two saves a single row's height,
 * both at the price of a click and of the section changing shape the moment
 * a sixth file arrives.
 */
const MIN_HIDDEN = 3;

/**
 * Attachment list for an issue. Every row is a real link (so copy-link and
 * middle-click keep working), pointing at /view for types a tab renders and
 * /download otherwise (T-201) — hence the separate download icon, which is
 * the only way left to save a viewable file. A plain click on anything
 * previewable (image, HTML, in-limit text) is hijacked into the viewer,
 * anything else falls through to the browser. The viewer pages across the
 * whole list (T-58).
 */
export function AttachmentList({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  // Not persisted anywhere: expanding is "show me now", not a preference.
  const [expanded, setExpanded] = useState(false);
  // Where a mouse is, which shows that row's box (or the header's), as the
  // icon gives way to it.
  const [hovered, setHovered] = useState<number | "head" | null>(null);
  const hover = (key: number | "head") => ({
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== "touch") setHovered(key);
    },
    onPointerLeave: () => setHovered((now) => (now === key ? null : now)),
  });
  const items = attachments.data ?? [];
  const ids = useMemo(
    () => (attachments.data ?? []).map((a) => a.id),
    [attachments.data],
  );
  const selection = useSelection(ids);
  const sweep = useSweepSelect({
    isSelected: selection.isSelected,
    paint: selection.paint,
    parse: Number,
  });
  if (items.length === 0) return null;
  // One file has its own download and delete on its row already.
  const selectable = items.length > 1;

  const collapsible = items.length >= CAP + MIN_HIDDEN;
  const folded = collapsible && !expanded;
  // The fold takes the head off an unchanged ascending list rather than
  // reversing it: the same array is what `attach list`, the `attached …`
  // events and the viewer's previous/next all page through, and a list that
  // reads newest-first here would contradict every one of them.
  const shown = folded ? items.slice(-CAP) : items;
  const hiddenBefore = items.length - shown.length;

  return (
    <section className="rounded-lg border" id="attachments">
      {/* The paperclip's cell is 16px, `px-3` and `gap-x-2` like a row's
          icon cell and the label's padding, so the clip, every file icon and
          every box sit on one vertical line (T-732). */}
      <div
        className="flex flex-wrap items-center gap-x-2 border-b bg-muted/40 px-3 py-1.5 text-sm"
        {...hover("head")}
      >
        {selectable ? (
          <SelectSlot
            icon={<PaperclipIcon className="size-3.5 text-muted-foreground" />}
            revealed={hovered === "head"}
            aria-label="select all attachments"
            checked={
              selection.state === "all"
                ? true
                : selection.state === "some"
                  ? "indeterminate"
                  : false
            }
            onCheckedChange={selection.toggleAll}
          />
        ) : (
          <span className="inline-grid size-4 shrink-0 place-items-center">
            <PaperclipIcon className="size-3.5 text-muted-foreground" />
          </span>
        )}
        <span className="font-medium">Attachments</span>
        <span className="text-muted-foreground">{items.length}</span>
        {selectable && (
          <AttachmentBulkActions
            slug={slug}
            issueNumber={issueNumber}
            items={items}
            selection={selection}
          />
        )}
      </div>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center gap-1 border-b px-3 py-2 text-xs text-muted-foreground hover:bg-muted/40 hover:text-foreground"
          data-testid="attachment-fold-toggle"
        >
          {folded ? (
            <>
              <ChevronDownIcon className="size-3.5" />
              Show {items.length - CAP} more
            </>
          ) : (
            <>
              <ChevronUpIcon className="size-3.5" />
              Show less
            </>
          )}
        </button>
      )}
      <ul
        className="divide-y"
        onPointerDownCapture={
          selectable ? sweep.onPointerDownCapture : undefined
        }
      >
        {shown.map((attachment, shownIndex) => {
          // The viewer pages through the whole list, so a row hands it its
          // place in `items` — the fold's offset put the first visible row
          // somewhere in the middle.
          const index = shownIndex + hiddenBefore;
          const Icon = attachmentIcon(attachment);
          const icon = (
            <Icon
              className="size-4 shrink-0 text-muted-foreground"
              data-attachment-icon=""
            />
          );
          return (
            <li
              key={attachment.id}
              data-sweep-key={selectable ? attachment.id : undefined}
              {...hover(attachment.id)}
              className={cn(
                "flex items-center hover:bg-muted/40",
                selection.isSelected(attachment.id) &&
                  "bg-primary/10 hover:bg-primary/10",
              )}
            >
              {selectable && (
                // The label is the hit area: the whole left gutter, row
                // height, rather than a 16px box beside a link. The file's
                // icon lives in it, standing for "not selected", so a tap on
                // the icon selects on touch too (T-732).
                <label
                  htmlFor={`attachment-select-${attachment.id}`}
                  data-sweep-start=""
                  className="flex shrink-0 cursor-pointer items-center self-stretch pr-2 pl-3"
                >
                  <SelectSlot
                    icon={icon}
                    revealed={hovered === attachment.id}
                    id={`attachment-select-${attachment.id}`}
                    aria-label={`select ${attachment.filename}`}
                    checked={selection.isSelected(attachment.id)}
                    // onClick rather than onCheckedChange: only the click
                    // carries shiftKey, and it fires for Space as well.
                    onClick={(e) =>
                      selection.toggle(attachment.id, { extend: e.shiftKey })
                    }
                  />
                </label>
              )}
              <a
                href={attachmentAnchorHref(attachment)}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 py-2 text-sm",
                  !selectable && "pl-3",
                )}
                onClick={(e) => {
                  if (previewKind(attachment) !== null && isPlainLeftClick(e)) {
                    e.preventDefault();
                    setViewer({ items, index });
                  }
                }}
              >
                {!selectable && icon}
                <span className="truncate font-medium hover:underline">
                  {attachment.filename}
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {formatSize(attachment.size)}
                </span>
                {/* Hidden below `sm`: the whole section is ~360px there, and
                    a third right-hand column would eat the filename, which is
                    the one thing on the row nothing else replaces. */}
                <span
                  className="hidden shrink-0 text-xs text-muted-foreground sm:inline"
                  title={attachment.created_at}
                >
                  <time dateTime={attachment.created_at}>
                    {new Date(attachment.created_at).toLocaleString()}
                  </time>
                </span>
              </a>
              <a
                href={attachment.url}
                download={attachment.filename}
                aria-label={`download ${attachment.filename}`}
                className="shrink-0 py-2 pr-3 pl-2 text-muted-foreground hover:text-foreground"
              >
                <DownloadIcon className="size-3.5" />
              </a>
              <AttachmentDeleteButton
                slug={slug}
                issueNumber={issueNumber}
                attachment={attachment}
              />
            </li>
          );
        })}
      </ul>
      <AttachmentViewerDialog
        state={viewer}
        onNavigate={(index) =>
          setViewer((prev) => (prev === null ? prev : { ...prev, index }))
        }
        onClose={() => setViewer(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </section>
  );
}

/** Rows the sidebar shows — four fit beside the section's own heading. */
const SIDEBAR_CAP = 4;

/**
 * "Attachments" sidebar section (T-369), in the shape of `SpecSidebarSection`
 * next door: the newest few files, sticky beside a long timeline, so the
 * mockup someone attached at the top of the card is still one click away at
 * comment forty. The body section keeps the full list — 240px has no room
 * for a size or a download button — and the heading jumps to it.
 */
export function AttachmentSidebarSection({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const items = attachments.data ?? [];
  if (items.length === 0) return null;

  // Same ascending order as the body section, tail first on screen: one list
  // read two ways in one viewport is a mental model too many.
  const shown = items.slice(-SIDEBAR_CAP);
  const hiddenBefore = items.length - shown.length;

  return (
    <SidebarSection
      name="attachments"
      testId="attachment-sidebar"
      title={
        <a href="#attachments">
          Attachments <span className="normal-case">{items.length}</span>
        </a>
      }
    >
      <List purpose="collection">
        <ul>
          {shown.map((attachment, shownIndex) => {
            const Icon = attachmentIcon(attachment);
            return (
              <ListItem asChild key={attachment.id}>
                <li>
                  <a
                    href={attachmentAnchorHref(attachment)}
                    title={attachment.filename}
                    className="flex items-center gap-1.5 rounded-item px-1.5 py-1 hover:bg-muted"
                    onClick={(e) => {
                      if (
                        previewKind(attachment) !== null &&
                        isPlainLeftClick(e)
                      ) {
                        e.preventDefault();
                        setViewer({
                          items,
                          index: shownIndex + hiddenBefore,
                        });
                      }
                    }}
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-ui-sm">
                      {attachment.filename}
                    </span>
                  </a>
                </li>
              </ListItem>
            );
          })}
        </ul>
      </List>
      {/* Only while this list is short of the full set — `hiddenBefore`, not
          the body panel's own fold, which starts three files later: between
          five and seven files the body stays unfolded while the sidebar has
          already dropped some, and that is exactly when this row is needed.

          A real anchor, so middle-click and ⌘-click behave. The landing is
          not swallowed by the floating title bar: `useScrollInsets` writes
          its height into `scroll-padding-top`, which native anchor jumps
          already honour. */}
      {hiddenBefore > 0 && (
        <a
          href="#attachments"
          className="text-ui-sm text-muted-foreground hover:underline"
        >
          All {items.length} ↓
        </a>
      )}
      <AttachmentViewerDialog
        state={viewer}
        onNavigate={(index) =>
          setViewer((prev) => (prev === null ? prev : { ...prev, index }))
        }
        onClose={() => setViewer(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </SidebarSection>
  );
}

/**
 * Inline filename link for "attached …" timeline events. The event payload
 * carries only id/filename, so content type and canonical URL come from the
 * issue's attachments query (already cached by AttachmentList).
 *
 * Plain on purpose (T-371): no chip border and no `title`, the latter
 * because `ListGroup` hangs the row's exact timestamp off the `<li>` and a
 * `title` here would cover it over the filename. The type icon is the one
 * thing it borrows from the rich link (T-401), so the row reads like the
 * `referenced` rows beside it.
 */
export function AttachmentEventLink({
  slug,
  issueNumber,
  attachmentId,
  filename,
}: {
  slug: string;
  issueNumber: number;
  attachmentId: number;
  filename: string;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const attachment = attachments.data?.find((a) => a.id === attachmentId);
  const deleted = useAttachmentDeleted(
    slug,
    issueNumber,
    attachment === undefined ? attachmentId : null,
  );
  const url = attachment
    ? attachmentAnchorHref(attachment)
    : attachmentHref(slug, attachmentId, filename);
  // The filename alone already answers most types, so the icon is right on
  // the first frame instead of changing once the query lands.
  const Icon = attachmentIcon(attachment ?? { filename });

  if (deleted) {
    return (
      <span
        className="font-medium text-muted-foreground line-through"
        data-attachment-deleted=""
      >
        <Icon aria-hidden className="mr-0.5 inline size-3.5 align-middle" />
        {filename}
      </span>
    );
  }
  return (
    <>
      <a
        href={url}
        className="font-medium text-foreground/80 hover:underline"
        onClick={(e) => {
          if (
            attachment &&
            previewKind(attachment) !== null &&
            isPlainLeftClick(e)
          ) {
            e.preventDefault();
            setViewer(
              viewerStateFor(
                attachments.data ?? [],
                attachments.data?.findIndex((a) => a.id === attachmentId) ?? -1,
                attachment,
              ),
            );
          }
        }}
      >
        {/* Written out rather than shared with the `IssueLink` beside it:
            `rich-chip.ts` is fenced off from timeline rows (T-359), and a
            constant read from both ends would turn "the two row kinds line
            up" into an assertion that cannot fail. The test pins the two
            literals equal instead. */}
        <Icon aria-hidden className="mr-0.5 inline size-3.5 align-middle" />
        {filename}
      </a>
      <AttachmentViewerDialog
        state={viewer}
        onNavigate={(index) =>
          setViewer((prev) => (prev === null ? prev : { ...prev, index }))
        }
        onClose={() => setViewer(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </>
  );
}

/**
 * Rich attachment link for markdown bodies: `[text](…/download/name)`.
 * Resolves the full attachment from the issue's query when it can; until
 * then the URL and link text carry enough to stay a working download link.
 */
export function AttachmentRichLink({
  slug,
  issueNumber,
  attachmentId,
  href,
  fallbackName,
  children,
  className,
}: {
  slug: string;
  issueNumber: number;
  attachmentId: number;
  href: string;
  fallbackName: string;
  children?: ReactNode;
  className?: string;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const boxed = useBoxedRefLinks();
  const attachment = attachments.data?.find((a) => a.id === attachmentId);
  const target: PreviewTarget = attachment ?? {
    filename: fallbackName,
    url: href,
  };
  const Icon = attachmentIcon(target);

  return (
    <>
      <a
        href={attachment ? attachmentAnchorHref(attachment) : href}
        // The label shares the chip's truncating child, so a long filename is
        // cut where it used to wrap and stay whole.
        title={attachment?.filename ?? fallbackName}
        className={cn(
          RICH_CHIP_STRUCTURE,
          boxed ? RICH_CHIP_SKIN : "hover:underline",
          className,
        )}
        onClick={(e) => {
          if (previewKind(target) !== null && isPlainLeftClick(e)) {
            e.preventDefault();
            setViewer(
              viewerStateFor(
                attachments.data ?? [],
                attachments.data?.findIndex((a) => a.id === attachmentId) ?? -1,
                target,
              ),
            );
          }
        }}
      >
        <Icon className={RICH_CHIP_ICON} />
        <span className={RICH_CHIP_LABEL}>
          {children ?? attachment?.filename ?? fallbackName}
        </span>
      </a>
      <AttachmentViewerDialog
        state={viewer}
        onNavigate={(index) =>
          setViewer((prev) => (prev === null ? prev : { ...prev, index }))
        }
        onClose={() => setViewer(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </>
  );
}

/**
 * Inline embedded image for markdown bodies: `![alt](…/download/name)`.
 * The download URL serves the bytes either way; this only adds the
 * click-to-view affordance on top of the plain <img>.
 */
export function AttachmentInlineImage({
  slug,
  issueNumber,
  attachmentId,
  src,
  alt,
  className,
  onSize,
}: {
  slug: string;
  issueNumber: number;
  attachmentId: number;
  src: string;
  alt: string;
  /**
   * Classes the markdown pipeline put on the `<img>` before this component
   * replaced it. Dropping them would drop the spec diff's decorations, which
   * are painted on the element itself rather than on a wrapper (T-223).
   */
  className?: string;
  /** The natural size once loaded; null when it failed to (T-722). */
  onSize?: (size: { width: number; height: number } | null) => void;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const attachment = attachments.data?.find((a) => a.id === attachmentId);
  const target: PreviewTarget = attachment ?? {
    filename: alt !== "" ? alt : "image",
    url: src,
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: zoom is a mouse affordance; the viewer dialog's links stay keyboard-reachable */}
      <img
        src={src}
        alt={alt}
        className={cn("cursor-zoom-in", className)}
        onLoad={
          onSize &&
          ((e) =>
            onSize({
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            }))
        }
        onError={onSize && (() => onSize(null))}
        onClick={() =>
          setViewer(
            viewerStateFor(
              attachments.data ?? [],
              attachments.data?.findIndex((a) => a.id === attachmentId) ?? -1,
              target,
            ),
          )
        }
      />
      <AttachmentViewerDialog
        state={viewer}
        onNavigate={(index) =>
          setViewer((prev) => (prev === null ? prev : { ...prev, index }))
        }
        onClose={() => setViewer(null)}
        slug={slug}
        issueNumber={issueNumber}
      />
    </>
  );
}

/**
 * Where a body links a file that was deleted from this card (T-567): the
 * name it was linked under, struck through, with the word a broken image
 * would otherwise leave the reader to guess.
 */
export function DeletedAttachmentMark({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded border border-dashed px-1.5 text-sm text-muted-foreground",
        className,
      )}
      data-attachment-deleted=""
    >
      <FileXIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="line-through">{name}</span>
      <span>deleted</span>
    </span>
  );
}
