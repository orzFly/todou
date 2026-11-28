import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import type { Status } from "@todou/shared";
import { CheckIcon } from "lucide-react";
import { PICKER_ROW } from "@/components/issue/picker-row.ts";
import { StatusPill } from "@/components/issue/status-pill.tsx";

/**
 * A status that opens the project's statuses — the sidebar's and a row's
 * alike. Without `onStatus` it stays the bare status: below `issue.triage`,
 * or on a trashed card, there is nothing to open that the server would not
 * refuse. With it, a ghost button carries the hover, the focus ring and the
 * touch target a status no longer has a box for (T-798).
 *
 * Sized and laid out like the Labels and Assignees pickers it sits beside
 * (T-719): the shared menu default is the trigger's width, which for a pill
 * is narrower than "Ready to Ship".
 */
export function StatusMenu({
  status,
  statuses,
  onStatus,
}: {
  status: Status;
  statuses: readonly Status[];
  onStatus?: (status: Status) => void;
}) {
  if (!onStatus) return <StatusPill status={status} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* font-normal: the button's own weight would draw this status
            bolder than every other StatusPill. */}
        <Button variant="ghost" size="xs" className="font-normal">
          <StatusPill status={status} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-64">
        {statuses.map((s) => (
          <DropdownMenuItem
            key={s.id}
            className={cn(PICKER_ROW, "cursor-pointer")}
            onSelect={() => onStatus(s)}
          >
            <StatusPill status={s} />
            <span className="ml-auto w-4 shrink-0">
              {s.id === status.id && <CheckIcon className="size-4" />}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
