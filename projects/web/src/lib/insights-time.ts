import {
  formatTimestamp,
  formatTimestampRange,
  type TimestampOptions,
} from "@orz/ui/components/timestamp";
import type { Bucket, BurnResponse } from "@todou/shared";
import type { InsightsRange } from "@/lib/insights-search.ts";

/** What decides how the charts write a time, all of it from one response. */
export interface InsightsTimeContext {
  /** The page's range: a 24h window is read by the hour whatever its grain. */
  range: InsightsRange;
  /** The response's `resolved_grain`, which is what Auto turned into. */
  grain: BurnResponse["resolved_grain"];
  /** The response's `timezone`: its buckets are cut on that zone's clock. */
  timeZone: string;
  /** The response's `as_of`, so the year is left out against the data's year, not the wall clock's. */
  now: string;
  /** Tests only; the reader's own otherwise. */
  locale?: string;
}

const DAY_MS = 86_400_000;

function options(context: InsightsTimeContext): TimestampOptions {
  return {
    timeZone: context.timeZone,
    now: context.now,
    ...(context.locale === undefined ? {} : { locale: context.locale }),
  };
}

// Every other range is cut on whole days, so only these buckets can start or
// end inside a day.
function byTheHour(context: InsightsTimeContext): boolean {
  return (
    context.range === "24h" ||
    context.grain === "1h" ||
    context.grain === "6h" ||
    context.grain === "12h"
  );
}

/** The span a bucket covers, as the readout and the screen reader say it. */
export function bucketSpanLabel(
  bucket: Pick<Bucket, "start" | "end">,
  context: InsightsTimeContext,
): string {
  if (byTheHour(context))
    return formatTimestampRange(
      bucket.start,
      bucket.end,
      "datetime",
      options(context),
    );
  if (context.grain === "1d")
    return formatTimestamp(bucket.start, "date", options(context));
  // orz takes the end as outside the span, as a bucket's end is, and writes
  // the day before it.
  return formatTimestampRange(
    bucket.start,
    bucket.end,
    "date",
    options(context),
  );
}

/** A tick on the time axis; `windowMs` is how long the whole axis runs. */
export function timeTickLabel(
  time: number,
  windowMs: number,
  context: InsightsTimeContext,
): string {
  return formatTimestamp(
    time,
    windowMs <= DAY_MS ? "time" : windowMs <= 2 * DAY_MS ? "datetime" : "date",
    options(context),
  );
}
