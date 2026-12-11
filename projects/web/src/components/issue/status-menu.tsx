import { Button } from "@orz/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import type { Status } from "@todou/shared";
import type { ReactElement } from "react";
import { StatusPill } from "@/components/issue/status-pill.tsx";

/**
 * A status that opens the project's statuses — the sidebar's and a row's
 * alike. Without `onStatus` it stays the bare status: below `issue.triage`,
 * or on a trashed card, there is nothing to open that the server would not
 * refuse. With it, a ghost button carries the hover, the focus ring and the
 * touch target a status no longer has a box for (T-798).
 *
 * `trigger` replaces that button where the status is a field's value (the
 * sidebar's `FieldValue`); a list row and the inbox keep the default.
 *
 * The statuses are one radio group: the menu marks the current one with its
 * own check, and every row is as tall as any other menu's (T-745).
 *
 * `dot` reaches the trigger's pill only: an issue row already opens with the
 * status's dot (T-935). The options keep theirs.
 */
export function StatusMenu({
  status,
  statuses,
  onStatus,
  trigger,
  dot = true,
}: {
  status: Status;
  statuses: readonly Status[];
  onStatus?: (status: Status) => void;
  trigger?: ReactElement;
  dot?: boolean;
}) {
  if (!onStatus) return <StatusPill status={status} dot={dot} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          // font-normal: the button's own weight would draw this status
          // bolder than every other StatusPill.
          <Button variant="ghost" size="xs" className="font-normal">
            <StatusPill status={status} dot={dot} />
          </Button>
        )}
      </DropdownMenuTrigger>
      {/* Named: on a phone the menu rises as a sheet titled by its name,
          and the trigger shows only the current value. */}
      <DropdownMenuContent align="start" aria-label="Status">
        <DropdownMenuRadioGroup
          value={String(status.id)}
          onValueChange={(id) => {
            const picked = statuses.find((s) => String(s.id) === id);
            if (picked !== undefined) onStatus(picked);
          }}
        >
          {statuses.map((s) => (
            <DropdownMenuRadioItem key={s.id} value={String(s.id)}>
              <StatusPill status={s} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
