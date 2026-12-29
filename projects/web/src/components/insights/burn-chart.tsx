import type { Bucket } from "@todou/shared";
import {
  bandPath,
  bucketX,
  ChartFrame,
  type ChartReadout,
  ChartYAxis,
  chartValue,
  type InsightsBucketProps,
  lineCountScale,
  PLOT_BOTTOM,
  PLOT_TOP,
  stepPath,
  timeScale,
} from "./chart-frame.tsx";

const SCOPE = "var(--orz-muted-foreground)";
const COMPLETED = "var(--orz-chart-2)";
const REMAINING = "var(--orz-chart-1)";
const REMAINING_OPACITY = 0.35;

const SCOPE_ENTRY = { label: "Scope", color: SCOPE, line: true };
const COMPLETED_ENTRY = { label: "Completed", color: COMPLETED, line: true };
const REMAINING_ENTRY = {
  label: "Remaining",
  color: REMAINING,
  opacity: REMAINING_OPACITY,
};
export const BURN_LEGEND = [SCOPE_ENTRY, COMPLETED_ENTRY, REMAINING_ENTRY];

// The three are one snapshot: completed is what scope holds beyond remaining,
// so without both there is nothing to place on the axis at all.
function burnValues(
  bucket: Bucket,
): { scope: number; completed: number } | null {
  const scope = bucket.stock?.scope.value ?? null;
  const remaining = bucket.stock?.remaining.value ?? null;
  return scope === null || remaining === null
    ? null
    : { scope, completed: scope - remaining };
}

function burnReadout(bucket: Bucket): ChartReadout {
  const values = burnValues(bucket);
  return {
    entries: [
      { ...SCOPE_ENTRY, value: chartValue(bucket.stock?.scope) },
      {
        ...COMPLETED_ENTRY,
        value: values ? String(values.completed) : "—",
      },
      { ...REMAINING_ENTRY, value: chartValue(bucket.stock?.remaining) },
    ],
  };
}

export function BurnChart(props: InsightsBucketProps) {
  const { buckets } = props.data;
  const values = buckets.map(burnValues);
  const scope = values.map((value) => value?.scope ?? null);
  const completed = values.map((value) => value?.completed ?? null);
  const scale = lineCountScale(
    [...scope, ...completed].filter((value) => value !== null),
    PLOT_TOP,
    PLOT_BOTTOM,
  );
  const x = timeScale(buckets);
  const lines = [
    { series: "scope", stroke: SCOPE, width: 1.6, values: scope },
    { series: "completed", stroke: COMPLETED, width: 2.4, values: completed },
  ];

  return (
    <ChartFrame
      {...props}
      title="Burn chart"
      legend={BURN_LEGEND}
      readout={burnReadout}
    >
      <ChartYAxis scale={scale} top={PLOT_TOP} />
      <path
        data-series="remaining"
        d={bandPath(
          buckets,
          values.map((value) =>
            value ? [value.completed, value.scope] : null,
          ),
          x,
          scale.y,
        )}
        fill={REMAINING}
        fillOpacity={REMAINING_OPACITY}
      />
      {lines.map((line) => (
        <path
          key={line.series}
          data-series={line.series}
          d={stepPath(buckets, line.values, x, scale.y)}
          stroke={line.stroke}
          strokeWidth={line.width}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          fill="none"
        />
      ))}
      {lines.map((line) =>
        buckets.map((bucket, index) => {
          const value = line.values[index];
          if (value === null || value === undefined) return null;
          return (
            <circle
              key={`${line.series}-${bucket.start}`}
              data-series={`${line.series}-point`}
              data-bucket-index={index}
              data-value={value}
              cx={bucketX(bucket, x)}
              cy={scale.y(value)}
              r={index === props.selectedIndex ? 3 : 0}
              fill={line.stroke}
            />
          );
        }),
      )}
    </ChartFrame>
  );
}
