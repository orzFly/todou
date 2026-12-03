import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { ToolbarButton, ToolbarLabel } from "@orz/ui/components/toolbar";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Attachment, AttachmentReference } from "@todou/shared";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { attachmentReferencesQuery } from "@/api/attachments.ts";
import { api, meQuery, projectQuery } from "@/api/queries.ts";
import {
  canDeleteAttachment,
  referenceLabel,
} from "@/components/issue/attachment-delete.tsx";
import { viewHrefFromDownload } from "@/lib/attachment-refs.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { pickSaveTarget, saveStream } from "@/lib/save-stream.ts";
import { tarStream } from "@/lib/tar.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";

/**
 * The bytes of one attachment, from the same origin whatever the storage.
 * `/download` answers with a 302 to a presigned bucket URL on S3, and a
 * script reading that cross-origin response needs a bucket CORS policy that
 * docs/deploy.md only recommends; `/view` is streamed by the server on every
 * backend, and its inline disposition means nothing to `fetch`.
 */
async function openAttachment(
  attachment: Attachment,
): Promise<ReadableStream<Uint8Array>> {
  const res = await fetch(viewHrefFromDownload(attachment.url));
  if (!res.ok || res.body === null) {
    throw new Error(
      `${attachment.filename}: download failed (HTTP ${res.status})`,
    );
  }
  return res.body;
}

/** A plain download of one file — the browser's own, no archive around it. */
function downloadOne(attachment: Attachment) {
  const anchor = document.createElement("a");
  anchor.href = attachment.url;
  anchor.download = attachment.filename;
  anchor.click();
}

function useBundleDownload(slug: string, issueNumber: number) {
  // Body bytes written so far, of `total`; null while idle.
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const start = async (files: readonly Attachment[]) => {
    if (files.length === 1) {
      downloadOne(files[0]);
      return;
    }
    const name = `${slug}-${issueNumber}-attachments.tar`;
    let target: Awaited<ReturnType<typeof pickSaveTarget>>;
    try {
      target = await pickSaveTarget(name, {
        description: "Tar archive",
        mime: "application/x-tar",
        extension: ".tar",
      });
    } catch (error) {
      toastFailure("Couldn't download the files", error);
      return;
    }
    if (target === null) return;
    const total = files.reduce((sum, f) => sum + f.size, 0);
    setProgress({ done: 0, total });
    let shown = 0;
    try {
      await saveStream(
        target,
        tarStream(
          files.map((file) => ({
            name: file.filename,
            size: file.size,
            mtime: new Date(file.created_at),
            open: () => openAttachment(file),
          })),
          // A render per whole percent, not per network chunk: a gigabyte
          // arrives in tens of thousands of them.
          (done) => {
            const percent = Math.floor((done / Math.max(total, 1)) * 100);
            if (percent !== shown) {
              shown = percent;
              setProgress({ done, total });
            }
          },
        ),
      );
    } catch (error) {
      toastFailure("Couldn't download the files", error);
    } finally {
      setProgress(null);
    }
  };

  return { start, progress };
}

/** How far an archive download has got, in place of its button's label. */
function percent(progress: { done: number; total: number }): string {
  return `${Math.floor((progress.done / Math.max(progress.total, 1)) * 100)}%`;
}

/**
 * The list header's action while nothing is selected: every file, as one
 * archive. Its words are a `ToolbarLabel` because only those give way: a
 * narrow closed card drops them for the files' names before it moves the
 * button into its ⋯.
 */
export function AttachmentDownloadAll({
  slug,
  issueNumber,
  files,
}: {
  slug: string;
  issueNumber: number;
  files: readonly Attachment[];
}) {
  const download = useBundleDownload(slug, issueNumber);
  const progress = download.progress;
  return (
    <ToolbarButton
      disabled={progress !== null}
      onClick={() => download.start(files)}
      data-testid="attachment-bulk-download"
    >
      <DownloadIcon />
      <ToolbarLabel>
        {progress !== null ? percent(progress) : "Download all"}
      </ToolbarLabel>
    </ToolbarButton>
  );
}

/**
 * The list header's actions over the selected files: download them, and
 * delete them — held back while the selection includes a file the reader
 * may not delete. Toolbar parts, so a narrow header can move them into its ⋯.
 */
