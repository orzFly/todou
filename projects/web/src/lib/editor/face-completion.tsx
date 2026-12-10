import type { Completion } from "@codemirror/autocomplete";
import {
  completionRowClass,
  reactOption,
} from "@orz/ui-codemirror/extensions/completion";
import type { Label, Status } from "@todou/shared";
import { LabelChip } from "@/components/issue/label-chip.tsx";
import { StatusPill } from "@/components/issue/status-pill.tsx";

/**
 * Completion rows that name a status or a label draw it the way every picker
 * does (T-739): the pill or the chip. The face already shows the name the
 * row inserts, so the theme hides the label text rather than print it twice.
 *
 * A WeakMap for the reason `user-completion.tsx` gives: CodeMirror owns the
 * `Completion` shape.
 */
const faces = new WeakMap<
  Completion,
  { status: Pick<Status, "name" | "color"> } | { label: Label }
>();

export function withStatus<C extends Completion>(
  completion: C,
  status: Pick<Status, "name" | "color">,
): C {
  faces.set(completion, { status });
  return completion;
}

export function withLabel<C extends Completion>(
  completion: C,
  label: Label,
): C {
  faces.set(completion, { label });
  return completion;
}

/** A face's row shows the face in place of the label text. */
export function faceOptionClass(completion: Completion): string {
  return faces.has(completion) ? completionRowClass.face : "";
}

export function faceOption() {
  return reactOption(20, "cm-completionFace", (completion) => {
    const face = faces.get(completion);
    if (face === undefined) return null;
    return "status" in face ? (
      <StatusPill status={face.status} />
    ) : (
      <LabelChip label={face.label} />
    );
  });
}

/**
 * A row that moves the card (`/close`, `/in-progress`) keeps its command as
 * its label and names where it lands as a move reads in the timeline: an
 * arrow, then the pill (T-926). The row carries no detail of its own, or
 * the name would be printed twice.
 */
const targets = new WeakMap<Completion, Pick<Status, "name" | "color">>();

export function withStatusTarget<C extends Completion>(
  completion: C,
  status: Pick<Status, "name" | "color">,
): C {
  targets.set(completion, status);
  return completion;
}

export function statusTargetOf(
  completion: Completion,
): Pick<Status, "name" | "color"> | undefined {
  return targets.get(completion);
}

/**
 * The row's detail, drawn: at 80 and with the detail's class, so it starts,
 * fills and is coloured as the words in every other row's detail are.
 *
 * The part centres what it holds, so the arrow and the pill share a box of
 * their own that sets them on one baseline, where the pill's name meets the
 * command's as a card row's does. In running text the pill's `align-middle`
 * would drop it 0.6px below. The space is unbreakable because a flex item
 * drops a trailing one.
 */
export function statusTargetOption() {
  return reactOption(
    80,
    "cm-completionDetail cm-completionTarget",
    (completion) => {
      const status = targets.get(completion);
      if (status === undefined) return null;
      return (
        <span className="flex items-baseline">
          {"→\u00a0"}
          <StatusPill status={status} />
        </span>
      );
    },
  );
}
