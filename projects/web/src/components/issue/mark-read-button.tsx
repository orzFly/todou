import { useQuery } from "@tanstack/react-query";
import type { MuteReason } from "@todou/shared";
import { CheckIcon } from "lucide-react";
import { type MouseEvent, type ReactNode, useState } from "react";
import { prefsQuery } from "@/api/prefs.ts";
import { useMarkReadAction } from "@/api/reads.ts";
import { UnblockedBadge } from "@/components/issue/attention-badge.tsx";
import { UnreadMarker } from "@/components/issue/unread-marker.tsx";

/**
 * The unread marker as a button (T-81): hover or focus flips the badge/dot
 * to a check, clicking marks the issue read without opening it. Local
 * `marked` state hides the marker even where row data lives outside the
 * query cache (the list's Load-more pages sit in component state), while
 * the hook's cache patch covers first-page rows and board columns; an error
 * resets both layers, so the marker comes back.
 *
 * Up to two buttons, one read between them: the unblocked badge, then the
 * count or the dot (T-935). Either marks the card read, and both go and come
 * back together, because there is only the one `marked`.
 *
 * The weak-unread preference gate lives here, not in UnreadMarker: hiding
 * only the dot would leave an invisible but hoverable button behind (T-97).
 * Marker and click target vanish together. `unblocked` is drawn whatever the
 * preference says, as the server's inbox keeps the card for it (T-377), and
 * it stands in for the dot: it says what the event-only news is (T-935).
 * `reminder` draws the dot whatever the preference too: this read retires a
 * reminder the server's inbox keeps the row for (T-1001), and the reader has
 * to be able to give it here.
 */
export function MarkReadButton({
  slug,
  number,
  unread,
  unreadComments,
  muted = null,
  unblocked = false,
  reminder = false,
}: {
  slug: string;
  number: number;
  unread: boolean;
  unreadComments: number;
  muted?: MuteReason | null;
  /**
   * Every blocker of this card has cleared, and a clearing is unread — the
   * server's `unblocked` (T-935).
   */
  unblocked?: boolean;
  /**
   * Reading this card retires a reminder it has not given yet (T-1001),
   * from `pendingReminder`.
   */
  reminder?: boolean;
}) {
  const [marked, setMarked] = useState(false);
  const { mutate } = useMarkReadAction();
  // Absent or still-loading prefs behave like the default (show): the
  // marker must never flicker off while the query warms up.
  const showWeakUnread = useQuery(prefsQuery).data?.show_weak_unread ?? true;
  if (marked) return null;
  const count = unreadComments > 0;
  const dot = !count && unread && !unblocked && (showWeakUnread || reminder);
  if (!unblocked && !count && !dot) return null;

  const markRead = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMarked(true);
    mutate({ slug, number }, { onError: () => setMarked(false) });
  };
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {unblocked && (
        <MarkReadSwitch label="unblocked — mark as read" onClick={markRead}>
          <UnblockedBadge muted={muted !== null} />
        </MarkReadSwitch>
      )}
      {(count || dot) && (
        // The button's accessible name replaces the marker's own role="img"
        // label, so the count has to travel along.
        <MarkReadSwitch
          label={
            count
              ? `${unreadComments} new comment${unreadComments === 1 ? "" : "s"} — mark as read`
              : "new activity — mark as read"
          }
          onClick={markRead}
        >
          <UnreadMarker
            unread={unread}
            unreadComments={unreadComments}
            muted={muted}
          />
        </MarkReadSwitch>
      )}
    </span>
  );
}

/**
 * One marker as a button. min-w, not a fixed width: a 99+ badge runs ~27px,
 * wider than the 24px hit target, and the hover circle should still wrap it.
 *
 * Hover changes paint, never layout (T-928): the marker turns invisible but
 * stays in flow, and the check lies over it. Swapped for the icon, a 99+
 * badge left its button 4.5px narrower, moving it sideways, and the box lost
 * the digit its baseline came from.
 */
function MarkReadSwitch({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: (event: MouseEvent) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="group relative inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <span className="inline-flex group-hover:invisible group-focus-visible:invisible">
        {children}
      </span>
      <CheckIcon className="absolute inset-0 m-auto hidden size-3.5 group-hover:block group-focus-visible:block" />
    </button>
  );
}
