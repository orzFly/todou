import { Button } from "@orz/ui/components/button";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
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
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "@/api/queries.ts";
import type {
  EditorFileStaging,
  StagingSurface,
} from "@/components/shared/markdown-editor.tsx";
import { opensInBrowserTab } from "@/lib/attachment-refs.ts";
import { renameIfClipboardDefault } from "@/lib/pasted-filename.ts";
import {
  resolveStagedTokens,
  STAGED_TOKEN_TYPE,
  stagedKeysIn,
  stagedOrdinal,
  stagedToken,
  stagedTokenDeletions,
  stagedTokenRanges,
  tokenInsertion,
} from "@/lib/staged-tokens.ts";
import { useViewerHistory } from "@/lib/use-viewer-history.ts";

export type StagedFile = {
  /** `<n>-<tag>`: the `n`th file of its editor, and a random tag. */
  key: string;
  file: File;
  /** The text that placed it in the editor. */
  token: string;
  /** Object URL for what the viewer can show (image, HTML, text); else none. */
  previewUrl: string | null;
  /** The sandboxed page "Open in new tab" shows `previewUrl` in. */
  tabUrl: string | null;
  /**
   * Set once a submit attempt got this file to the server. A later retry
   * (after another file in the batch failed) must not upload it again.
   */
  uploaded?: Attachment;
  /** The project `uploaded` went to, which is where deleting it goes. */
  uploadedTo?: string;
};

/** Every key given out on this page, so no two of its editors share one. */
const pageKeys = new Set<string>();

/**
 * A new key for an editor's `n`th file. Four random letters and digits
 * tell it from another tab's or visit's `n`, and on this page are drawn
 * again until no other editor's file has them.
 */
function newKey(ordinal: number): string {
  for (let draw = 0; draw < 16; draw += 1) {
    const tag = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
    const key = `${ordinal}-${tag}`;
    if (!pageKeys.has(key)) {
      pageKeys.add(key);
      return key;
    }
  }
  // A random source that keeps repeating itself (a stubbed one, say): a
  // five-character tag counted from the page's keys, which no four-character
  // draw can match.
  const key = `${ordinal}-${pageKeys.size.toString(36).padStart(5, "0")}`;
  pageKeys.add(key);
  return key;
}

/**
 * Past this an `n` in a text is not a count anyone made, and counting on
 * from it would spell the next one in exponent notation.
 */
const MAX_ORDINAL = 1_000_000;

/** This page load, so a tray drag from another tab is told apart. */
const PAGE = Math.random().toString(36).slice(2);

/** Every file staged on this page, so another editor can take one over. */
const pageFiles = new Map<string, File>();

/** What a tray drag carries under `STAGED_TOKEN_TYPE`. */
type TrayDrag = { page: string; key: string };

function trayDragOf(data: string): TrayDrag | null {
  try {
    const value: unknown = JSON.parse(data);
    if (
      typeof value === "object" &&
      value !== null &&
      "page" in value &&
      "key" in value &&
      typeof value.page === "string" &&
      typeof value.key === "string"
    ) {
      return { page: value.page, key: value.key };
    }
  } catch {}
  return null;
}

/** What `useStagedFiles` hands its caller: the tray, and the ways into it. */
export type StagedFiles = {
  /** The staged files the text places, in staging order. */
  staged: StagedFile[];
  /** For `<MarkdownEditor staging={…}>`; one identity for the hook's life. */
  editor: EditorFileStaging;
  /**
   * Stage files and place their tokens: at `at`, else where the reader left
   * the caret, else at the end. `false` when there were no files or no
   * editor to place them in — the caller's cue to ignore the paste.
   */
  stage: (
    files: Iterable<File>,
    opts?: { fromClipboard?: boolean; at?: { from: number; to: number } },
  ) => boolean;
  /** Take a file out of the text: every token of it goes. */
  remove: (key: string) => void;
  /** Whether sending `text` needs `resolve` first. */
  pending: (text: string) => boolean;
  /**
   * Upload the files `text` places and return it with their tokens pointing
   * at the uploads. Throws on the first failure, the message leading with
   * the file's name. `issueNumber` null uploads them before their card
   * exists, for the card created with the returned text to claim.
   */
  resolve: (
    text: string,
    slug: string,
    issueNumber: number | null,
  ) => Promise<string>;
  /** Forget the files after the text that links them was sent. */
  clear: () => void;
  /** Forget the files because the text is being abandoned (T-568). */
  discard: () => void;
};

