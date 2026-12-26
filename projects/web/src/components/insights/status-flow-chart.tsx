import { type Bucket, enumValue, type RoleEntry } from "@todou/shared";
import {
  bandPath,
  ChartFrame,
  type ChartLegendEntry,
  type ChartReadout,
  ChartYAxis,
  countScale,
  type InsightsBucketProps,
  PLOT_BOTTOM,
  PLOT_TOP,
  readoutText,
  timeScale,
} from "./chart-frame.tsx";

function isOpen(status: RoleEntry): boolean {
  return enumValue(status.category, "status category") === "open";
}

// Actual status category defines this chart independently of configured burn roles.
function openStatuses(statuses: readonly RoleEntry[]): RoleEntry[] {
  return statuses
    .filter(isOpen)
    .sort((a, b) => a.position - b.position || a.status_id - b.status_id);
}

function openLegend(open: readonly RoleEntry[]): ChartLegendEntry[] {
  return open.map((status) => ({ label: status.name, color: status.color }));
}

/** What the chart will name, out of the statuses its answer comes with. */
export const statusFlowLegend = (statuses: readonly RoleEntry[]) =>
  openLegend(openStatuses(statuses));

// An unknown card could sit in any status, so one of them leaves every count,
// and the total, unknown.
function statusFlowReadout(
  bucket: Bucket,
  open: readonly RoleEntry[],
): ChartReadout {
  const stock =
    !bucket.stock ||
    bucket.stock.open_total.value === null ||
    bucket.stock.unknown_cards > 0
      ? null
      : bucket.stock;
  const counts = open.map(
    (status) =>
      stock?.by_status.find((entry) => entry.status_id === status.status_id)
        ?.count ?? 0,
  );
  return {
    entries: openLegend(open).map((entry, index) => ({
      ...entry,
      value: stock ? String(counts[index]) : "—",
    })),
    total: {
      label: "Open",
      value: stock
        ? String(counts.reduce((sum, count) => sum + count, 0))
        : "—",
    },
  };
}

export function statusFlowBucketRead(
  bucket: Bucket,
  statuses: readonly RoleEntry[],
): string {
  return readoutText(statusFlowReadout(bucket, statuses.filter(isOpen)));
}

export function StatusFlowChart(props: InsightsBucketProps) {
  const { buckets, statuses } = props.data;
  const open = openStatuses(statuses);
  const counts = buckets.map((bucket) => {
    if (
      !bucket.stock ||
      bucket.stock.open_total.value === null ||
      bucket.stock.unknown_cards > 0
    )
      return null;
    return open.map(
      (status) =>
        bucket.stock?.by_status.find(
          (entry) => entry.status_id === status.status_id,
        )?.count ?? 0,
    );
  });
  const scale = countScale(
    Math.max(
      0,
      ...counts.map(
        (values) => values?.reduce((sum, count) => sum + count, 0) ?? 0,
      ),
    ),
    PLOT_TOP,
    PLOT_BOTTOM,
  );
  const x = timeScale(buckets);

  return (
    <ChartFrame
      {...props}
      title="Status flow chart"
      legend={openLegend(open)}
      readout={(bucket) => statusFlowReadout(bucket, open)}
    >
      <ChartYAxis scale={scale} label="Open" top={PLOT_TOP} />
      {open.map((status, statusIndex) => {
        const bands = counts.map((values): [number, number] | null => {
          if (!values) return null;
          const lower = values
            .slice(0, statusIndex)
            .reduce((sum, count) => sum + count, 0);
          return [lower, lower + (values[statusIndex] ?? 0)];
        });
        return (
          <path
            key={status.status_id}
            data-series="open-stock"
            data-status-id={status.status_id}
            d={bandPath(buckets, bands, x, scale.y)}
            fill={status.color}
            // Opaque, so a band is the colour of its legend swatch; a card-
            // coloured hairline keeps two bands apart at any scale.
            stroke="var(--orz-card)"
            strokeWidth={1}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </ChartFrame>
  );
}
