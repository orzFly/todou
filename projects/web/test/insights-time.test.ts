import { describe, expect, it } from "vitest";
import {
  bucketSpanLabel,
  type InsightsTimeContext,
  timeTickLabel,
} from "@/lib/insights-time.ts";

// orz spaces the dash between two ends with plain spaces, as every browser
// does, so the server writes a range as the browser does (orzui UI-513).
const TO = " – ";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function context(
  overrides: Partial<InsightsTimeContext> = {},
): InsightsTimeContext {
  return {
    range: "30d",
    grain: "1d",
    timeZone: "UTC",
    now: "2026-11-30T12:00:00Z",
    locale: "en-US",
    ...overrides,
  };
}

function span(start: string, end: string) {
  return { start, end };
}

describe("bucketSpanLabel", () => {
  it("writes an hour within one day once, both ends with their time", () => {
    expect(
      bucketSpanLabel(
        span("2026-11-27T18:00:00Z", "2026-11-27T19:00:00Z"),
        context({ range: "7d", grain: "1h" }),
      ),
    ).toBe(`Nov 27, 6:00${TO}7:00 PM`);
  });

  it("writes both dates for a bucket that ends at midnight", () => {
    expect(
      bucketSpanLabel(
        span("2026-11-14T18:00:00Z", "2026-11-15T00:00:00Z"),
        context({ range: "7d", grain: "6h" }),
      ),
    ).toBe(`Nov 14, 6:00 PM${TO}Nov 15, 12:00 AM`);
  });

  it("writes a 1d bucket's times when the range is 24 hours", () => {
    expect(
      bucketSpanLabel(
        span("2026-11-29T18:42:00Z", "2026-11-30T00:00:00Z"),
        context({ range: "24h", grain: "1d" }),
      ),
    ).toBe(`Nov 29, 6:42 PM${TO}Nov 30, 12:00 AM`);
  });

  it("writes a 1d bucket of a whole-day range as its day alone", () => {
    expect(
      bucketSpanLabel(
        span("2026-11-27T00:00:00Z", "2026-11-28T00:00:00Z"),
        context(),
      ),
    ).toBe("Nov 27");
  });

  it("writes a week as the days it covers, its end the day before the next week", () => {
    const week = context({ range: "90d", grain: "1w" });
    expect(
      bucketSpanLabel(
        span("2026-11-24T00:00:00Z", "2026-12-01T00:00:00Z"),
        week,
      ),
    ).toBe(`Nov 24${TO}30`);
    expect(
      bucketSpanLabel(
        span("2026-11-29T00:00:00Z", "2026-12-06T00:00:00Z"),
        week,
      ),
    ).toBe(`Nov 29${TO}Dec 5`);
    // A week the window cuts short reads as the days it really holds.
    expect(
      bucketSpanLabel(
        span("2026-11-26T00:00:00Z", "2026-12-01T00:00:00Z"),
        week,
      ),
    ).toBe(`Nov 26${TO}30`);
  });

  it("writes the hours on the response's clock, not the reader's", () => {
    const bucket = span("2026-11-27T18:00:00Z", "2026-11-27T19:00:00Z");
    const hourly = { range: "7d" as const, grain: "1h" as const };
    expect(bucketSpanLabel(bucket, context(hourly))).toBe(
      `Nov 27, 6:00${TO}7:00 PM`,
    );
    expect(
      bucketSpanLabel(
        bucket,
        context({ ...hourly, timeZone: "America/New_York" }),
      ),
    ).toBe(`Nov 27, 1:00${TO}2:00 PM`);
  });

  it("leaves the year out against the response's as_of, not the wall clock", () => {
    const bucket = span("2026-11-27T00:00:00Z", "2026-11-28T00:00:00Z");
    expect(bucketSpanLabel(bucket, context())).toBe("Nov 27");
    expect(
      bucketSpanLabel(bucket, context({ now: "2027-01-02T12:00:00Z" })),
    ).toBe("Nov 27, 2026");
  });
});

describe("timeTickLabel", () => {
  it("writes the time alone across a day or less", () => {
    expect(
      timeTickLabel(Date.parse("2026-11-27T18:42:00Z"), DAY, context()),
    ).toBe("6:42 PM");
  });

  it("writes the date with the time across two days, where an hour comes round twice", () => {
    expect(
      timeTickLabel(Date.parse("2026-11-28T12:00:00Z"), 2 * DAY, context()),
    ).toBe("Nov 28, 12:00 PM");
  });

  it("writes the date alone across more than two days", () => {
    expect(
      timeTickLabel(Date.parse("2026-11-07T00:00:00Z"), 30 * DAY, context()),
    ).toBe("Nov 7");
  });

  it("reads the tick on the response's clock", () => {
    const time = Date.parse("2026-11-27T18:42:00Z");
    expect(
      timeTickLabel(time, DAY, context({ timeZone: "America/New_York" })),
    ).toBe("1:42 PM");
  });
});
