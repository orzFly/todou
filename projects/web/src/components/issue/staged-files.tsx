import { Button } from "@orz/ui/components/button";
import {
  ToolbarButton,
  ToolbarLabel,
  useToolbar,
} from "@orz/ui/components/toolbar";
import {
  type StagedFile as OrzStagedFile,
  type StagedFiles as OrzStagedFiles,
  type StagedUpload,
  stagedFileDrag,
  useStagedFiles as useOrzStagedFiles,
} from "@orz/ui-codemirror/hooks/use-staged-files";
import {
  type FileLike,
  formatSize,
  isAudioFile,
  isHtmlFile,
  isImageFile,
  isMailFile,
  isTextFile,
  isVideoFile,
} from "@orz/ui-content";
import {
  AttachmentViewerProvider,
  type FileSource,
  sandboxedPage,
} from "@orz/ui-content/attachment";
import { useQueryClient } from "@tanstack/react-query";
import type { Attachment } from "@todou/shared";
import { FileIcon, Maximize2Icon, PaperclipIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useId, useReducer, useRef } from "react";
import { api } from "@/api/queries.ts";
import { opensInBrowserTab } from "@/lib/attachment-refs.ts";
import { useViewerHistory } from "@/lib/use-viewer-history.ts";

/**
 * A staged file once a send got it up: a draft (T-568) on the card the send
 * was aimed at, or on no card yet. `filename` is the server's, which may
 * have settled a clash (T-269); the text and the tray show that one.
 */
export type TodouUpload = StagedUpload & {
  filename: string;
  attachment: Attachment;
  /** The project it went to, which is where deleting it goes. */
  project: string;
  /** Null for a card that did not exist yet. */
  issueNumber: number | null;
};

export type StagedFile = OrzStagedFile<TodouUpload>;

/** orz's staging, with the send aimed at a card. */
export type StagedFiles = Omit<OrzStagedFiles<TodouUpload>, "resolve"> & {
  /**
   * Upload the files `text` places to `slug`/`issueNumber` and return it
   * with their placeholders pointing at the uploads. Throws on the first
   * failure, the message leading with the file's name. `issueNumber` null
   * uploads them before their card exists, for the card created with the
   * returned text to claim.
   */
  resolve: (
    text: string,
    slug: string,
    issueNumber: number | null,
  ) => Promise<string>;
};

const isImage = (file: File) =>
  isImageFile({ name: file.name, mime: file.type });

/**
 * orz's staging for every todou editor: files go up as drafts at send time,
 * to the card the send was aimed at, and a draft the text no longer links is
 * deleted at once; the server reaps any that a closed tab never got to. Size
 * limits are the server's call; its 422 message is surfaced per file.
 */
export function useStagedFiles(): StagedFiles {
  const queryClient = useQueryClient();
  // Where this send's files go, set as the send starts. orz asks `upload`
  // once per file, after the one before it is up; a host that has moved to
  // another card by then must not move the rest of its files with it.
  const target = useRef<{ slug: string; issueNumber: number | null } | null>(
    null,
  );
  const uploadedThisSend = useRef(false);

  const refreshList = useCallback(
    (project: string, issueNumber: number | null) => {
      // A card that does not exist yet has no list to refresh.
      if (issueNumber === null) return;
      void queryClient.invalidateQueries({
        queryKey: ["attachments", project, issueNumber],
      });
    },
    [queryClient],
  );

  const upload = useCallback(async (file: File): Promise<TodouUpload> => {
    const to = target.current;
    if (to === null) throw new Error("no card to upload to");
    const attachment = await api.uploadAttachment(
      to.slug,
      to.issueNumber,
      file,
      { draft: true },
    );
    uploadedThisSend.current = true;
    return {
      url: attachment.url,
      filename: attachment.filename,
      attachment,
      project: to.slug,
      issueNumber: to.issueNumber,
    };
  }, []);

  // Not reported: a draft this misses is one the server reaps within the day.
  const withdraw = useCallback(
    (uploaded: TodouUpload) => {
      void api
        .deleteAttachment(uploaded.project, uploaded.attachment.id)
        .catch(() => {})
        .then(() => refreshList(uploaded.project, uploaded.issueNumber));
    },
    [refreshList],
  );

  const staging = useOrzStagedFiles<TodouUpload>({ upload, withdraw, isImage });

  async function resolve(
    text: string,
    slug: string,
    issueNumber: number | null,
  ): Promise<string> {
    target.current = { slug, issueNumber };
    uploadedThisSend.current = false;
    try {
      return await staging.resolve(text);
    } finally {
      if (uploadedThisSend.current) refreshList(slug, issueNumber);
    }
  }

  return { ...staging, resolve };
}

