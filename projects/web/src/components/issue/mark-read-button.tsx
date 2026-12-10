import { useQuery } from "@tanstack/react-query";
import type { MuteReason } from "@todou/shared";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { prefsQuery } from "@/api/prefs.ts";
import { useMarkReadAction } from "@/api/reads.ts";
import { UnreadMarker } from "@/components/issue/unread-marker.tsx";

/**
 * The unread marker as a button (T-81): hover or focus flips the badge/ring
 * to a check, clicking marks the issue read without opening it. Local
 * `marked` state hides the marker even where row data lives outside the
 * query cache (the list's Load-more pages sit in component state), while
 * the hook's cache patch covers first-page rows and board columns; an error
 * resets both layers, so the marker comes back.
 *
 * The weak-unread preference gate lives here, not in UnreadMarker: hiding
 * only the ring would leave an invisible but hoverable button behind
 * (T-97). Marker and click target vanish together. `unblocked` passes the
 * gate for the same reason the server's inbox keep-check lets it through
 * (T-377): without the marker an inbox row kept for it showed no reason at
 * all (T-604).
 */
export function MarkReadButton({
  slug,
  number,
  unread,
  unreadComments,
  muted = null,
  unblocked = false,
}: {
  slug: string;
  number: number;
  unread: boolean;
  unreadComments: number;
  muted?: MuteReason | null;
  /** A blocker of this card was cleared since it was last read (T-377). */
  unblocked?: boolean;
}) {
  const [marked, setMarked] = useState(false);
  const { mutate } = useMarkReadAction();
  // Absent or still-loading prefs behave like the default (show): the
  // marker must never flicker off while the query warms up.
  const showWeakUnread = useQuery(prefsQuery).data?.show_weak_unread ?? true;
  if ((!unread && unreadComments === 0) || marked) return null;
  if (!showWeakUnread && unreadComments === 0 && !unblocked) return null;

  // The button's accessible name replaces the marker's own role="img"
  // label, so the count has to travel along.
  const label =
    unreadComments > 0
      ? `${unreadComments} new comment${unreadComments === 1 ? "" : "s"} — mark as read`
      : "new activity — mark as read";
  // min-w, not a fixed width: the 99+ badge runs ~27px, wider than the
  // 24px hit target, and the hover circle should still wrap it fully.
  //
  // Hover changes paint, never layout (T-928): the marker turns invisible
  // but stays in flow, and the check lies over it. The marker is the box's
  // first flex item, so it supplies the baseline a narrow list aligns its
  // rows by; an icon has no baseline of its own, and swapping one in
  // shifted the whole row as the pointer arrived.
  return (
    <button
      type="button"
      className="group relative inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMarked(true);
        mutate({ slug, number }, { onError: () => setMarked(false) });
      }}
    >
      <span className="inline-flex group-hover:invisible group-focus-visible:invisible">
        <UnreadMarker
          unread={unread}
          unreadComments={unreadComments}
          muted={muted}
        />
      </span>
      <CheckIcon className="absolute inset-0 m-auto hidden size-3.5 group-hover:block group-focus-visible:block" />
    </button>
  );
}
