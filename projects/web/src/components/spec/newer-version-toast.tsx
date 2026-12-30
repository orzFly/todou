import { Button } from "@orz/ui/components/button";
import { Timestamp } from "@orz/ui/components/timestamp";
import type { SpecVersionInfo } from "@todou/shared";
import { XIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { toast } from "sonner";
import { UserChip } from "@/components/shared/user-chip.tsx";

/**
 * Keeps one toast up for as long as `open` holds, drawing what `content`
 * draws about `current`, redrawn whenever `contentKey` changes. It stays until
 * the reader closes it, which reports `current` through `onReaderDismiss`;
 * the page taking it down is not that.
 */
export function useNewerVersionToast({
  open,
  current,
  content,
  contentKey,
  onReaderDismiss,
}: {
  open: boolean;
  current: number;
  /** Handed the toast's own close, for a close button inside it. */
  content: (close: () => void) => ReactNode;
  contentKey: string;
  onReaderDismiss: (current: number) => void;
}) {
  const base = useId();
  const latest = useRef({ content, onReaderDismiss });
  latest.current = { content, onReaderDismiss };
  // sonner calls onDismiss for toast.dismiss() too, and delivers that dismiss
  // a frame late. A fresh id per showing keeps a late dismiss from taking
  // down the next showing (StrictMode remounts at once), and its flag tells
  // the page's dismiss from the reader's.
  const showing = useRef<{ id: string; byPage: boolean } | null>(null);
  const serial = useRef(0);

  useEffect(() => {
    if (!open) return;
    const own = { id: `${base}:${++serial.current}`, byPage: false };
    showing.current = own;
    return () => {
      own.byPage = true;
      showing.current = null;
      toast.dismiss(own.id);
    };
  }, [open, base]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `contentKey` stands for `content`, which is new on every render.
  useEffect(() => {
    const own = showing.current;
    if (!open || own === null) return;
    // The same id again updates the toast in place.
    toast.custom(
      () => <>{latest.current.content(() => toast.dismiss(own.id))}</>,
      {
        id: own.id,
        duration: Number.POSITIVE_INFINITY,
        className: "todou-newer-version",
        onDismiss: () => {
          if (!own.byPage) latest.current.onReaderDismiss(current);
        },
      },
    );
  }, [open, current, contentKey]);
}

/**
 * The newer version as its push left it: who, the message, when — the message
 * being the one thing about it the old version's page cannot show, and often
 * enough to decide whether to go. `action` is the way there.
 *
 * Where a phone held sideways has its keyboard up, orz's Toaster has its
 * toasts be one line (`data-one-line`): the message and when are read out
 * there and not drawn (T-1306).
 */
export function NewerVersionCard({
  version,
  onClose,
  action,
  onCover,
}: {
  version: SpecVersionInfo;
  onClose: () => void;
  action: ReactNode;
  /** Told how much of the window's foot the toast stands over, in px. */
  onCover?: (height: number) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const toast = card.current?.closest<HTMLElement>("[data-sonner-toast]");
    const list = toast?.parentElement;
    if (!toast || !list || onCover === undefined) return;
    // Its own height and how far off the foot the list stands, never where it
    // is drawn: it is still on its way up.
    const measure = () => {
      // A page that lost and got back that much with a keyboard would move
      // under the reader at its foot.
      if (toast.hasAttribute("data-one-line")) return;
      onCover(
        toast.offsetHeight +
          (Number.parseFloat(getComputedStyle(list).bottom) || 0),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(toast);
    return () => observer.disconnect();
  }, [onCover]);
  return (
    <div
      ref={card}
      className="todou-newer-version-card grid w-full in-data-[one-line]:flex in-data-[one-line]:items-center"
    >
      <div className="todou-newer-version-head flex min-w-0 items-center in-data-[one-line]:contents">
        <p className="todou-newer-version-title min-w-0 flex-1 truncate">
          <UserChip
            user={version.author}
            nameClassName="todou-newer-version-name"
          />
          {" pushed "}
          <span className="todou-newer-version-number">
            <VersionNumber version={version.number} />
          </span>
        </p>
        {/* As high as the line it ends, whatever size it is drawn. */}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Close"
          onClick={onClose}
          className="-my-0.5 -mr-1 shrink-0 touch:-my-1.5 touch:-mr-2 in-data-[one-line]:order-1"
        >
          <XIcon />
        </Button>
      </div>
      <div className="todou-newer-version-body grid in-data-[one-line]:contents">
        {version.message !== null && (
          <p className="line-clamp-2 wrap-anywhere in-data-[one-line]:sr-only">
            {version.message}
          </p>
        )}
        <div className="todou-newer-version-foot flex flex-wrap items-center justify-between in-data-[one-line]:contents">
          {action}
          <Timestamp
            value={version.created_at}
            className="todou-newer-version-time in-data-[one-line]:sr-only"
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Keyed by the number, so a push that updates the toast in place swaps the
 * number in with a short rise while the card around it holds still.
 */
export function VersionNumber({ version }: { version: number }) {
  return (
    <span key={version} className="todou-newer-version-count inline-block">
      v{version}
    </span>
  );
}