/**
 * File-picker entry to the staging tray. Paste and drag-drop cover
 * desktop, but touch devices have neither — a tappable button is the
 * only way to attach from a phone, so every editor renders one.
 */
export function StagedFileUploadButton({
  onFiles,
  disabled = false,
  label,
  className,
}: {
  onFiles: (files: FileList) => void;
  disabled?: boolean;
  /**
   * Visible text next to the paperclip; icon-only when omitted. In a
   * `Toolbar` the text hides when the bar runs short of room.
   */
  label?: string;
  className?: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const toolbar = useToolbar();
  // The input stays on the bar while the button stands in a toolbar's ⋯,
  // so the menu item reaches it too.
  const pick = () => fileInput.current?.click();
  return (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files !== null) onFiles(e.target.files);
          // Same file re-picked after a remove must fire change again.
          e.target.value = "";
        }}
      />
      {toolbar === null ? (
        <Button
          type="button"
          variant="ghost"
          size={label === undefined ? "icon-sm" : "sm"}
          disabled={disabled}
          aria-label="Attach files"
          title={label === undefined ? "Attach files" : undefined}
          className={className}
          onClick={pick}
        >
          <PaperclipIcon />
          {label}
        </Button>
      ) : (
        <ToolbarButton
          type="button"
          disabled={disabled}
          aria-label={label === undefined ? "Attach files" : undefined}
          className={className}
          onClick={pick}
        >
          <PaperclipIcon />
          {label !== undefined && <ToolbarLabel>{label}</ToolbarLabel>}
        </ToolbarButton>
      )}
    </>
  );
}

/**
 * What the viewer draws, by the type the browser gave the file: anything
 * else stays a card in the tray, to drag into the text.
 */
function opensInViewer(file: FileLike): boolean {
  return (
    isImageFile(file) ||
    isHtmlFile(file) ||
    isTextFile(file) ||
    isVideoFile(file) ||
    isAudioFile(file) ||
    isMailFile(file) ||
    file.mime === "application/pdf"
  );
}

type Preview = {
  /** Object URL for what the viewer can show (image, HTML, text). */
  previewUrl: string;
  /** The sandboxed page "Open in new tab" shows `previewUrl` in. */
  tabUrl: string | null;
};

function previewOf(file: File): Preview | null {
  if (!opensInViewer({ name: file.name, mime: file.type })) return null;
  const previewUrl = URL.createObjectURL(file);
  return {
    previewUrl,
    tabUrl: opensInBrowserTab({ content_type: file.type })
      ? URL.createObjectURL(sandboxedPage(file.name, previewUrl))
      : null,
  };
}

function revoke(preview: Preview | null): void {
  if (preview === null) return;
  URL.revokeObjectURL(preview.previewUrl);
  if (preview.tabUrl !== null) URL.revokeObjectURL(preview.tabUrl);
}

/**
 * The object URLs the tray shows its files by, one set per staged file.
 * Made while rendering, so an image is a thumbnail from its first frame
 * rather than a file card that turns into one; reclaimed once the file
 * leaves the tray, and all of them when the tray goes.
 */