/**
 * Delete the draft a staged file became, if it became one. Not reported: a
 * draft this misses is one the server reaps within the day anyway.
 */
function deleteDraft(item: StagedFile): Promise<void> {
  if (item.uploaded === undefined || item.uploadedTo === undefined) {
    return Promise.resolve();
  }
  return api
    .deleteAttachment(item.uploadedTo, item.uploaded.id)
    .catch(() => {});
}

/** `deleteDraft`, not awaited: the reader has already moved on. */
function withdraw(item: StagedFile): void {
  void deleteDraft(item);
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

function revokeUrls(item: StagedFile): void {
  if (item.previewUrl !== null) URL.revokeObjectURL(item.previewUrl);
  if (item.tabUrl !== null) URL.revokeObjectURL(item.tabUrl);
}

/** The file as it was before any upload: what a withdrawn draft leaves. */
function forgetUpload({
  uploaded: _uploaded,
  uploadedTo: _uploadedTo,
  ...item
}: StagedFile): StagedFile {
  return item;
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key));
}

/**
 * Local staging for pasted, dropped and picked editor files (any type). A
 * staged file goes into the text as a token where the reader put it, and
 * the text is the record: the tray shows the files it places, deleting a
 * token takes its file out, and undo brings it back.
 *
 * Nothing touches the server until resolve() at submit time. Even then the
 * files go up as drafts (T-568), seen by nobody but the uploader until the
 * text that links them is written — so a submit that uploads and then
 * fails, and is abandoned, leaves nothing on the card. Taking an uploaded
 * file out deletes its draft at once; the server reaps any that a closed
 * tab never got to. Size limits are the server's call; its 422 message is
 * surfaced per file.
 */
