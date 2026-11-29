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
 * Each group is a single inline-flex unit so a wrapping container breaks
 * between groups, never inside one.
 */
export function LabelChips({ labels }: { labels: Label[] }) {
  const { groups, plain } = groupLabelsByPrefix(labels);
  return (
    <>
      {groups.map((group) => (
        <LabelGroup
          key={group.prefix}
          prefix={group.prefix}
          labels={group.labels}
        />
      ))}
      {plain.map((label) => (
        <LabelGroup key={label.id} prefix={null} labels={[label]} />
      ))}
    </>
  );
}

/*
 * `align-middle` only acts where a label sits in running text (a timeline
 * sentence); everywhere else the group is a flex item and ignores it.
 */
function LabelGroup({
  prefix,
  labels,
}: {
  prefix: string | null;
  labels: Label[];
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 align-middle">
      {prefix && (
        <span className="text-ui-xs text-muted-foreground">{prefix}</span>
      )}
      {labels.map((label) => (
        <Chip
          key={label.id}
          label={label}
          text={prefix ? splitLabelName(label.name).value : label.name}
        />
      ))}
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
