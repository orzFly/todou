import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@orz/ui/components/card";
import type { Bucket, BurnResponse, Measure } from "@todou/shared";
import { clsx } from "clsx";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { InsightsRange } from "@/lib/insights-search.ts";
import {
  type InsightsLink,
  spanContains,
  spanOverlap,
  type TimeSpan,
} from "@/lib/insights-selection.ts";
import {
  bucketSpanLabel,
  type InsightsTimeContext,
  timeTickLabel,
} from "@/lib/insights-time.ts";
import { canvasMeasurer } from "@/lib/ref-text-metrics.ts";

export interface InsightsSelectionProps {
  selectedIndex: number;
  onSelect: (index: number) => void;
  /** The chart beside this one is being read, so this one shows its readout too. */
  peerInspecting?: boolean;
  /** Must keep its identity across renders: a new one reports again. */
  onInspectingChange?: (inspecting: boolean) => void;
}

export interface InsightsBucketProps extends InsightsSelectionProps {
  data: BurnResponse;
  /** The page's range: with the response, it decides how times are written. */
  range: InsightsRange;
  className?: string;
  // One prop, not four: this component already has an `onSelect` of its own for
  // the inspected bucket, and the linked selection speaks in instants.
  link?: InsightsLink;
}

export interface ChartLegendEntry {
  label: string;
  color: string;
  line?: boolean;
  // A translucent fill's swatch has to be just as translucent, or the legend
  // shows a colour that appears nowhere in the chart.
  opacity?: number;
}

export interface ReadoutEntry extends ChartLegendEntry {
  value: string;
}

/** One interval as a chart reads it out: its series in legend order. */
export interface ChartReadout {
  entries: readonly ReadoutEntry[];
  total?: { label: string; value: string };
}

export function readoutText(readout: ChartReadout): string {
  return [...readout.entries, ...(readout.total ? [readout.total] : [])]
    .map((entry) => `${entry.label}: ${entry.value}`)
    .join(" · ");
}

export function LegendSwatch({ entry }: { entry: ChartLegendEntry }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        "todou-chart-swatch inline-block shrink-0",
        entry.line && "todou-chart-swatch--kind-line",
      )}
      style={{ backgroundColor: entry.color, opacity: entry.opacity }}
    />
  );
}

export interface ChartFrameProps extends InsightsBucketProps {
  title: string;
  legend: readonly ChartLegendEntry[];
  readout: (bucket: Bucket) => ChartReadout;
  children: ReactNode;
}

export const CHART_WIDTH = 560;
export const CHART_HEIGHT = 340;
export const PLOT_LEFT = 43;
// Every chart shares this plot rectangle so one x position means the same
// instant in all of them -- which is what makes the linked hover line up.
export const PLOT_RIGHT = 531;
export const PLOT_TOP = 30;
export const PLOT_BOTTOM = 295;

/**
 * An interval's two ends, each kept whole when the line has to wrap. A
 * reader's clock may put an ordinary space before AM or PM, and the box is
 * narrower than most ranges, so the break would otherwise land wherever the
 * width ran out -- "12:00" on one line and "PM" on the next.
 */
function SpanLine({ label }: { label: string }) {
  const dash = label.indexOf("\u2013");
  if (dash < 0) return label;
  const head = label.slice(0, dash + 1);
  const tail = label.slice(dash + 1);
  const gap = tail.length - tail.trimStart().length;
  return (
    <>
      <span className="inline-block">{head}</span>
      {tail.slice(0, gap)}
      <span className="inline-block">{tail.slice(gap)}</span>
    </>
  );
}

