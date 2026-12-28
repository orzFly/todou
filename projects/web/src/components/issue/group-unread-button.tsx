import { useQuery } from "@tanstack/react-query";
import type { Status, UnreadTotal } from "@todou/shared";
import { clsx } from "clsx";
import { CheckCheckIcon } from "lucide-react";
import {
  groupMatching,
  type UnreadOf,
  useGroupUnread,
} from "@/api/group-unread.ts";
import { prefsQuery } from "@/api/prefs.ts";
import { useMarkAllReadAction } from "@/api/reads.ts";
import { isUnread } from "@/api/unread-totals.ts";
import { MarkReadSwitch } from "@/components/issue/mark-read-button.tsx";
import { UnreadBadge } from "@/components/unread-badge.tsx";

/**
 * What a group has unread, at the end of its head: the markers of its rows
 * merged into one, over the column they stand in, and pressed as they are to
 * read them all (T-1140). A count of comments, or a dot where there is only
 * activity, which the reader's preference hides here as it does on a row.
 * Grey only where every one of them is muted.
 */
export function GroupUnreadButton({
  total,
  label,
  disabled,
  onRead,
  className,
}: {
  total: UnreadTotal | undefined;
  /** What pressing it does, naming the group. */
  label: string;
  disabled?: boolean;
  /** Left out where it only says how much, as on a column folded to a strip. */
  onRead?: () => void;
  className?: string;
}) {
  const showWeakUnread = useQuery(prefsQuery).data?.show_weak_unread ?? true;
  if (total === undefined || total.issues === 0) return null;
  if (total.comments === 0 && !showWeakUnread) return null;
  const marker =
    total.comments > 0 ? (
      <UnreadBadge count={total.comments} muted={total.muted} />
    ) : (
      <span
        className="todou-unread-marker"
        data-muted={total.muted ? "" : undefined}
      />
    );
  const look = clsx("todou-group-unread-button", className);
  return onRead === undefined ? (
    <span className={look}>{marker}</span>
  ) : (
    <MarkReadSwitch
      label={label}
      check={CheckCheckIcon}
      disabled={disabled}
      onClick={onRead}
      className={look}
    >
      {marker}
    </MarkReadSwitch>
  );
}

/** The same for the cards of one status: a list's group, a board's column. */
export function StatusUnreadButton({
  status,
  folded = false,
  className,
  ...group
}: Omit<UnreadOf, "statusId"> & {
  status: Pick<Status, "id" | "name">;
  folded?: boolean;
  className?: string;
}) {
  const { slug, search, page } = group;
  const unread = useGroupUnread({ ...group, statusId: status.id });
  const { mutate, isPending } = useMarkAllReadAction();
  const read = () =>
    mutate({
      slug,
      scope: status.name,
      upTo: unread?.read.up_to,
      group: {
        statusId: status.id,
        matching: groupMatching(status.id, search),
        picked: unread?.read.matching,
        numbers: (page?.items ?? [])
          .filter(isUnread)
          .map(({ number }) => number),
      },
    });
  return (
    <GroupUnreadButton
      total={unread?.total}
      label={`Mark ${status.name} as read`}
      disabled={isPending}
      onRead={folded ? undefined : read}
      className={className}
    />
  );
}