export function useStagedFiles(): StagedFiles {
  const queryClient = useQueryClient();
  // Every file staged since mount or the last clear, placed or not: undo can
  // bring a deleted token back. The ref is the record and the state mirrors
  // it for rendering, so a read straight after a write sees the write.
  const [all, setAll] = useState<StagedFile[]>([]);
  const allRef = useRef<StagedFile[]>([]);
  const [referenced, setReferenced] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const referencedRef = useRef<ReadonlySet<string>>(new Set());
  const surfaceRef = useRef<StagingSurface | null>(null);
  // Whether the reader has pressed or typed in the editor since it bound: the
  // caret `autoFocus` leaves at 0 is not one they put there.
  const touchedRef = useRef(false);
  const unbindRef = useRef<(() => void) | null>(null);
  // The next file's `n`: counted from 1 in this editor, and past every `n`
  // its text already holds, so two files of one editor never share an `n`
  // that reads as which file it is.
  const nextOrdinal = useRef(1);

  const staged = useMemo(
    () => all.filter((item) => referenced.has(item.key)),
    [all, referenced],
  );

  function commit(next: StagedFile[]) {
    allRef.current = next;
    setAll(next);
  }

  function setReferencedKeys(keys: ReadonlySet<string>) {
    if (sameKeys(keys, referencedRef.current)) return;
    referencedRef.current = keys;
    setReferenced(keys);
  }

  // Nothing has reached the server while a file sits in the tray, so leaving
  // drops it — the fourth surface of the form the editor cannot see.
  useDirtySource(() => staged.length > 0);

  // Object URLs survive React state; reclaim them if the editor unmounts
  // with staged files still around. An editor unmounting with uploaded files
  // is one whose text was left unsent, the guard having let the reader go.
  useEffect(
    () => () => {
      unbindRef.current?.();
      for (const item of allRef.current) {
        revokeUrls(item);
        withdraw(item);
        pageFiles.delete(item.key);
      }
    },
    [],
  );

  function knows(key: string): boolean {
    return allRef.current.some((item) => item.key === key);
  }

  /** Move the count past every `n` that `doc` already holds. */
  function countPast(doc: string) {
    for (const { key } of stagedTokenRanges(doc, () => true)) {
      const ordinal = stagedOrdinal(key);
      if (ordinal < MAX_ORDINAL && ordinal >= nextOrdinal.current) {
        nextOrdinal.current = ordinal + 1;
      }
    }
  }

  function sync(doc: string) {
    countPast(doc);
    setReferencedKeys(new Set(stagedKeysIn(doc, knows)));
  }

  function bind(surface: StagingSurface | null) {
    unbindRef.current?.();
    unbindRef.current = null;
    surfaceRef.current = surface;
    touchedRef.current = false;
    if (surface === null) return;
    const touch = () => {
      touchedRef.current = true;
    };
    const controller = new AbortController();
    const listen = { capture: true, signal: controller.signal };
    surface.dom.addEventListener("pointerdown", touch, listen);
    surface.dom.addEventListener("keydown", touch, listen);
    unbindRef.current = () => controller.abort();
    sync(surface.doc());
  }

  function stage(
    files: Iterable<File>,
    opts?: { fromClipboard?: boolean; at?: { from: number; to: number } },
  ): boolean {
    const surface = surfaceRef.current;
    const list = [...files].map((file) =>
      opts?.fromClipboard === true ? renameIfClipboardDefault(file) : file,
    );
    if (list.length === 0 || surface === null) return false;
    const added = list.map((file): StagedFile => {
      const key = newKey(nextOrdinal.current++);
      pageFiles.set(key, file);
      const kind: FileLike = { name: file.name, mime: file.type };
      const previewUrl = opensInViewer(kind) ? URL.createObjectURL(file) : null;
      return {
        key,
        file,
        token: stagedToken(key, file.name, isImageFile(kind)),
        previewUrl,
        tabUrl:
          previewUrl === null || !opensInBrowserTab({ content_type: file.type })
            ? null
            : URL.createObjectURL(sandboxedPage(file.name, previewUrl)),
      };
    });
    // Before the dispatch, whose sync has to recognize the new tokens.
    commit([...allRef.current, ...added]);
    const end = surface.doc().length;
    place(
      surface,
      added.map((item) => item.token),
      opts?.at ??
        (touchedRef.current ? surface.selection() : { from: end, to: end }),
      opts?.fromClipboard === true
        ? "input.paste"
        : opts?.at !== undefined
          ? "input.drop"
          : "input",
    );
    return true;
  }

  /** Put `tokens` in at `at`, by the placement rules of `tokenInsertion`. */
  function place(
    surface: StagingSurface,
    tokens: string[],
    at: { from: number; to: number },
    userEvent: string,
  ) {
    const change = tokenInsertion(surface.doc(), at.from, at.to, tokens);
    surface.change({
      changes: [{ from: change.from, to: change.to, insert: change.insert }],
      cursor: change.cursor,
      userEvent,
    });
  }

  function paste(event: ClipboardEvent, surface: StagingSurface) {
    const { from, to } = surface.selection();
    // The only route the clipboard-default rename applies to: a drop or a
    // file picker carries a name someone actually chose.
    if (
      stage(event.clipboardData?.files ?? [], {
        fromClipboard: true,
        at: { from, to },
      })
    ) {
      event.preventDefault();
    }
  }

  function drop(event: DragEvent, surface: StagingSurface): boolean {
    const dropPoint = () => {
      const at =
        surface.posAtCoords(event.clientX, event.clientY) ??
        surface.selection().head;
      return { from: at, to: at };
    };
    const files = event.dataTransfer?.files;
    if (files !== undefined && files.length > 0) {
      event.preventDefault();
      stage(files, { at: dropPoint() });
      return true;
    }
    const data = event.dataTransfer?.getData(STAGED_TOKEN_TYPE) ?? "";
    // Other text is the editor's own to drop.
    if (data === "") return false;
    event.preventDefault();
    const dragged = trayDragOf(data);
    // From another tab, whose files are not here to take: nothing.
    if (dragged === null || dragged.page !== PAGE) return true;
    const own = allRef.current.find((item) => item.key === dragged.key);
    if (own !== undefined) {
      // Placed once more where the reader let go, by the same rules as a
      // file dropped in: never inside code, a link or a word.
      place(surface, [own.token], dropPoint(), "input.drop");
      return true;
    }
    // Another editor's file: staged here too, under a key of its own.
    const file = pageFiles.get(dragged.key);
    if (file !== undefined) stage([file], { at: dropPoint() });
    return true;
  }

  function dragOver(event: DragEvent) {
    const types = event.dataTransfer?.types ?? [];
    // Without this the browser navigates to a dropped file, and refuses a
    // tray drag that carries only its own type.
    if (types.includes("Files") || types.includes(STAGED_TOKEN_TYPE)) {
      event.preventDefault();
    }
  }

  function remove(key: string) {
    const hit = allRef.current.find((item) => item.key === key);
    if (hit === undefined) return;
    // Withdrawn and forgotten together: undo can bring the token back, and
    // the next resolve must then upload the file again, not link a draft
    // that is gone.
    if (hit.uploaded !== undefined) {
      withdraw(hit);
      commit(
        allRef.current.map((item) =>
          item.key === key ? forgetUpload(item) : item,
        ),
      );
    }
    const surface = surfaceRef.current;
    if (surface === null) {
      setReferencedKeys(
        new Set([...referencedRef.current].filter((k) => k !== key)),
      );
      return;
    }
    const deletions = stagedTokenDeletions(surface.doc(), knows, key);
    if (deletions.length > 0) {
      surface.change({ changes: deletions, userEvent: "delete" });
    }
  }

  function pending(text: string): boolean {
    return (
      stagedKeysIn(text, knows).length > 0 ||
      allRef.current.some((item) => item.uploaded !== undefined)
    );
  }

  async function resolve(
    text: string,
    slug: string,
    issueNumber: number | null,
  ): Promise<string> {
    const keys = stagedKeysIn(text, knows);
    let touchedServer = false;
    // A card that does not exist yet has no list to refresh.
    const refreshList = () => {
      if (issueNumber === null) return;
      void queryClient.invalidateQueries({
        queryKey: ["attachments", slug, issueNumber],
      });
    };
    try {
      for (const key of keys) {
        const item = allRef.current.find((p) => p.key === key);
        if (item === undefined || item.uploaded !== undefined) continue;
        let uploaded: Attachment;
        try {
          uploaded = await api.uploadAttachment(slug, issueNumber, item.file, {
            draft: true,
          });
        } catch (error) {
          throw new Error(`${item.file.name}: ${(error as Error).message}`);
        }
        touchedServer = true;
        commit(
          allRef.current.map((p) =>
            p.key === key ? { ...p, uploaded, uploadedTo: slug } : p,
          ),
        );
      }
      // An upload the text no longer places — its token deleted after an
      // earlier attempt got it up — would be an attachment nothing links.
      const orphans = allRef.current.filter(
        (item) => item.uploaded !== undefined && !keys.includes(item.key),
      );
      if (orphans.length > 0) {
        // Not awaited: the send need not wait on them. The attachment list
        // refreshes once they are gone.
        void Promise.all(orphans.map(deleteDraft)).then(refreshList);
        commit(
          allRef.current.map((item) =>
            orphans.includes(item) ? forgetUpload(item) : item,
          ),
        );
      }
    } finally {
      if (touchedServer) refreshList();
    }
    const resolved = new Map<
      string,
      { url: string; filename: string; insertedName: string }
    >();
    for (const item of allRef.current) {
      if (item.uploaded === undefined) continue;
      resolved.set(item.key, {
        url: item.uploaded.url,
        filename: item.uploaded.filename,
        insertedName: item.file.name,
      });
    }
    return resolveStagedTokens(text, resolved);
  }

  function clear() {
    // Synchronously, not at the next render: these files belong to a text
    // that was just sent, and an unmount before that render would read the
    // old list and delete them.
    for (const item of allRef.current) {
      revokeUrls(item);
      pageFiles.delete(item.key);
    }
    commit([]);
    setReferencedKeys(new Set());
    // The next text counts its files from 1 again, past whatever the editor
    // still holds; its tags keep them apart from the ones just sent.
    nextOrdinal.current = 1;
    const surface = surfaceRef.current;
    if (surface !== null) countPast(surface.doc());
  }

  function discard() {
    for (const item of allRef.current) withdraw(item);
    clear();
  }

  // The editor keeps one object for its life; it reaches today's functions
  // through this ref.
  const latest = useRef({ bind, sync, knows, paste, drop, dragOver });
  latest.current = { bind, sync, knows, paste, drop, dragOver };
  const [editor] = useState<EditorFileStaging>(() => ({
    bind: (surface) => latest.current.bind(surface),
    sync: (doc) => latest.current.sync(doc),
    knows: (key) => latest.current.knows(key),
    paste: (event, surface) => latest.current.paste(event, surface),
    drop: (event, surface) => latest.current.drop(event, surface),
    dragOver: (event) => latest.current.dragOver(event),
  }));

  return {
    staged,
    editor,
    stage,
    remove,
    pending,
    resolve,
    clear,
    discard,
  };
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
  /** Visible text next to the paperclip; icon-only when omitted. */
  label?: string;
  className?: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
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
      <Button
        type="button"
        variant="ghost"
        size={label === undefined ? "icon-sm" : "sm"}
        disabled={disabled}
        aria-label="Attach files"
        title={label === undefined ? "Attach files" : undefined}
        className={className}
        onClick={() => fileInput.current?.click()}
      >
        <PaperclipIcon className="size-3.5" />
        {label}
      </Button>
    </>
  );
}

