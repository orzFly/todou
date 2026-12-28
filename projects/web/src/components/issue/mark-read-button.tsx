import { useQuery } from "@tanstack/react-query";
import type { MuteReason } from "@todou/shared";
import { clsx } from "clsx";
import { CheckIcon, type LucideIcon } from "lucide-react";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import { prefsQuery } from "@/api/prefs.ts";
import { useMarkReadAction } from "@/api/reads.ts";
import { UnblockedBadge } from "@/components/issue/attention-badge.tsx";
import { UnreadMarker } from "@/components/issue/unread-marker.tsx";
import { HOLDS_LIST } from "@/lib/use-list-hold.ts";

const AsOfContext = createContext<(slug: string) => string | undefined>(
  () => undefined,
);

/**
 * Says of the rows in it when the server read them, so that a marker pressed
 * there reads what its row shows (T-1158): a list that is held shows less than
 * has come, and there is no Undo for one card. Asked on the click alone, for
 * the time changes with every read of the list and the rows with few.
 */
export function RowsAsOf({
  asOf,
  children,
}: {
  asOf: (slug: string) => string | undefined;
  children: ReactNode;
}) {
  const latest = useRef(asOf);
  latest.current = asOf;
  const ask = useCallback((slug: string) => latest.current(slug), []);
  return <AsOfContext.Provider value={ask}>{children}</AsOfContext.Provider>;
}

/**
 * The unread marker as a button (T-81): hover or focus flips the badge/dot
 * to a check, clicking marks the issue read without opening it. Local
 * `marked` state hides the marker even where the row's data is in no list the
 * hook patches (a search result). An error resets both layers, so the marker
 * comes back; so does what is said on the card after the row was read.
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
  // What the row said when it was pressed.
  const [marked, setMarked] = useState<string | null>(null);
  const { mutate } = useMarkReadAction();
  const asOf = useContext(AsOfContext);
  // Absent or still-loading prefs behave like the default (show): the
  // marker must never flicker off while the query warms up.
  const showWeakUnread = useQuery(prefsQuery).data?.show_weak_unread ?? true;
  const count = unreadComments > 0;
  const says = `${unreadComments} ${unread} ${unblocked}`;
  if (marked === says) return null;
  // Adjusted during render: anything else it says is news (T-1158).
  if (marked !== null) setMarked(null);
  const dot = !count && unread && !unblocked && (showWeakUnread || reminder);
  if (!unblocked && !count && !dot) return null;

  const markRead = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMarked(says);
    mutate(
      { slug, number, upTo: asOf(slug) },
      { onError: () => setMarked(null) },
    );
  };
  return (
    <span
      {...HOLDS_LIST}
      className="todou-mark-read-button-group inline-flex shrink-0 items-center"
    >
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
 * Hover changes paint, never layout (T-928): the check lies over the marker,
 * which stays in flow.
 */
export function MarkReadSwitch({
  label,
  check: Check = CheckIcon,
  disabled,
  onClick,
  className,
  children,
}: {
  label: string;
  /** What the marker turns into: one check for a card, two for a group. */
  check?: LucideIcon;
  disabled?: boolean;
  onClick: (event: MouseEvent) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={clsx(
        "todou-mark-read-button relative inline-flex min-w-6 shrink-0 items-center justify-center",
        className,
      )}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="todou-mark-read-button-marker inline-flex">
        {children}
      </span>
      <Check className="todou-mark-read-button-check absolute inset-0 m-auto" />
    </button>
  );
}
