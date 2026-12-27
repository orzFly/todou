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
} from "@orz/ui-content/attachment";
import { useQueryClient } from "@tanstack/react-query";
import type { Attachment } from "@todou/shared";
import { FileIcon, Maximize2Icon, PaperclipIcon, XIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { api } from "@/api/queries.ts";
import type {
  EditorFileStaging,
  StagingSurface,
} from "@/components/shared/markdown-editor.tsx";
import { opensInBrowserTab } from "@/lib/attachment-refs.ts";
import {
  BLANK_PICTURE,
  blankPicture,
  inertType,
  isSvgFile,
  retyped,
  SAVED,
  svgAddress,
  svgPicture,
} from "@/lib/inert-address.ts";
import { stagedFiles, stagedTabHref } from "@/lib/staged-preview.ts";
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
  /**
   * A text that links the files uploaded so far goes to the server while the
   * editor stays open: from here they are that text's, and dropping what is
   * left in the editor does not delete them. Returns the way back, for a text
   * the server refused.
   */
  keepUploaded: () => () => void;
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
  // The files this editor got up, by id, and those of them a text on its way
  // or stored may link. A draft kept that none came to link, the server reaps.
  const uploads = useRef(new Set<number>());
  const kept = useRef(new Set<number>());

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
    uploads.current.add(attachment.id);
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
      if (kept.current.has(uploaded.attachment.id)) return;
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

  function keepUploaded() {
    const added = [...uploads.current].filter((id) => !kept.current.has(id));
    for (const id of added) kept.current.add(id);
    return () => {
      for (const id of added) kept.current.delete(id);
    };
  }

  return {
    ...staging,
    editor: useInertChips(staging),
    resolve,
    keepUploaded,
  };
}

/** What each file's chip is drawn from, where that is not the file itself. */
const chipFiles = new WeakMap<File, File>();
/** Those of them that stand for an SVG not read yet. */
const blanks = new WeakSet<File>();

function chipFile(file: File): File {
  const known = chipFiles.get(file);
  if (known !== undefined) return known;
  const { name, type } = file;
  const svg = isSvgFile({ name, mime: type });
  const drawn = svg
    ? blankPicture(name)
    : inertType(type) === type
      ? file
      : new File([file], name, { type: inertType(type) });
  if (svg) blanks.add(drawn);
  chipFiles.set(file, drawn);
  return drawn;
}

/**
 * The staging as the editor is given it. orz's chip for an image makes an
 * object URL of the file it is told of, so it is told of one that runs nothing
 * when that is opened as a page (T-1130).
 */
function useInertChips({
  staged,
  editor,
}: OrzStagedFiles<TodouUpload>): EditorFileStaging {
  const surface = useRef<StagingSurface | null>(null);
  useEffect(() => {
    for (const { file } of staged) {
      if (!blanks.has(chipFile(file))) continue;
      void svgPicture(file)
        // Gone from the disk since it was picked: a send says so.
        .catch(() => new File([], file.name, { type: SAVED }))
        .then((picture) => {
          chipFiles.set(file, picture);
          surface.current?.refresh();
        });
    }
  }, [staged]);
  return useMemo(
    () => ({
      ...editor,
      bind: (next) => {
        surface.current = next;
        editor.bind(next);
      },
      entry: (key) => {
        const item = editor.entry(key);
        return item && { ...item, file: chipFile(item.file) };
      },
    }),
    [editor],
  );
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
  /** The file's object URL, typed so that its page runs nothing (T-1130). */
  url: string;
  /** What draws it: `url`, or for an SVG its picture, once that is read. */
  drawn: string | undefined;
};

/** The addresses of what the viewer can show (image, HTML, text). */
function previewOf(file: File, redraw: () => void): Preview | null {
  const named = { name: file.name, mime: file.type };
  if (!opensInViewer(named)) return null;
  const svg = isSvgFile(named);
  const url = URL.createObjectURL(
    retyped(file, svg ? SAVED : inertType(file.type)),
  );
  stagedFiles.set(url, file);
  const preview: Preview = { url, drawn: svg ? undefined : url };
  if (svg) {
    void svgAddress(file)
      // Gone from the disk since it was picked.
      .catch(() => undefined)
      .then((address) => {
        // Nothing draws the other: a broken picture.
        preview.drawn = address ?? url;
        redraw();
      });
  }
  return preview;
}

function revoke(preview: Preview | null): void {
  if (preview === null) return;
  URL.revokeObjectURL(preview.url);
  stagedFiles.delete(preview.url);
}

/**
 * The addresses the tray shows its files by. Made while rendering, so an image
 * is a thumbnail from its first frame rather than a file card that turns into
 * one; reclaimed once the file leaves the tray, and all of them when the tray
 * goes.
 */
function useStagedPreviews(
  staged: StagedFile[],
): ReadonlyMap<string, Preview | null> {
  const previews = useRef(new Map<string, Preview | null>());
  const torn = useRef(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  for (const item of staged) {
    if (!previews.current.has(item.key)) {
      previews.current.set(item.key, previewOf(item.file, redraw));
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

  const previewFor = (item: StagedFile) => previews.get(item.key) ?? null;
  // Once the server has answered, its name is the authoritative one — it
  // may have appended an id to settle a clash (T-269), and what the tray
  // shows has to be what the body will say.
  const nameOf = (item: StagedFile) =>
    item.uploaded?.filename ?? item.file.name;
  const viewable = staged.filter((item) => previewFor(item) !== null);
  const items: FileSource[] = viewable.map((item) => {
    const preview = previewFor(item);
    return {
      kind: "file",
      key: item.key,
      name: nameOf(item),
      url: preview?.drawn ?? preview?.url,
      pending: preview?.drawn === undefined,
      rawUrl: preview?.url,
      downloadUrl: preview?.url,
      mime: item.file.type,
      size: item.file.size,
    };
  });
  const index = viewable.findIndex((item) => item.key === viewing);
  // A staged file is only an object URL so far, which a tab of its own would
  // save or show as todou's: a new tab frames it, or does not show it at all.
  const tabOf = ({ name, rawUrl, mime = "" }: FileSource) =>
    rawUrl !== undefined && opensInBrowserTab({ content_type: mime })
      ? stagedTabHref(name, mime, rawUrl)
      : undefined;

  return (
    <div className="todou-staged-files flex flex-wrap items-end">
      {staged.map((item) => {
        const name = nameOf(item);
        const preview = previewFor(item);
        const face =
          preview !== null && isImage(item.file) ? (
            <img
              src={preview.drawn ?? BLANK_PICTURE}
              alt={name}
              title={name}
              draggable={false}
              className="todou-staged-file-thumb object-cover"
            />
          ) : (
            <div
              title={name}
              className="todou-staged-file-card flex max-w-48 min-w-32 flex-col justify-center text-left"
            >
              <span className="todou-staged-file-name flex items-center">
                <FileIcon className="todou-quiet-icon shrink-0" />
                <span className="truncate">{name}</span>
              </span>
              <span className="todou-staged-file-size">
                {formatSize(item.file.size)}
              </span>
            </div>
          );
        return (
          <div key={item.key} className="todou-staged-file relative">
            {preview !== null ? (
              <button
                type="button"
                aria-label={`view ${name}`}
                className="todou-staged-file-view relative block"
                onClick={() => setViewing(item.key)}
                {...stagedFileDrag(item.key)}
              >
                {face}
                <span
                  aria-hidden
                  className="todou-staged-file-zoom pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  <Maximize2Icon />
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
              className="todou-staged-file-remove absolute -top-1.5 -right-1.5"
            >
              <XIcon />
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
