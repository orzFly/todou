import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { LoadFailure } from "@orz/ui/components/load-failure";
import {
  DelayedSkeleton,
  DelayedSkeletonProvider,
  Skeleton,
} from "@orz/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Attachment,
  type AttachmentReference,
  can,
  type MemberRole,
} from "@todou/shared";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { attachmentReferencesQuery } from "@/api/attachments.ts";
import { api, meQuery, projectQuery } from "@/api/queries.ts";
import { CardLink } from "@/components/shared/card-link.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";

/**
 * Mirror of the server's two gates (T-567): your own file at
 * `attachment.delete`, anyone's at `attachment.delete_any`.
 */
export function canDeleteAttachment(
  role: MemberRole | null,
  viewerId: number | undefined,
  uploaderId: number,
): boolean {
  if (can(role, "attachment.delete_any")) return true;
  return viewerId === uploaderId && can(role, "attachment.delete");
}

/**
 * The trash button on one attachment row, and the confirmation behind it.
 * Renders nothing for a reader who may not delete this file.
 */
export function AttachmentDeleteButton({
  slug,
  issueNumber,
  attachment,
}: {
  slug: string;
  issueNumber: number;
  attachment: Attachment;
}) {
  const me = useQuery(meQuery);
  const project = useQuery(projectQuery(slug));
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.deleteAttachment(slug, attachment.id),
    onSuccess: () => {
      setOpen(false);
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["attachments", slug, issueNumber],
        }),
        queryClient.invalidateQueries({
          queryKey: ["timeline", slug, issueNumber],
        }),
      ]);
    },
    onError: (error) =>
      toastFailure(`Couldn't delete ${attachment.filename}`, error),
  });

  if (
    !canDeleteAttachment(
      project.data?.viewer_role ?? null,
      me.data?.id,
      attachment.uploader.id,
    )
  ) {
    return null;
  }
  return (
    <>
      {/* Shaped as the row's own download beside it. */}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`delete ${attachment.filename}`}
        onClick={() => setOpen(true)}
        className="todou-attachment-delete -ml-1 mr-2 shrink-0"
      >
        <Trash2Icon />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${attachment.filename}?`}
        description="The file is erased and cannot be brought back."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      >
        {/* Not the page's wait: see the shell's provider (T-877). */}
        {open && (
          <DelayedSkeletonProvider>
            <ReferenceList
              slug={slug}
              attachmentId={attachment.id}
              issueNumber={issueNumber}
            />
          </DelayedSkeletonProvider>
        )}
      </ConfirmDialog>
    </>
  );
}

function ReferenceList({
  slug,
  attachmentId,
  issueNumber,
}: {
  slug: string;
  attachmentId: number;
  issueNumber: number;
}) {
  const references = useQuery(attachmentReferencesQuery(slug, attachmentId));
  if (references.isPending) {
    return (
      <DelayedSkeleton>
        <Skeleton className="h-4 w-40" />
      </DelayedSkeleton>
    );
  }
  if (references.isError) {
    return (
      <LoadFailure
        message="Couldn't load where this file is linked."
        detail={references.error.message}
        onRetry={() => references.refetch()}
        retrying={references.isFetching}
      />
    );
  }
  if (references.data.length === 0) return null;
  return (
    <div
      className="todou-attachment-delete-list"
      data-testid="attachment-references"
    >
      <p className="todou-note">
        These still link it, and will show it as deleted:
      </p>
      <ul className="todou-attachment-delete-links mt-1 flex flex-wrap">
        {references.data.map((ref) => (
          <li key={`${ref.issue_number}/${ref.comment_id ?? "body"}`}>
            <CardLink
              slug={slug}
              number={ref.issue_number}
              hash={
                ref.comment_id === null
                  ? undefined
                  : commentAnchor(ref.comment_id)
              }
              className="todou-emphasis todou-plain-link"
            >
              {referenceLabel(ref, issueNumber)}
            </CardLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `#12 description`, `#comment-88`, or `#12#comment-88` off this card. */
export function referenceLabel(ref: AttachmentReference, here: number): string {
  if (ref.comment_id === null) return `${ref.issue_ref} description`;
  const comment = `#comment-${ref.comment_id}`;
  return ref.issue_number === here ? comment : `${ref.issue_ref}${comment}`;
}
