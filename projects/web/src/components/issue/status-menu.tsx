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
 * own check, and every row is as tall as any other menu's (T-745). Opened
 * before the project's statuses are here, it holds the current one until
 * they are; the control itself never waits for them (T-1088).
 */
export function StatusMenu({
  status,
  statuses,
  onStatus,
  trigger,
}: {
  status: Status;
  statuses: readonly Status[];
  onStatus?: (status: Status) => void;
  trigger?: ReactElement;
}) {
  if (!onStatus) {
    // As the trigger does, it gives way to what shares its line.
    return (
      <span className="flex min-w-0">
        <StatusPill status={status} />
      </span>
    );
  }
  const offered = statuses.length > 0 ? statuses : [status];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button
            variant="ghost"
            size="xs"
            className="todou-status-menu-trigger min-w-0 max-w-full shrink"
          >
            <StatusPill status={status} />
          </Button>
        )}
      </DropdownMenuTrigger>
      {/* Named: on a phone the menu rises as a sheet titled by its name,
          and the trigger shows only the current value. */}
      <DropdownMenuContent align="start" aria-label="Status">
        <DropdownMenuRadioGroup
          value={String(status.id)}
          onValueChange={(id) => {
            const picked = offered.find((s) => String(s.id) === id);
            if (picked !== undefined) onStatus(picked);
          }}
        >
          {offered.map((s) => (
            <DropdownMenuRadioItem key={s.id} value={String(s.id)}>
              <StatusPill status={s} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
