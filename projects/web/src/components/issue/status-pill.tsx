import { SelectSlot } from "@orz/ui/components/checkbox";
import type { Status } from "@todou/shared";
import type { MouseEvent } from "react";

/**
 * The only drawing of a status (T-715), in menus and completions as much as
 * on a card: no styling props, and `label-status-rendering.test.ts` fails on
 * any drawing that goes around it. StatusHeading below is one sanctioned
 * exception; the board column's colour, `statusColumnColor`, the second
 * (T-915).
 *
 * No box: the dot and the name, so it reads apart from a label chip at a
 * glance (T-798). `shrink-0` because on a shared line the labels are what
 * give ground; `align-middle` only acts in running text.
 *
 * The prop is only the face of a status so that timeline events, whose
 * payloads are name-and-id snapshots, can render one too.
 *
 * `dot={false}` is the pill split in two, not a second look: an issue row
 * opens its byline with the dot (`StatusDot`) and names the status at the far
 * end, so the name there goes without it (T-935).
 */
export function StatusPill({
  status,
  dot = true,
}: {
  status: Pick<Status, "name" | "color">;
  dot?: boolean;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 align-middle text-ui-sm whitespace-nowrap">
      {dot && <Dot status={status} />}
      {status.name}
    </span>
  );
}

function Dot({ status }: { status: Pick<Status, "color"> }) {
  return (
    <span
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: status.color }}
      aria-hidden
    />
  );
}

/**
 * The pill's dot alone, in a 16px cell: what opens an issue row's byline and
 * a board card's meta line (T-935). `select` makes the cell the row's
 * checkbox, as `StatusHeading`'s does for a group: the dot stands for "not
 * selected" and gives way to the box while `revealed`, checked or focused.
 *
 * `onClick` rather than `onCheckedChange`: only the click carries `shiftKey`,
 * and it fires for Space as well.
 */
export function StatusDot({
  status,
  select,
}: {
  status: Pick<Status, "name" | "color">;
  select?: {
    id: string;
    checked: boolean;
    revealed: boolean;
    label: string;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  };
}) {
  if (!select) {
    return (
      <span className="inline-grid size-4 shrink-0 place-items-center">
        <Dot status={status} />
      </span>
    );
  }
  return (
    <SelectSlot
      id={select.id}
      icon={<Dot status={status} />}
      revealed={select.revealed}
      aria-label={select.label}
      checked={select.checked}
      onClick={select.onClick}
      // Touch gets no selection here, so no invisible box to tap.
      className="touch:pointer-events-none"
    />
  );
}

/**
 * A status as the title of what it groups — the issue list's group header and
 * a board column. Kept apart from the pill by the user's decision on T-715;
 * it renders into the caller's flex row, whose gap and text size it takes.
 * Only the name gives ground: a long one truncates rather than squeezing the
 * count beside it (T-303).
 *
 * `select` is behaviour, not a second drawing: the select-all box of a board
 * column (T-732) or a list group (T-768) takes the dot's cell, so the name
 * does not move when it appears. The caller's row passes `revealed` while
 * the pointer is on it, which shows the box. Without it the output is what
 * it always was.
 *
 * `as` makes the name the heading of its section, which `id` lets the section
 * point at: a list group and a board column are headings a screen reader
 * jumps between (T-797). It draws nothing of its own.
 */
export function StatusHeading({
  status,
  select,
  as = "span",
  id,
}: {
  status: Pick<Status, "name" | "color">;
  as?: "span" | "h2";
  id?: string;
  select?: {
    checked: boolean;
    indeterminate: boolean;
    disabled: boolean;
    onChange: () => void;
    label: string;
    revealed?: boolean;
  };
}) {
  const Name = as;
  const dot = (
    <span
      className="size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: status.color }}
      aria-hidden
    />
  );
  return (
    <>
      {select ? (
        <SelectSlot
          icon={dot}
          revealed={select.revealed && !select.disabled}
          aria-label={select.label}
          checked={select.indeterminate ? "indeterminate" : select.checked}
          disabled={select.disabled}
          onCheckedChange={select.onChange}
          // Touch gets no selection here, so no invisible box to tap.
          className="touch:pointer-events-none"
        />
      ) : (
        dot
      )}
      <Name id={id} className="min-w-0 truncate font-medium">
        {status.name}
      </Name>
    </>
  );
}

/**
 * The colour a board column of this status wears (T-915), handed to orz's
 * `BoardColumn`, which draws the band and the tint itself. Read here so a
 * status's colour still has one owner.
 */
export function statusColumnColor(status: Pick<Status, "color">): string {
  return status.color;
}
