import { Avatar, AvatarImage } from "@orz/ui/components/avatar";
import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { FileDrop, FileDropTrigger } from "@orz/ui/components/file-drop";
import {
  AVATAR_CONTENT_TYPES,
  AVATAR_MAX_BYTES,
  isAvatarContentType,
} from "@todou/shared";
import { Trash2Icon, UploadIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { userAvatarFallback } from "@/components/shared/user-chip.tsx";
import { fitAvatar } from "@/lib/avatar-resize.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

const MAX_MB = AVATAR_MAX_BYTES / 1024 / 1024;

const NOT_AN_IMAGE = "Must be a PNG, JPEG, WebP, or GIF image.";

/**
 * Image preview with upload/remove controls, for a user's avatar and a
 * project's icon alike. Mutations stay with the caller — this component only
 * picks the file. The zone takes it however it comes (chosen, dropped,
 * pasted) and every way meets in `handleFile`, so the caller's `onUpload`
 * contract is one `File`, already within the size cap.
 */
export function AvatarEditor({
  subject,
  shape = "circle",
  fallback,
  onUpload,
  onRemove,
  removeTitle,
  pending = false,
}: {
  subject: { name: string; imageUrl: string | null };
  /** A person's, a project's, an agent's. */
  shape?: "circle" | "square" | "hexagon";
  /** Drawn in place of `subject.name`'s generated avatar; a project shows its REF. */
  fallback?: ReactNode;
  onUpload: (file: File) => void;
  /** Settles when the removal has; a failure is the caller's to report. */
  onRemove: () => Promise<unknown>;
  /** The confirmation's question, naming whose image goes. */
  removeTitle: string;
  pending?: boolean;
}) {
  const [preparing, setPreparing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const busy = pending || preparing;
  const uploadTrigger = useRef<HTMLButtonElement>(null);
  const focusUploadOnceGone = useRef(false);

  // The dialog hands the focus back to Remove, which goes with the image it
  // removed and leaves the focus on <body>; Upload… is the next step. This
  // waits for three things: the image to be gone, the trigger to be enabled
  // (a disabled button takes no focus), and the dialog to stop trapping the
  // focus. A passive effect, so it runs after the dialog's own effects have
  // released the trap.
  useEffect(() => {
    if (
      subject.imageUrl !== null ||
      busy ||
      confirming ||
      !focusUploadOnceGone.current
    ) {
      return;
    }
    focusUploadOnceGone.current = false;
    uploadTrigger.current?.focus();
  }, [subject.imageUrl, busy, confirming]);

  const handleFile = async (file: File) => {
    if (!isAvatarContentType(file.type)) {
      toastFailure("Couldn't use that file", NOT_AN_IMAGE);
      return;
    }
    setPreparing(true);
    let result: Awaited<ReturnType<typeof fitAvatar>>;
    try {
      result = await fitAvatar(file);
    } finally {
      setPreparing(false);
    }
    if (result.kind === "undecodable") {
      toastFailure("Couldn't read that image");
      return;
    }
    if (result.kind === "too-large") {
      // The server would truncate the request anyway; saying so here spares
      // the user a multi-megabyte round trip for the same answer.
      toastFailure(`Couldn't get this under the ${MAX_MB} MB limit`);
      return;
    }
    if (result.kind === "resized" && file.type === "image/gif") {
      toast.warning(
        "That GIF was too large to keep, so it was uploaded as a still frame — the animation is gone.",
      );
    }
    onUpload(result.file);
  };

  return (
    <>
      <FileDrop
        // The whole row takes the drop, not the 64 px picture: too small to aim
        // a dragged file at.
        aria-label={shape === "square" ? "icon" : "avatar"}
        accept={AVATAR_CONTENT_TYPES.join(",")}
        onFile={(file) => void handleFile(file)}
        onReject={() => toastFailure("Couldn't use that file", NOT_AN_IMAGE)}
        disabled={busy}
        className="todou-avatar-editor flex items-center"
      >
        <Avatar size="lg" shape={shape}>
          {subject.imageUrl && <AvatarImage src={subject.imageUrl} alt="" />}
          {fallback ?? userAvatarFallback(subject.name)}
        </Avatar>
        <div className="todou-avatar-editor-side flex flex-col">
          <div className="todou-avatar-editor-buttons flex">
            <FileDropTrigger ref={uploadTrigger} size="sm">
              <UploadIcon /> Upload…
            </FileDropTrigger>
            {subject.imageUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                <Trash2Icon /> Remove…
              </Button>
            )}
          </div>
          {/* Drop and paste have no affordance of their own, and a phone has
              neither. */}
          <p className="todou-avatar-editor-hint touch:hidden">
            Drop or paste an image here.
          </p>
        </div>
      </FileDrop>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={removeTitle}
        description="The image is erased and cannot be brought back."
        confirmLabel="Remove"
        destructive
        pending={removing}
        onConfirm={() => {
          setRemoving(true);
          focusUploadOnceGone.current = true;
          onRemove()
            .catch(() => {
              focusUploadOnceGone.current = false;
            })
            .finally(() => {
              setRemoving(false);
              setConfirming(false);
            });
        }}
      />
    </>
  );
}
