import { List, ListItem } from "@orz/ui/components/list";
import { isPlainClick } from "@orz/ui/lib/link";
import type { FileLike } from "@orz/ui-content";
import {
  AttachmentList as FileList,
  type FileSource,
  fileIcon,
  useAttachmentViewer,
  useCanPreview,
} from "@orz/ui-content/attachment";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Attachment } from "@todou/shared";
import { clsx } from "clsx";
import { DownloadIcon } from "lucide-react";
import { useMemo } from "react";
import { attachmentsQuery, useAttachmentDeleted } from "@/api/attachments.ts";
import {
  AttachmentDownloadAll,
  AttachmentSelectionActions,
} from "@/components/issue/attachment-bulk.tsx";
import { AttachmentDeleteButton } from "@/components/issue/attachment-delete.tsx";
import { attachmentItem } from "@/components/issue/attachment-markdown.tsx";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";
import { RICH_CHIP_SKIN } from "@/components/shared/rich-chip.ts";
import {
  attachmentAnchorHref,
  attachmentHref,
  opensInBrowserTab,
} from "@/lib/attachment-refs.ts";

/**
 * The icon a file wears wherever todou draws one of its own rows beside
 * orz's: the table orz's list, chips and cards use, so a file cannot wear
 * two hats in one viewport.
 */
export function attachmentIcon(attachment: {
  filename: string;
  content_type?: string;
}) {
  const file: FileLike = {
    name: attachment.filename,
    mime: attachment.content_type,
  };
  return fileIcon(file);
}

/**
 * The card's attachments, as orz's list drawn as a card of its own on the
 * page's ground, closed to its header line on every visit: the line names the
 * files, so the description and the timeline stay a glance apart. A link to
 * `#attachments` (the sidebar's) opens it. Open, each row is a real link with
 * its own download, a plain click on anything the viewer draws opening the
 * page's viewer across the whole list. Several files can be selected to
 * download as one archive or delete together; nothing selected, the header
 * downloads them all.
 */
export function AttachmentList({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const attachments = useQuery(attachmentsQuery(slug, issueNumber));
  const queryClient = useQueryClient();
  const data = attachments.data;
  const byKey = useMemo(
    () => new Map((data ?? []).map((a) => [a.id, a])),
    [data],
  );
  const items = useMemo(
    () => (data ?? []).map((a) => attachmentItem(a, queryClient)),
    [data, queryClient],
  );
  if (items.length === 0) return null;
  const filesOf = (chosen: readonly FileSource[]) =>
    chosen.flatMap((item) => {
      const attachment =
        typeof item.key === "number" ? byKey.get(item.key) : undefined;
      return attachment === undefined ? [] : [attachment];
    });

  return (
    <FileList
      id="attachments"
      variant="card"
      items={items}
      // One file has its own download and delete on its row already: no
      // selection, and nothing for the header to do to all of them.
      selectable={items.length > 1}
      actions={(item) => {
        const [attachment] = filesOf([item]);
        return (
          attachment !== undefined && (
            <AttachmentDeleteButton
              slug={slug}
              issueNumber={issueNumber}
              attachment={attachment}
            />
          )
        );
      }}
      listActions={
        items.length > 1
          ? (all) => (
              <AttachmentDownloadAll
                slug={slug}
                issueNumber={issueNumber}
                files={filesOf(all)}
              />
            )
          : undefined
      }
      selectionActions={(chosen) => (
        <AttachmentSelectionActions
          slug={slug}
          issueNumber={issueNumber}
          files={filesOf(chosen)}
        />
      )}
    />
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
          Attachments{" "}
          <span className="todou-sidebar-section-count">{items.length}</span>
        </a>
      }
    >
      <List variant="collection">
        <ul>
          {shown.map((attachment) => (
            <ListItem asChild key={attachment.id}>
              <li>
                <SidebarRow attachment={attachment} />
              </li>
            </ListItem>
          ))}
        </ul>
      </List>
      {/* Only while this list is short of the full set. The jump also opens
          the body's card, which starts closed: orz opens a card whose `id`
          the address comes to name.

          A real anchor, so middle-click and ⌘-click behave. The landing is
          not swallowed by the floating title bar: `useScrollInsets` writes
          its height into `scroll-padding-top`, which native anchor jumps
          already honour. */}
      {hiddenBefore > 0 && (
        <a
          href="#attachments"
          className="todou-note todou-note--size-ui-sm todou-plain-link"
        >
          All {items.length} ↓
        </a>
      )}
    </SidebarSection>
  );
}