function ReadoutList({ readout }: { readout: ChartReadout }) {
  return (
    <ul className="todou-chart-tooltip-list mt-1 grid">
      {readout.entries.map((entry) => (
        <li
          key={entry.label}
          className="todou-chart-tooltip-item flex items-center"
        >
          <LegendSwatch entry={entry} />
          <span>{entry.label}</span>
          <span className="todou-chart-tooltip-value ml-auto">
            {entry.value}
          </span>
        </li>
      ))}
      {readout.total && (
        <li className="todou-chart-tooltip-total mt-0.5 flex items-center">
          <span>{readout.total.label}</span>
          <span className="todou-chart-tooltip-value ml-auto">
            {readout.total.value}
          </span>
        </li>
      )}
    </ul>
  );
}

const READOUT_GAP = 8;

/**
 * Where the readout goes, in pixels from the chart's top left: beside the
 * interval it reads, on whichever side has more room, and level with the
 * plot's top. `start` and `end` are the interval's edges in viewBox units.
 * Only a card too narrow for the box on either side lets it cover the
 * interval; a box taller than the plot rises over the legend instead of
 * hanging over the time axis.
 */
export function readoutPlacement({
  width,
  height,
  boxWidth,
  boxHeight,
  start,
  end,
}: {
  width: number;
  height: number;
  boxWidth: number;
  boxHeight: number;
  start: number;
  end: number;
}): { left: number; top: number } {
  const across = width / CHART_WIDTH;
  const down = height / CHART_HEIGHT;
  const from = start * across;
  const to = end * across;
  const beside =
    width - to >= from ? to + READOUT_GAP : from - READOUT_GAP - boxWidth;
  const plotTop = PLOT_TOP * down;
  const plotBottom = PLOT_BOTTOM * down;
  return {
    left: Math.max(0, Math.min(beside, width - boxWidth)),
    top: plotTop + boxHeight > plotBottom ? plotBottom - boxHeight : plotTop,
  };
}

/**
 * A font size in viewBox units that renders at `pixelSize` once the chart is
 * scaled to `svgWidth`. The svg scales its text with everything else, so a
 * size written in CSS pixels came out at 9px on a desktop and on a phone alike.
 * Before the width is known, and in happy-dom where it never is, 10 units.
 */
export function chartFontUnits(pixelSize: number, svgWidth: number): number {
  return svgWidth > 0 ? (pixelSize * CHART_WIDTH) / svgWidth : 10;
}

/**
 * How many of the time axis' five quarter points to label: all five, both
 * ends and the middle, or both ends alone. `labelWidths` holds the five
 * labels' widths and `gap` the room to keep between two, both in viewBox
 * units. The ends hang inwards from the plot's edges and the rest are centred
 * on their points, so that is where each one is measured from.
 */
export function timeTickCount(
  labelWidths: readonly number[],
  gap: number,
): 5 | 3 | 2 {
  const plot = PLOT_RIGHT - PLOT_LEFT;
  for (const count of [5, 3] as const) {
    const step = 4 / (count - 1);
    let fits = true;
    for (let tick = 0; tick < count - 1 && fits; tick++) {
      const left = labelWidths[tick * step] ?? 0;
      const right = labelWidths[(tick + 1) * step] ?? 0;
      const leftEnd = tick === 0 ? left : left / 2;
      const rightStart = tick + 1 === count - 1 ? right : right / 2;
      fits = leftEnd + gap + rightStart <= plot / (count - 1);
    }
    if (fits) return count;
  }
  return 2;
}

export function selectedBucketIndex(length: number, index: number): number {
  if (length === 0) return -1;
  return Number.isFinite(index)
    ? Math.max(0, Math.min(length - 1, Math.trunc(index)))
    : 0;
}

// Use elapsed time, including short intervals at the edges and across DST.
export function timeScale(buckets: readonly Bucket[]) {
  const start = Date.parse(buckets[0]?.start ?? "");
  const end = Date.parse(buckets.at(-1)?.end ?? "");
  return (time: number) =>
    end > start
      ? PLOT_LEFT + ((time - start) / (end - start)) * (PLOT_RIGHT - PLOT_LEFT)
      : (PLOT_LEFT + PLOT_RIGHT) / 2;
}

