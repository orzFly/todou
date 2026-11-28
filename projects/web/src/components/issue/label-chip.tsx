import { Badge } from "@orz/ui/components/badge";
import type { Label } from "@todou/shared";
import { XIcon } from "lucide-react";
import { type CSSProperties, Fragment } from "react";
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
 *
 * `onRemove` adds behaviour, not a look: a remove button after each chip,
 * inside its group, so an editable list still folds its prefixes the way
 * every read-only one does.
 */
export function LabelChips({
  labels,
  onRemove,
}: {
  labels: Label[];
  onRemove?: (label: Label) => void;
}) {
  const { groups, plain } = groupLabelsByPrefix(labels);
  return (
    <>
      {groups.map((group) => (
        <LabelGroup
          key={group.prefix}
          prefix={group.prefix}
          labels={group.labels}
          onRemove={onRemove}
        />
      ))}
      {plain.map((label) => (
        <LabelGroup
          key={label.id}
          prefix={null}
          labels={[label]}
          onRemove={onRemove}
        />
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
  onRemove,
}: {
  prefix: string | null;
  labels: Label[];
  onRemove?: (label: Label) => void;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 align-middle">
      {prefix && (
        <span className="text-ui-xs text-muted-foreground">{prefix}</span>
      )}
      {labels.map((label) => (
        <Fragment key={label.id}>
          <Chip
            label={label}
            text={prefix ? splitLabelName(label.name).value : label.name}
          />
          {onRemove && (
            <button
              type="button"
              aria-label={`remove ${label.name}`}
              className="cursor-pointer text-muted-foreground hover:text-foreground"
              onClick={() => onRemove(label)}
            >
              <XIcon className="size-3" />
            </button>
          )}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * Tinted chip (T-90): orz's outline Badge, a `${color}22` background, and no
 * dot, so it reads differently from a status at a glance.
 *
 * The text keeps the label's hue with its lightness held in range — at most
 * 0.42 light, at least 0.85 dark — so a user-picked yellow or white stays
 * readable on page, card and popover alike. `label-chip-contrast.test.ts`
 * reads both bounds out of this file and holds them to 4.5:1 on every
 * default-style palette. A browser without relative colour syntax drops the
 * declaration and the text inherits the ordinary text colour.
 *
 * `shrink min-w-0` in place of the Badge's `shrink-0`, so a chip that cannot
 * fit truncates rather than overflowing its row; `overflow-clip` in place of
 * its `overflow-hidden`, because `hidden` would move the chip's baseline to
 * its bottom edge where it sits in a sentence.
 */
function Chip({ label, text }: { label: Label; text: string }) {
  return (
    <Badge
      variant="outline"
      className="shrink min-w-0 overflow-clip text-[oklch(from_var(--label)_min(l,0.42)_c_h)] dark:text-[oklch(from_var(--label)_max(l,0.85)_c_h)]"
      style={
        {
          "--label": label.color,
          backgroundColor: `${label.color}22`,
          borderColor: `${label.color}55`,
        } as CSSProperties
      }
      title={label.name}
    >
      {/* `text-overflow` has no effect on the inline-flex box itself, hence the
          inner span, clipped for the same baseline reason as the chip. */}
      <span className="min-w-0 overflow-clip text-ellipsis">{text}</span>
    </Badge>
  );
}