/**
 * What a drag out of the tray carries: which page's which file it is,
 * under a type of its own, for an editor to place it, take it over from
 * another editor, or ignore it from another tab. No text: a title field or
 * another app would take the token for words to paste.
 */
function dragToken(item: StagedFile) {
  const drag: TrayDrag = { page: PAGE, key: item.key };
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(STAGED_TOKEN_TYPE, JSON.stringify(drag));
      event.dataTransfer.effectAllowed = "copy";
    },
  };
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
  if (staged.length === 0) return null;

  // Once the server has answered, its name is the authoritative one — it
  // may have appended an id to settle a clash (T-269), and what the tray
  // shows has to be what the body will say.
  const nameOf = (item: StagedFile) =>
    item.uploaded?.filename ?? item.file.name;
  const viewable = staged.filter((item) => item.previewUrl !== null);
  const items: FileSource[] = viewable.map((item) => ({
    kind: "file",
    key: item.key,
    name: nameOf(item),
    url: item.previewUrl ?? "",
    mime: item.file.type,
    size: item.file.size,
  }));
  const index = viewable.findIndex((item) => item.key === viewing);
  // A staged file is only an object URL so far: a new tab shows it in the
  // sandboxed page made for it, or not at all.
  const tabOf = (file: FileSource) =>
    viewable.find((item) => item.key === file.key)?.tabUrl ?? undefined;

  return (
    <div className="flex flex-wrap items-end gap-2">
      {staged.map((item) => {
        const name = nameOf(item);
        const image = isImageFile({
          name: item.file.name,
          mime: item.file.type,
        });
        const face =
          image && item.previewUrl !== null ? (
            <img
              src={item.previewUrl}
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
            {item.previewUrl !== null ? (
              <button
                type="button"
                aria-label={`view ${name}`}
                className="group/view relative block cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => setViewing(item.key)}
                {...dragToken(item)}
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
              <div {...dragToken(item)}>{face}</div>
            )}
            <button
              type="button"
              aria-label={`remove ${name}`}
              disabled={disabled}
              onClick={() => onRemove(item.key)}
              className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-50"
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
