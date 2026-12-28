import { Badge } from "@orz/ui/components/badge";
import type { Label } from "@todou/shared";
import { groupLabelsByPrefix, splitLabelName } from "@/lib/labels.ts";

/**
 * The only two ways a label reaches the screen (T-715): one label, or a list
 * of them. Both draw the same atom — a `prefix:` in muted text beside a chip
 * holding the value, or the whole name in the chip when there is no prefix —
 * and a list only folds a repeated prefix. Neither takes styling props: a
 * second look for a label was how the sidebar and the timeline came to
 * disagree, and `label-status-rendering.test.ts` fails on any drawing that
 * goes around these two.
 */
export function LabelChip({ label }: { label: Label }) {
  return (
    <LabelGroup prefix={splitLabelName(label.name).prefix} labels={[label]} />
  );
}

/**
 * A wrapping container breaks between groups. A prefix's chips can outgrow a
 * line on their own (eleven `area:` labels in the sidebar, T-1004), so they
 * break again inside their group, each line starting under the first chip:
 * the prefix stays at the top left of what it names.
 */
export function LabelChips({ labels }: { labels: Label[] }) {
  const { groups, plain } = groupLabelsByPrefix(labels);
  return (
    <>
      {plain.map((label) => (
        <LabelGroup key={label.id} prefix={null} labels={[label]} />
      ))}
      {groups.map((group) => (
        <LabelGroup
          key={group.prefix}
          prefix={group.prefix}
          labels={group.labels}
        />
      ))}
    </>
  );
}

/*
 * In running text (a timeline sentence) the group stands on the words'
 * baseline, as a status does (T-1207), and that is its first box's: the
 * prefix's, or the first chip's.
 *
 * `min-w-0` lets a group wider than its line narrow to the line, which is what
 * makes its chips wrap rather than push past the edge; `max-w-full` does the
 * same where the line is of running text (T-1251).
 *
 * The prefix's box is a chip's height with its text centred, and the group
 * aligns to the top rather than the centre: on one line that puts the prefix
 * exactly where centring did, and once the chips wrap it keeps the prefix
 * beside the first line instead of halfway down the group. `data-*` names the
 * parts for the real-browser check (`scripts/label-wrap-smoke.mjs`).
 */
function LabelGroup({
  prefix,
  labels,
}: {
  prefix: string | null;
  labels: Label[];
}) {
  const chips = labels.map((label) => (
    <Chip
      key={label.id}
      label={label}
      text={prefix ? splitLabelName(label.name).value : label.name}
    />
  ));
  if (!prefix) {
    return (
      <span
        data-label-group=""
        className="todou-label-chip-group inline-flex min-w-0 max-w-full items-center"
      >
        {chips}
      </span>
    );
  }
  return (
    <span
      data-label-group=""
      className="todou-label-chip-group inline-flex min-w-0 max-w-full items-start"
    >
      <span
        data-label-scope=""
        className="todou-label-chip-scope flex shrink-0 items-center whitespace-nowrap"
      >
        {prefix}
      </span>
      <span
        data-label-values=""
        className="todou-label-chip-values flex min-w-0 flex-wrap items-center"
      >
        {chips}
      </span>
    </span>
  );
}

/**
 * Tinted chip with no dot (T-90), so it reads differently from a status at a
 * glance. The stored colour is a tag colour handed to orz's marker (T-812):
 * the theme draws its hue at a lightness that holds 4.5:1 on the chip's own
 * fill, and that fill is opaque, so a highlighted menu row or a hovered list
 * row under the chip changes nothing. Writing the colours here instead is how
 * a chip once fell to 1.94:1, and to 3.69:1 on a highlighted row;
 * `label-chip-contrast.test.ts` measures what the marker writes.
 *
 * `shrink min-w-0` in place of the Badge's `shrink-0`, so a chip that cannot
 * fit truncates rather than overflowing its row; `overflow-clip` in place of
 * its `overflow-hidden`, because `hidden` would move the chip's baseline to
 * its bottom edge where it sits in a sentence.
 */
function Chip({ label, text }: { label: Label; text: string }) {
  return (
    <Badge
      variant="marker"
      color={label.color}
      className="shrink min-w-0 overflow-clip"
      title={label.name}
    >
      {/* `text-overflow` has no effect on the inline-flex box itself, hence the
          inner span, clipped for the same baseline reason as the chip. */}
      <span className="min-w-0 overflow-clip text-ellipsis">{text}</span>
    </Badge>
  );
}