/** One sidebar row: a link to the file that opens the page's viewer. */
function SidebarRow({ attachment }: { attachment: Attachment }) {
  const queryClient = useQueryClient();
  const file = attachmentItem(attachment, queryClient);
  const viewer = useAttachmentViewer();
  const viewable = useCanPreview(file);
  const Icon = attachmentIcon(attachment);
  return (
    <a
      href={attachmentAnchorHref(attachment)}
      title={attachment.filename}
      className="todou-sidebar-file flex items-center"
      onClick={(e) => {
        if (viewer !== null && viewable && isPlainClick(e)) {
          e.preventDefault();
          viewer.show(file);
        }
      }}
    >
      <Icon className="todou-quiet-icon shrink-0" />
      <span className="todou-sidebar-file-name truncate">
        {attachment.filename}
      </span>
    </a>
  );
}

/**
 * Inline filename link for "attached …" timeline events. The event payload
 * carries only id/filename, so content type and canonical URL come from the
 * issue's attachments query (already cached by AttachmentList).
 *
 * Plain on purpose (T-371). It is drawn as the references of the rows beside
 * it are, whole however many lines that takes, and without a `title`:
 * `ListGroup` hangs the row's exact timestamp off the `<li>`, and a `title`
 * here would cover it over the filename. What it has of the rich link is the
 * type icon (T-401), so the row reads like the `referenced` rows beside it,
 * and a download after a name that opens the file, as in a text (T-1214).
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
  const queryClient = useQueryClient();
  const attachment = attachments.data?.find((a) => a.id === attachmentId);
  // Until the list answers there is nothing to view it by, and a click is
  // the browser's.
  const file: FileSource =
    attachment === undefined
      ? { kind: "file", name: filename, pending: true }
      : attachmentItem(attachment, queryClient);
  const viewer = useAttachmentViewer();
  const viewable = useCanPreview(file);
  const deleted = useAttachmentDeleted(
    slug,
    issueNumber,
    attachment === undefined ? attachmentId : null,
  );
  const url = attachment
    ? attachmentAnchorHref(attachment)
    : attachmentHref(slug, attachmentId, filename);
  // By the viewer, or by the browser, where /view is what it goes to.
  const opens =
    attachment !== undefined &&
    ((viewer !== null && viewable) || opensInBrowserTab(attachment));
  // The filename alone already answers most types, so the icon is right on
  // the first frame instead of changing once the query lands.
  const Icon = attachmentIcon(attachment ?? { filename });

  if (deleted) {
    return (
      <span className="todou-attachment-link" data-deleted="">
        <Icon
          aria-hidden
          className="todou-attachment-link-icon mr-0.5 inline align-[-0.185em]"
        />
        {filename}
      </span>
    );
  }
  const link = (
    <a
      href={url}
      className={clsx("todou-attachment-link", !opens && RICH_CHIP_SKIN)}
      onClick={(e) => {
        if (viewer !== null && viewable && isPlainClick(e)) {
          e.preventDefault();
          viewer.show(file);
        }
      }}
    >
      {/* Written out rather than shared with the `IssueLink` beside it: a
          constant read from both ends would turn "the two row kinds line
          up" into an assertion that cannot fail. The test holds the look
          of the one to that of the other instead. */}
      <Icon
        aria-hidden
        className="todou-attachment-link-icon mr-0.5 inline align-[-0.185em]"
      />
      {filename}
    </a>
  );
  if (!opens) return link;
  return (
    <span className={clsx("todou-attachment-pair", RICH_CHIP_SKIN)}>
      {link}
      <a
        href={attachment.url}
        download={filename}
        aria-label={`Download ${filename}`}
        // Over the row's own, which is its time.
        title="Download"
        className="todou-attachment-save inline-block w-[1.6em] touch:w-6"
      >
        <DownloadIcon aria-hidden className="inline" />
      </a>
    </span>
  );
}
