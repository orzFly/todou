import { enumLookup, type MuteReason } from "@todou/shared";
import { clsx } from "clsx";
import { UnreadBadge } from "@/components/unread-badge.tsx";

const muteSuffixes = {
  project: " — the whole project is muted",
  forever: " — this card is muted",
  until_activity: " — this card is snoozed",
} satisfies Record<MuteReason, string>;

/**
 * Three-state unread marker (T-77): the count of new comments, a dot when
 * only events happened, nothing when read. The count is the Inbox button's
 * own `UnreadBadge` and the dot its colour (T-935): a second shape for a
 * number beside that badge would read as a second metric. Positioning stays
 * at the call sites.
 *
 * A muted card (T-372) keeps its marker — the unread is real, and the
 * settings page's counts depend on it staying honest — but drops the primary
 * for muted-foreground: primary is reserved for what is asking for attention
 * *now*, and this card has been told to wait. `muted-foreground` follows
 * the theme, so no dark: variants pair with it.
 */
export function UnreadMarker({
  unread,
  unreadComments,
  muted = null,
}: {
  unread: boolean;
  unreadComments: number;
  muted?: MuteReason | null;
}) {
  const suffix =
    muted === null
      ? ""
      : enumLookup(
          muteSuffixes,
          muted,
          (value) => ` — mute reason: ${value}`,
          "mute reason",
        );
  if (unreadComments > 0) {
    // Cap is display-only; the tooltip keeps the exact count.
    const label = `${unreadComments} new comment${unreadComments === 1 ? "" : "s"} since you last viewed${suffix}`;
    return (
      <UnreadBadge
        count={unreadComments}
        muted={muted !== null}
        title={label}
        // As a named image the exact count survives the visual 99+ cap for
        // screen readers too.
        role="img"
        aria-label={label}
      />
    );
  }
  if (unread) {
    return (
      <span
        className={clsx(
          "size-2 rounded-full",
          muted === null ? "bg-primary" : "bg-muted-foreground",
        )}
        title={`new activity since you last viewed${suffix}`}
      />
    );
  }
  return null;
}