export function bucketX(bucket: Bucket, x: (time: number) => number): number {
  return x((Date.parse(bucket.start) + Date.parse(bucket.end)) / 2);
}

export function chartValue(measure: Measure | null | undefined): string {
  return measure?.value === null || measure === undefined || measure === null
    ? "—"
    : String(measure.value);
}

export interface CountScale {
  ticks: number[];
  y: (value: number) => number;
}

// How many whole steps lie under every value. The lowest value never rests on a
// bottom gridline above 0, so a line lying on the axis' floor always reads 0.
function stepsBelow(min: number, step: number): number {
  return min > 0 ? Math.ceil(min / step) - 1 : 0;
}

// Card and transition counts use whole-number ticks, even for small ranges.
// `intervals` is the preferred tick count, not a fixed one: the axis runs to the
// least wasteful nice multiples that still hold `min` and `max`, so it follows
// its data instead of rounding a maximum of 45 up to a fixed four steps of 20.
function niceStep(min: number, max: number, intervals: number): number {
  const span = Math.max(1, max - min);
  const exponent = Math.floor(Math.log10(span / intervals));
  const candidates = new Set<number>();
  for (let power = exponent - 1; power <= exponent + 2; power++) {
    for (const multiplier of [1, 2, 2.5, 5]) {
      const step = multiplier * 10 ** power;
      if (Number.isSafeInteger(step) && step > 0) candidates.add(step);
    }
  }
  let step = Math.ceil(span / intervals);
  let best: { waste: number; distance: number } | null = null;
  for (const candidate of candidates) {
    const count = Math.ceil(max / candidate) - stepsBelow(min, candidate);
    if (count > intervals + 1) continue;
    const waste = candidate * count - span;
    const distance = Math.abs(count - intervals);
    if (
      best &&
      (waste > best.waste ||
        (waste === best.waste && distance >= best.distance))
    )
      continue;
    best = { waste, distance };
    step = candidate;
  }
  return step;
}

/** An axis whose gridlines are the multiples of `step` from `first` to `last`. */
function scaleFrom(
  step: number,
  first: number,
  last: number,
  top: number,
  bottom: number,
): CountScale {
  const floor = step * first;
  const height = step * (last - first);
  return {
    ticks: Array.from(
      { length: last - first + 1 },
      (_, index) => (first + index) * step,
    ),
    y: (value: number) => bottom - ((value - floor) / height) * (bottom - top),
  };
}

export function countScale(
  max: number,
  top: number,
  bottom: number,
  intervals = 4,
): CountScale {
  const target = Math.max(1, Math.ceil(max));
  const step = niceStep(0, target, intervals);
  return scaleFrom(step, 0, Math.ceil(target / step), top, bottom);
}

/**
 * A count axis for lines, which are read for how they move: it starts just
 * under the lowest value, so a project's first thousand cards do not press this
 * month's into the top of the plot. A bar or a stacked area is read by its
 * height and needs `countScale`, which stands it on 0.
 */
export function lineCountScale(
  values: readonly number[],
  top: number,
  bottom: number,
  intervals = 4,
): CountScale {
  const max = Math.max(0, ...values);
  const min = Math.min(max, ...values);
  const fromZero = countScale(max, top, bottom, intervals);
  // A gridline a card already: there is nothing to bring closer.
  if (fromZero.ticks[1] === 1) return fromZero;
  const step = niceStep(min, max, intervals);
  const first = stepsBelow(min, step);
  // A floor one gridline up would save that one interval, and be taken for 0.
  if (first <= 1) return fromZero;
  const last = Math.ceil(max / step);
  // A step is at least one card, so a window where nearly nothing moved leaves
  // intervals over. They go round the lines, which stay clear of both edges
  // rather than stretch one card over the whole plot.
  const spare = Math.max(0, step === 1 ? intervals - (last - first) : 0);
  return scaleFrom(
    step,
    first - Math.floor(spare / 2),
    last + Math.ceil(spare / 2),
    top,
    bottom,
  );
}

