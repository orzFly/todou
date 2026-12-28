import { Checkbox, SelectSlot } from "@orz/ui/components/checkbox";
import type { Status } from "@todou/shared";
import type { CSSProperties } from "react";

/**
 * The only drawing of a status (T-715), in menus and completions as much as
 * on a card: no styling props, and `label-status-rendering.test.ts` fails on
 * any drawing that goes around it. The sanctioned exceptions are below:
 * StatusHeading, the colour of a board column (`statusColumnColor`, T-915),
 * and that of a groove, a block or a reference's glyph in a status's colour
 * (`statusColor`, T-1085, T-1207).
 *
 * No box: a stake in its colour and the name, so it reads apart from a label
 * chip at a glance (T-798). `shrink-0` because on a shared line the labels are
 * what give ground, and `max-w-full` because a name can be longer than the line
 * (T-1251): it is cut there, and never pushes past it. In a sentence its name stands on the words' baseline, which is
 * what an inline box does unless told otherwise: `align-middle` hung it 0.6px
 * under them, a whole pixel once drawn (T-1207).
 *
 * The prop is only the face of a status so that timeline events, whose
 * payloads are name-and-id snapshots, can render one too.
 */
export function StatusPill({
  status,
}: {
  status: Pick<Status, "name" | "color">;
}) {
  return (
    <span
      className="todou-status-pill inline-flex max-w-full shrink-0 items-center whitespace-nowrap"
      title={status.name}
    >
      <span
        className="todou-status-pill-dot shrink-0"
        style={{ backgroundColor: status.color }}
        aria-hidden
      />
      {/* The pill's baseline is its name's: the stake, which comes first, has
          none and would lend its foot. Cut on one axis alone, or Safari
          takes the foot of the name's box for its baseline (T-574). */}
      <span className="min-w-0 self-baseline overflow-x-clip text-ellipsis">
        {status.name}
      </span>
    </span>
  );
}

/**
 * What a pill stands in on a line that is a card's title first: two fifths of
 * it at the most, or a long name leaves the title a letter wide (T-1251).
 */
export const STATUS_ASIDE = "flex max-w-2/5 shrink-0";

/**
 * What a box that is drawn in a status's colour takes as its `style`; the
 * sheet mixes the colour into the box's ground.
 */
export function statusColor(status: Pick<Status, "color">): CSSProperties {
  return { "--todou-status": status.color } as CSSProperties;
}

/**
 * A status as the title of what it groups — the issue list's group header and
 * a board column. Kept apart from the pill by the user's decision on T-715;
 * it renders into the caller's flex row, whose gap and text size it takes.
 * Only the name gives ground: a long one truncates rather than squeezing the
 * count beside it (T-303).
 *
 * `select` is behaviour, not a second drawing: the select-all box of a board
 * column takes the stake's cell, so the name does not move when it appears
 * (T-732), and that of a list's group stands `apart`. The caller's row passes
 * `revealed` while the pointer is on it, which shows the box. Without it the
 * output is what it always was.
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
  apart = false,
}: {
  status: Pick<Status, "name" | "color">;
  as?: "span" | "h2";
  id?: string;
  /**
   * The box keeps a place of its own before the colour, over the boxes of the
   * rows below it, where a list's rows have a column of them.
   */
  apart?: boolean;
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
      className="todou-status-heading-dot shrink-0"
      style={{ backgroundColor: status.color }}
      aria-hidden
    />
  );
  return (
    <>
      {select && apart ? (
        <>
          <Checkbox
            aria-label={select.label}
            checked={select.indeterminate ? "indeterminate" : select.checked}
            disabled={select.disabled}
            onCheckedChange={select.onChange}
            data-revealed={select.revealed && !select.disabled ? "" : undefined}
            className="todou-status-heading-box touch:hidden"
          />
          {dot}
        </>
      ) : select ? (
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
      <Name id={id} className="todou-status-heading-name min-w-0 truncate">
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