export function AttachmentSelectionActions({
  slug,
  issueNumber,
  files: chosen,
}: {
  slug: string;
  issueNumber: number;
  files: readonly Attachment[];
}) {
  const me = useQuery(meQuery);
  const project = useQuery(projectQuery(slug));
  const download = useBundleDownload(slug, issueNumber);
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();

  const deletable = chosen.filter((a) =>
    canDeleteAttachment(
      project.data?.viewer_role ?? null,
      me.data?.id,
      a.uploader.id,
    ),
  );

  const remove = useMutation({
    mutationFn: async (files: readonly Attachment[]) => {
      const results = await Promise.allSettled(
        files.map((f) => api.deleteAttachment(slug, f.id)),
      );
      return results.flatMap((r, i) =>
        r.status === "rejected"
          ? [{ file: files[i], reason: r.reason as Error }]
          : [],
      );
    },
    onSuccess: (failures) => {
      setConfirming(false);
      // Deleted files leave the list, and with it the selection; the ones
      // that failed stay selected for another try.
      if (failures.length > 0) {
        toastFailure(
          failures.length === 1
            ? `Couldn't delete ${failures[0].file.filename}`
            : `Couldn't delete ${failures.length} files`,
          failures[0].reason,
        );
      }
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["attachments", slug, issueNumber],
        }),
        queryClient.invalidateQueries({
          queryKey: ["timeline", slug, issueNumber],
        }),
      ]);
    },
  });

  const progress = download.progress;
  return (
    <>
      <ToolbarButton
        disabled={progress !== null}
        onClick={() => download.start(chosen)}
        data-testid="attachment-bulk-download"
      >
        <DownloadIcon />
        {progress !== null ? percent(progress) : `Download ${chosen.length}`}
      </ToolbarButton>
      {deletable.length > 0 && (
        <ToolbarButton
          className="hover:text-destructive"
          disabled={deletable.length < chosen.length}
          onClick={() => setConfirming(true)}
          data-testid="attachment-bulk-delete"
        >
          <Trash2Icon />
          Delete {chosen.length}
        </ToolbarButton>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete ${chosen.length} files?`}
        description="The files are erased and cannot be brought back."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate(chosen)}
      >
        {confirming && (
          <BulkReferenceList
            slug={slug}
            issueNumber={issueNumber}
            files={chosen}
          />
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * The single-file dialog's "these still link it", for many files at once:
 * one list of places, each naming which of the files it links.
 */
function BulkReferenceList({
  slug,
  issueNumber,
  files,
}: {
  slug: string;
  issueNumber: number;
  files: readonly Attachment[];
}) {
  const references = useQueries({
    queries: files.map((f) => attachmentReferencesQuery(slug, f.id)),
  });
  const places = new Map<
    string,
    { ref: AttachmentReference; names: string[] }
  >();
  files.forEach((file, i) => {
    for (const ref of references[i].data ?? []) {
      const key = `${ref.issue_number}/${ref.comment_id ?? "body"}`;
      const place = places.get(key) ?? { ref, names: [] };
      place.names.push(file.filename);
      places.set(key, place);
    }
  });
  const failed = references.filter((r) => r.isError);
  return (
    <div className="min-w-0 space-y-2 text-sm">
      <ul className="max-h-40 overflow-y-auto">
        {files.map((f) => (
          <li key={f.id} title={f.filename} className="truncate font-medium">
            {f.filename}
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <LoadFailure
          message="Couldn't load where these files are linked."
          detail={failed[0].error?.message}
          onRetry={() => {
            for (const r of failed) r.refetch();
          }}
          retrying={failed.some((r) => r.isFetching)}
        />
      )}
      {places.size > 0 && (
        <div data-testid="attachment-references">
          <p className="text-muted-foreground">
            These still link them, and will show them as deleted:
          </p>
          <ul className="mt-1 space-y-0.5">
            {[...places].map(([key, { ref, names }]) => (
              <li key={key} className="[overflow-wrap:anywhere]">
                <Link
                  to="/projects/$slug/issues/$number"
                  params={{ slug, number: String(ref.issue_number) }}
                  hash={
                    ref.comment_id === null
                      ? undefined
                      : commentAnchor(ref.comment_id)
                  }
                  className="font-medium hover:underline"
                >
                  {referenceLabel(ref, issueNumber)}
                </Link>{" "}
                <span className="text-muted-foreground">
                  {names.join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