export function ChartYAxis({
  scale,
  label,
  top,
}: {
  scale: CountScale;
  label?: string;
  top: number;
}) {
  return (
    <g data-axis={label ?? "count"} className="todou-chart-axis">
      {label !== undefined && (
        <text x={PLOT_LEFT} y={top - 14} fill="currentColor">
          {label}
        </text>
      )}
      {scale.ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={PLOT_LEFT}
            x2={PLOT_RIGHT}
            y1={scale.y(tick)}
            y2={scale.y(tick)}
            stroke="currentColor"
            opacity={0.13}
          />
          <text
            x={PLOT_LEFT - 10}
            y={scale.y(tick) + 3.5}
            textAnchor="end"
            fill="currentColor"
          >
            {tick}
          </text>
        </g>
      ))}
    </g>
  );
}

// Draw each observed value across its interval. Unknown values break the path.
export function stepPath(
  buckets: readonly Bucket[],
  values: readonly (number | null)[],
  x: (time: number) => number,
  y: (value: number) => number,
): string {
  let connected = false;
  return buckets
    .map((bucket, index) => {
      const value = values[index];
      if (value === null || value === undefined) {
        connected = false;
        return "";
      }
      const command = connected ? "L" : "M";
      connected = true;
      return `${command}${x(Date.parse(bucket.start))},${y(value)} L${x(Date.parse(bucket.end))},${y(value)}`;
    })
    .filter(Boolean)
    .join(" ");
}

// Fill between `[lower, upper]` across each interval, the area counterpart of
// `stepPath`: a null band ends the shape and the next known one starts afresh.
export function bandPath(
  buckets: readonly Bucket[],
  bands: readonly ([number, number] | null)[],
  x: (time: number) => number,
  y: (value: number) => number,
): string {
  const paths: string[] = [];
  let upper: string[] = [];
  let lower: string[] = [];
  function finish() {
    if (upper.length)
      paths.push(`${upper.join(" ")} ${lower.reverse().join(" ")} Z`);
    upper = [];
    lower = [];
  }
  buckets.forEach((bucket, index) => {
    const band = bands[index];
    if (!band) {
      finish();
      return;
    }
    const left = x(Date.parse(bucket.start));
    const right = x(Date.parse(bucket.end));
    upper.push(
      `${upper.length ? "L" : "M"}${left},${y(band[1])} L${right},${y(band[1])}`,
    );
    lower.push(`L${right},${y(band[0])} L${left},${y(band[0])}`);
  });
  finish();
  return paths.join(" ");
}

// A tap wobbles by a pixel or two between press and release; under this much
// travel the gesture is a click on one bucket, not a drag over a range.
const CLICK_SLOP = 3;

