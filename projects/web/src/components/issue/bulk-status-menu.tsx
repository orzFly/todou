import { cn } from "@orz/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import type { Status } from "@todou/shared";
import { ChevronDownIcon, CircleDotIcon } from "lucide-react";
import { useCallback } from "react";
import { toast } from "sonner";
import { useBulkIssueMutation } from "@/api/issues.ts";
import { statusesQuery } from "@/api/queries.ts";
import {
  BULK_CHEVRON,
  BULK_TEXT,
  BulkButton,
} from "@/components/issue/bulk-button.tsx";
import { PICKER_ROW } from "@/components/issue/picker-row.ts";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { useSelectedRows } from "@/lib/use-selected-rows.ts";

/**
 * Moves a selection of cards to one status (T-707). Knows nothing about the
 * page holding the selection, so the board's can use it as the list's does.
 *
 * Not `StatusMenu`: that one marks the card's current status, and a selection
 * has none — it may span every status there is.
 */
export function BulkStatusMenu({
  slug,
  statuses,
  issueNumbers,
  onMoved,
}: {
  slug: string;
  statuses: readonly Status[];
  issueNumbers: readonly number[];
  /** Called as the move is sent, which is when a selection is spent. */
  onMoved?: () => void;
}) {
  const move = useMoveSelection(slug, issueNumbers, onMoved);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <BulkButton
          label="Set status"
          icon={<CircleDotIcon />}
          disabled={issueNumbers.length === 0}
          data-testid="bulk-status-trigger"
        >
          <span className={BULK_TEXT}>Set status</span>
          <ChevronDownIcon className={BULK_CHEVRON} />
        </BulkButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-64">
        <BulkStatusItems statuses={statuses} onPick={move} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The status rows, shared with the overflow menu's submenu (T-775). */
export function BulkStatusItems({
  statuses,
  onPick,
}: {
  statuses: readonly Status[];
  onPick: (status: Status) => void;
}) {
  return statuses.map((s) => (
    <DropdownMenuItem
      key={s.id}
      className={cn(PICKER_ROW, "cursor-pointer")}
      onSelect={() => onPick(s)}
    >
      <StatusPill status={s} />
    </DropdownMenuItem>
  ));
}

/**
 * The selection's cards as they stand in the cache, moved together: where
 * each one is now is what Undo puts it back to.
 */
export function useMoveSelection(
  slug: string,
  issueNumbers: readonly number[],
  onMoved?: () => void,
): (status: Status) => void {
  const rows = useSelectedRows(slug, issueNumbers);
  const move = useUndoableBulkStatus(slug);
  return (status) => {
    const from = new Map(rows.map((row) => [row.number, row.status.id]));
    move(
      issueNumbers.map((number) => ({
        number,
        fromStatusId: from.get(number),
      })),
      status,
    );
    onMoved?.();
  };
}

/** A card a bulk move takes, and the status it leaves; unknown when no cached row had it. */
export type BulkMove = { number: number; fromStatusId: number | undefined };

/**
 * A bulk status move that says what it did and offers it back (T-797): once
 * the server has taken every card, a toast names how many moved and where,
 * and its Undo returns each card to the status it left, one request per
 * status. A refused request says nothing here: the mutation's own error toast
 * does, and its rollback has already put the cards back.
 *
 * Toast and Undo hang off the promise rather than the hook's callbacks,
 * because the selection this acts on is spent as the move is sent: the bar
 * that called it has unmounted long before the server answers.
 */
export function useUndoableBulkStatus(
  slug: string,
): (moves: readonly BulkMove[], status: Status) => void {
  const queryClient = useQueryClient();
  const { mutateAsync } = useBulkIssueMutation();
  return useCallback(
    (moves, status) => {
      const send = (issueNumbers: readonly number[], to: Status) =>
        mutateAsync({
          slug,
          issueNumbers,
          change: { kind: "status", status: to },
        });
      const undo = async (moved: readonly BulkMove[]) => {
        const known =
          queryClient.getQueryData(statusesQuery(slug).queryKey) ?? [];
        const byStatus = new Map<number, number[]>();
        for (const { number, fromStatusId } of moved) {
          if (fromStatusId === undefined) continue;
          byStatus.set(fromStatusId, [
            ...(byStatus.get(fromStatusId) ?? []),
            number,
          ]);
        }
        // One after another: each move snapshots the cache to roll back to,
        // and two in flight at once would each restore the other's rows.
        for (const [statusId, numbers] of byStatus) {
          const back = known.find((s) => s.id === statusId);
          if (back === undefined) continue;
          await send(numbers, back);
        }
      };
      send(
        moves.map((move) => move.number),
        status,
      ).then(
        () => {
          const moved = moves.filter((move) => move.fromStatusId !== status.id);
          if (moved.length === 0) return;
          toast(movedMessage(moved.length, status.name), {
            action: {
              label: "Undo",
              onClick: () => {
                undo(moved).catch(() => {});
              },
            },
          });
        },
        // Said by the mutation's own error toast.
        () => {},
      );
    },
    [mutateAsync, queryClient, slug],
  );
}

export function movedMessage(count: number, statusName: string): string {
  return `Moved ${count} ${count === 1 ? "issue" : "issues"} to ${statusName}`;
}
