import { Checkbox, SelectSlot } from "@orz/ui/components/checkbox";
import { enumLookup, type Status } from "@todou/shared";
import { clsx } from "clsx";
import type { CSSProperties } from "react";

/**
 * What a drawing of a status needs. Its project may have deleted it: the
 * timeline of a card that was in it knows no more than its name.
 */
export type StatusFace = Pick<Status, "name" | "color" | "progress"> & {
  category: Status["category"] | "deleted";
};

/**
 * The glyph of a status, before its name and before a reference to a card in
 * it (T-1222): a cup that fills as the status stands further along its
 * project, open at the top until the status is a closed one, which has the lid
 * on. A skin may draw another in its place, by hiding what is in it.
 *
 * `className` is for where it stands, which is all that callers differ in.
 *
 * Its lines are on whole pixels at the 14px it has in a row, or an ordinary
 * screen blurs them.
 */
export function StatusGlyph({
  status,
  className,
}: {
  status: Omit<StatusFace, "name">;
  className?: string;
}) {
  const { category, progress } = status;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 14"
      fill="currentColor"
      className={clsx("todou-status-glyph shrink-0", className)}
      data-closed={category === "closed" ? "" : undefined}
      style={statusColor(status)}
    >
      {enumLookup(
        { open: <Cup level={progress ?? 0} />, closed: CLOSED_CUP },
        category,
        () => NO_CUP,
        "issue status category",
      )}
    </svg>
  );
}

function Cup({ level }: { level: number }) {
  return (
    <>
      <path d="M1 2H11V13H1z" opacity={0.2} />
      {level > 0 && (
        // Two pixels of the rim stay dry, however far along it is.
        <path d={`M1 ${(12 - 10 * level).toFixed(2)}H11V13H1z`} />
      )}
      <path
        d="M1 1V11a2 2 0 0 0 2 2H9a2 2 0 0 0 2-2V1"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
      />
    </>
  );
}

const CLOSED_CUP = (
  <path d="M2 0H10A2 2 0 0 1 12 2V3H0V2A2 2 0 0 1 2 0zM0 5H12V11A3 3 0 0 1 9 14H3A3 3 0 0 1 0 11z" />
);

/** Neither open nor closed: deleted since, or of a kind not known here. */
const NO_CUP = (
  <>
    <path d="M1 1H11V13H1z" opacity={0.2} />
    <rect
      x={1}
      y={1}
      width={10}
      height={12}
      rx={2}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
    />
  </>
);

/**
 * The only drawing of a status (T-715), in menus and completions as much as
 * on a card: no styling props, and `label-status-rendering.test.ts` fails on
 * any drawing that goes around it. The sanctioned exceptions are below:
 * StatusHeading, the name beside a reference that has the glyph already
 * (`StatusName`, T-1222), the colour of a board column (`statusColumnColor`,
 * T-915), and that of a groove or a block in a status's colour (`statusColor`,
 * T-1085).
 *
 * No box: its glyph and the name, so it reads apart from a label
 * chip at a glance (T-798). `shrink-0` because on a shared line the labels are
 * what give ground, and `max-w-full` because a name can be longer than the line
 * (T-1251): it is cut there, and never pushes past it. In a sentence its name stands on the words' baseline, which is
 * what an inline box does unless told otherwise: `align-middle` hung it 0.6px
 * under them, a whole pixel once drawn (T-1207).
 *
 * The prop is only the face of a status so that timeline events, whose
 * payloads are name-and-id snapshots, can render one too.
 */
export function StatusPill({ status }: { status: StatusFace }) {
  return (
    <span
      className="todou-status-pill inline-flex max-w-full shrink-0 items-center whitespace-nowrap"
      title={status.name}
    >
      <StatusGlyph status={status} />
      {/* The pill's baseline is its name's: the glyph, which comes first, has
          none and would lend its foot. Cut on one axis alone, or Safari
          takes the foot of the name's box for its baseline (T-574). */}
      <span className="min-w-0 self-baseline overflow-x-clip text-ellipsis">
        {status.name}
      </span>
    </span>
  );
}

/**
 * A status by its name, on the line of a reference to the card that is in it:
 * the glyph is before the reference, and a second one says nothing (T-1222).
 */
export function StatusName({ status }: { status: Pick<Status, "name"> }) {
  return (
    <span
      className="todou-status-name inline-block max-w-full overflow-x-clip text-ellipsis whitespace-nowrap"
      title={status.name}
    >
      {status.name}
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
 * column takes the glyph's cell, so the name does not move when it appears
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
  status: StatusFace;
  as?: "span" | "h2";
  id?: string;
  /**
   * The box keeps a place of its own before the glyph, over the boxes of the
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
  const glyph = <StatusGlyph status={status} />;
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
          {glyph}
        </>
      ) : select ? (
        <SelectSlot
          icon={glyph}
          revealed={select.revealed && !select.disabled}
          aria-label={select.label}
          checked={select.indeterminate ? "indeterminate" : select.checked}
          disabled={select.disabled}
          onCheckedChange={select.onChange}
          // Touch gets no selection here, so no invisible box to tap.
          className="touch:pointer-events-none"
        />
      ) : (
        glyph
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