export function ChartFrame({
  data,
  range,
  selectedIndex,
  onSelect,
  peerInspecting,
  onInspectingChange,
  link,
  className,
  title,
  legend,
  readout,
  children,
}: ChartFrameProps) {
  const id = useId();
  const [inspecting, setInspecting] = useState(false);
  // A layout effect, so the chart beside this one draws its readout in the same
  // frame. Without the cleanup, a chart that goes away while being read would
  // leave the one beside it showing a readout nothing is reading.
  useLayoutEffect(() => {
    onInspectingChange?.(inspecting);
    return () => onInspectingChange?.(false);
  }, [inspecting, onInspectingChange]);
  const dragFrom = useRef<{ clientX: number; at: number } | null>(null);
  const index = selectedBucketIndex(data.buckets.length, selectedIndex);
  const selected = data.buckets[index];
  const reading = inspecting || peerInspecting === true;
  const x = timeScale(data.buckets);
  const start = Date.parse(data.buckets[0]?.start ?? "");
  const end = Date.parse(data.buckets.at(-1)?.end ?? "");
  const windowSpan: TimeSpan | null =
    data.buckets.length && end > start ? { start, end } : null;
  const timeContext: InsightsTimeContext = {
    range,
    grain: data.resolved_grain,
    timeZone: data.timezone,
    now: data.as_of,
  };
  const quarters = [0, 1, 2, 3, 4].map((tick) => {
    const time = start + ((end - start) * tick) / 4;
    return { tick, time, label: timeTickLabel(time, end - start, timeContext) };
  });

  const svgRef = useRef<SVGSVGElement>(null);
  const legendRef = useRef<HTMLUListElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);
  // Every render: the box's size follows its text and the chart's follows the
  // card, so any render can move it. Set on the element before paint, so the
  // box never shows where it last was; the markup's `style` leaves both alone.
  useLayoutEffect(() => {
    const box = readoutRef.current;
    const svg = svgRef.current;
    if (!box || !svg || !selected) return;
    const bounds = svg.getBoundingClientRect();
    const { left, top } = readoutPlacement({
      width: bounds.width,
      height: bounds.height,
      boxWidth: box.offsetWidth,
      boxHeight: box.offsetHeight,
      start: x(Date.parse(selected.start)),
      end: x(Date.parse(selected.end)),
    });
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });
  const [type, setType] = useState({ svgWidth: 0, pixelSize: 12 });
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const svgWidth = svg.getBoundingClientRect().width;
      // The legend wears the size the chart's text should come out at, in
      // whichever style the reader picked.
      const pixelSize =
        Number.parseFloat(
          legendRef.current ? getComputedStyle(legendRef.current).fontSize : "",
        ) || 12;
      setType((current) =>
        current.svgWidth === svgWidth && current.pixelSize === pixelSize
          ? current
          : { svgWidth, pixelSize },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const fontUnits = chartFontUnits(type.pixelSize, type.svgWidth);

  const [tickCount, setTickCount] = useState<5 | 3 | 2>(5);
  const tickKey = quarters.map((quarter) => quarter.label).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the labels are read through `tickKey`, and the svg's font through `fontUnits`.
  useLayoutEffect(() => {
    const svg = svgRef.current;
    const measure = svg ? canvasMeasurer(svg) : null;
    if (!measure) return;
    setTickCount(
      timeTickCount(
        quarters.map((quarter) => measure(quarter.label)),
        chartFontUnits(16, type.svgWidth),
      ),
    );
  }, [tickKey, fontUnits]);
  const ticks = quarters.filter(
    (quarter) => quarter.tick % (4 / (tickCount - 1)) === 0,
  );

  function timeAt(clientX: number, element: HTMLElement): number | null {
    const svg = element.querySelector("svg");
    if (!svg || !data.buckets.length || !Number.isFinite(clientX)) return null;
    const bounds = svg.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    const position = ((clientX - bounds.left) / bounds.width) * CHART_WIDTH;
    const ratio = Math.max(
      0,
      Math.min(1, (position - PLOT_LEFT) / (PLOT_RIGHT - PLOT_LEFT)),
    );
    const time = start + ratio * (end - start);
    // The window is half-open, so the margin past its right edge still points
    // at the last instant inside it -- `end` itself belongs to the next day.
    return end > start ? Math.min(time, end - 1) : time;
  }

  function bucketIndexAt(time: number): number {
    const next = data.buckets.findIndex(
      (bucket) => time < Date.parse(bucket.end),
    );
    return next < 0 ? data.buckets.length - 1 : next;
  }

  function selectAt(clientX: number, element: HTMLElement): number | null {
    const time = timeAt(clientX, element);
    if (time === null) return null;
    onSelect(bucketIndexAt(time));
    setInspecting(true);
    return time;
  }

  // A drag reads a range out of the chart; it never rescales it. The window
  // stays whatever the query asked for, so both charts keep a common x axis.
  function dragSpan(clientX: number, at: number): TimeSpan | null {
    const from = dragFrom.current;
    if (!from || Math.abs(clientX - from.clientX) <= CLICK_SLOP) return null;
    const span = { start: Math.min(from.at, at), end: Math.max(from.at, at) };
    return span.start < span.end ? span : null;
  }

  // Marks live entirely inside this chart's own window: a selection or a hover
  // that misses it draws nothing at all, rather than a hint at the edge.
  const selectionBand =
    windowSpan && link?.selection
      ? spanOverlap(windowSpan, link.selection)
      : null;
  const hoverBand =
    windowSpan && link?.hover?.span
      ? spanOverlap(windowSpan, link.hover.span)
      : null;
  const hoverAt =
    windowSpan &&
    link?.hover &&
    !link.hover.span &&
    spanContains(windowSpan, link.hover.at)
      ? link.hover.at
      : null;

  return (
    // orz's Card is a div with no `asChild`, so the role says what it is.
    <Card
      role="figure"
      aria-labelledby={`${id}-title`}
      className={clsx("min-w-0", className)}
    >
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-title`}>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul
          ref={legendRef}
          aria-label={`${title} legend`}
          className="todou-chart-legend mb-4 flex flex-wrap"
        >
          {legend.map((entry) => (
            <li
              key={entry.label}
              className="todou-chart-legend-item flex items-center"
            >
              <LegendSwatch entry={entry} />
              {entry.label}
            </li>
          ))}
        </ul>
        <fieldset
          aria-label={`${title} selection`}
          aria-describedby={`${id}-instructions ${id}-read`}
          tabIndex={data.buckets.length ? 0 : -1}
          className="todou-chart-frame relative min-w-0"
          style={{ touchAction: "pan-y" }}
          onFocus={() => setInspecting(true)}
          onBlur={() => setInspecting(false)}
          onPointerLeave={() => {
            setInspecting(false);
            link?.onHover(null);
          }}
          onKeyDown={(event) => {
            if (index < 0) return;
            let next: number;
            switch (event.key) {
              case "ArrowLeft":
              case "ArrowUp":
                next = Math.max(0, index - 1);
                break;
              case "ArrowRight":
              case "ArrowDown":
                next = Math.min(data.buckets.length - 1, index + 1);
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = data.buckets.length - 1;
                break;
              case "Escape":
                setInspecting(false);
                // The only way back to no selection: every other gesture sets one.
                link?.onHover(null);
                link?.onSelect(null);
                return;
              default:
                return;
            }
            event.preventDefault();
            setInspecting(true);
            onSelect(next);
            // The pointer's mark would otherwise stay pinned where it was left,
            // and the inspector's own line stays suppressed behind it.
            link?.onHover(null);
          }}
          onPointerDown={(event) => {
            const at = selectAt(event.clientX, event.currentTarget);
            if (at !== null) {
              // Only the primary button drags. A right-click opens a context menu
              // and its release may never reach us, which would leave an anchor
              // armed and turn plain mouse movement into a selection.
              if (event.button === 0)
                dragFrom.current = { clientX: event.clientX, at };
              link?.onHover({ at });
            }
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            // A release swallowed by a context menu or a native drag never clears
            // the anchor, so the held button is the authority, not our own record.
            if (dragFrom.current && (event.buttons & 1) === 0)
              dragFrom.current = null;
            const at = selectAt(event.clientX, event.currentTarget);
            if (at === null) return;
            link?.onHover({ at });
            const span = dragSpan(event.clientX, at);
            if (span) link?.onSelect(span);
          }}
          onPointerUp={(event) => {
            const dragging = dragFrom.current !== null;
            if (event.currentTarget.hasPointerCapture?.(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
            const at = dragging
              ? timeAt(event.clientX, event.currentTarget)
              : null;
            const span = at === null ? null : dragSpan(event.clientX, at);
            dragFrom.current = null;
            // Only a drag selects. A click keeps its existing meaning — inspect
            // this bucket — so the first click cannot strand the reader with a
            // band and no way back.
            if (span) link?.onSelect(span);
          }}
          onPointerCancel={() => {
            dragFrom.current = null;
          }}
          onClick={(event) => selectAt(event.clientX, event.currentTarget)}
          onTouchStart={(event) => {
            const touch = event.touches[0];
            if (touch) selectAt(touch.clientX, event.currentTarget);
          }}
          onTouchMove={(event) => {
            const touch = event.touches[0];
            if (touch) selectAt(touch.clientX, event.currentTarget);
          }}
        >
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            role="img"
            aria-label={title}
            // Visible overflow: a count axis' widest label hangs left of the
            // viewBox on a phone, where 12px is about 20 units, and the card's
            // padding has the room for it.
            className="block w-full overflow-visible"
            style={{ fontSize: `${fontUnits}px` }}
            data-selected-bucket={index >= 0 ? index : undefined}
          >
            <title>{title}</title>
            {selectionBand && (
              <rect
                data-mark="selection"
                x={x(selectionBand.start)}
                y={PLOT_TOP}
                width={Math.max(
                  0,
                  x(selectionBand.end) - x(selectionBand.start),
                )}
                height={PLOT_BOTTOM - PLOT_TOP}
                fill="currentColor"
                opacity={0.12}
                pointerEvents="none"
              />
            )}
            {hoverBand && (
              <rect
                data-mark="hover"
                data-hover="span"
                x={x(hoverBand.start)}
                y={PLOT_TOP}
                width={Math.max(0, x(hoverBand.end) - x(hoverBand.start))}
                height={PLOT_BOTTOM - PLOT_TOP}
                fill="currentColor"
                opacity={0.08}
                pointerEvents="none"
              />
            )}
            {hoverAt !== null && (
              <line
                data-mark="hover"
                data-hover="instant"
                x1={x(hoverAt)}
                x2={x(hoverAt)}
                y1={PLOT_TOP}
                y2={PLOT_BOTTOM}
                stroke="currentColor"
                opacity={0.45}
                pointerEvents="none"
              />
            )}
            {children}
            {/* The inspector reads the bucket's centre, the linked mark reads the
              pointer. Drawn together they are two full-height lines claiming
              two instants, so the shared one wins and the tooltip carries the
              inspected bucket on its own. Keyboard inspection raises no linked
              hover, and keeps this line. */}
            {selected && reading && hoverAt === null && (
              <line
                x1={bucketX(selected, x)}
                x2={bucketX(selected, x)}
                y1={PLOT_TOP}
                y2={PLOT_BOTTOM}
                stroke="currentColor"
                strokeDasharray="3 4"
                opacity={0.4}
                pointerEvents="none"
              />
            )}
            {data.buckets.length > 0 && (
              <g
                data-axis="time"
                fill="currentColor"
                className="todou-chart-axis todou-chart-axis--kind-time"
              >
                {ticks.map(({ tick, time, label }) => (
                  <text
                    key={tick}
                    x={x(time)}
                    y={322}
                    textAnchor={
                      tick === 0 ? "start" : tick === 4 ? "end" : "middle"
                    }
                  >
                    {label}
                  </text>
                ))}
              </g>
            )}
          </svg>
          {selected && reading && (
            <div
              ref={readoutRef}
              role="tooltip"
              className="todou-chart-tooltip pointer-events-none absolute z-10 w-max max-w-44"
            >
              <div className="todou-chart-tooltip-time">
                <SpanLine label={bucketSpanLabel(selected, timeContext)} />
              </div>
              <ReadoutList readout={readout(selected)} />
            </div>
          )}
        </fieldset>
        <p id={`${id}-instructions`} className="sr-only">
          Use arrow keys, Home or End to select a time interval. Inspect by
          pointer or touch.
        </p>
        <p
          id={`${id}-read`}
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {selected
            ? `${bucketSpanLabel(selected, timeContext)}; ${readoutText(readout(selected))}`
            : "No data"}
        </p>
      </CardContent>
    </Card>
  );
}