function useStagedPreviews(
  staged: StagedFile[],
): ReadonlyMap<string, Preview | null> {
  const previews = useRef(new Map<string, Preview | null>());
  const torn = useRef(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  for (const item of staged) {
    if (!previews.current.has(item.key)) {
      previews.current.set(item.key, previewOf(item.file));
    }
  }

  useEffect(() => {
    const kept = new Set(staged.map((item) => item.key));
    for (const [key, preview] of previews.current) {
      if (kept.has(key)) continue;
      revoke(preview);
      previews.current.delete(key);
    }
  }, [staged]);

  useEffect(() => {
    const map = previews.current;
    // Mounted again after the cleanup below, as StrictMode does: what is on
    // screen points at revoked URLs, which the next render makes anew.
    if (torn.current) {
      torn.current = false;
      redraw();
    }
    return () => {
      for (const preview of map.values()) revoke(preview);
      map.clear();
      torn.current = true;
    };
  }, []);

  return previews.current;
}

/**
 * Thumbnail/card strip for the staged files the text places, with
 * per-file remove. What the viewer can show opens in it; anything can be
 * dragged into the text to place the file once more.
 */
export function StagedFileTray({
  staged,
  onRemove,
  disabled = false,
}: {
  staged: StagedFile[];
  onRemove: (key: string) => void;
  disabled?: boolean;
}) {
  // In the history like the page's viewer (T-807), so a back meant to close
  // it does not leave the page — and ask to discard these very files. The
  // address cannot name them: they exist only in this editor.
  const tray = useId();
  const [viewing, setViewing] = useViewerHistory<string>(`tray:${tray}`);
  const previews = useStagedPreviews(staged);
  if (staged.length === 0) return null;

  const previewOfItem = (item: StagedFile) => previews.get(item.key) ?? null;
  // Once the server has answered, its name is the authoritative one — it
  // may have appended an id to settle a clash (T-269), and what the tray
  // shows has to be what the body will say.
  const nameOf = (item: StagedFile) =>
    item.uploaded?.filename ?? item.file.name;
  const viewable = staged.filter((item) => previewOfItem(item) !== null);
  const items: FileSource[] = viewable.map((item) => ({
    kind: "file",
    key: item.key,
    name: nameOf(item),
    url: previewOfItem(item)?.previewUrl ?? "",
    mime: item.file.type,
    size: item.file.size,
  }));
  const index = viewable.findIndex((item) => item.key === viewing);
  // A staged file is only an object URL so far: a new tab shows it in the
  // sandboxed page made for it, or not at all.
  const tabOf = (file: FileSource) => {
    const item = viewable.find((candidate) => candidate.key === file.key);
    return (item && previewOfItem(item)?.tabUrl) ?? undefined;
  };

  return (
    <div className="flex flex-wrap items-end gap-2">
      {staged.map((item) => {
        const name = nameOf(item);
        const preview = previewOfItem(item);
        const face =
          preview !== null && isImage(item.file) ? (
            <img
              src={preview.previewUrl}
              alt={name}
              title={name}
              draggable={false}
              className="h-16 w-16 rounded-md border object-cover"
            />
          ) : (
            <div
              title={name}
              className="flex h-16 max-w-48 min-w-32 flex-col justify-center gap-0.5 rounded-md border px-2.5 text-left text-xs"
            >
              <span className="flex items-center gap-1 font-medium">
                <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{name}</span>
              </span>
              <span className="pl-4.5 text-muted-foreground">
                {formatSize(item.file.size)}
              </span>
            </div>
          );
        return (
          <div key={item.key} className="group relative">
            {preview !== null ? (
              <button
                type="button"
                aria-label={`view ${name}`}
                className="group/view relative block cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => setViewing(item.key)}
                {...stagedFileDrag(item.key)}
              >
                {face}
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-black/45 text-white opacity-0 transition-opacity group-hover/view:opacity-100 group-focus-visible/view:opacity-100"
                >
                  <Maximize2Icon className="size-4" />
                </span>
              </button>
            ) : (
              <div {...stagedFileDrag(item.key)}>{face}</div>
            )}
            <button
              type="button"
              aria-label={`remove ${name}`}
              disabled={disabled}
              onClick={() => onRemove(item.key)}
              className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 text-muted-foreground shadow-raised hover:text-foreground disabled:opacity-50"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
      {/* A viewer of the tray's own, nested inside the page's: these files
          are not the card's yet, and page through each other alone. */}
      <AttachmentViewerProvider
        viewHref={tabOf}
        state={index === -1 ? null : { items, index }}
        onStateChange={(next) =>
          setViewing(
            next === null || !("items" in next)
              ? null
              : (viewable[next.index]?.key ?? null),
          )
        }
      />
    </div>
  );
}
