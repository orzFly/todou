import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A time on screen is an orz `Timestamp`, never `toLocaleString()` (T-756).
 *
 * Each call site that formatted its own date wrote a different shape: with
 * seconds, without, the date alone, and the card that collected them found
 * one spec version's time written two ways on two screens. `Timestamp` writes
 * one shape per format and puts the full instant in its `title`; a place that
 * needs a string takes `formatTimestamp` from the same module.
 *
 * This reads the source as text, so no module graph reaches it and
 * `vitest related` never lists it: run it on purpose after touching `src/`.
 *
 * What it cannot see: a date formatted with an `Intl.DateTimeFormat` built by
 * hand (the insights and activity-calendar code builds them for zone
 * arithmetic and chart axes, which are not instants on screen), and a date
 * formatted inside a dependency. A number's `toLocaleString()` is caught too;
 * write that one with `Intl.NumberFormat`.
 */
const SRC = resolve(process.cwd(), "src");
const CALL = /\.toLocale(?:Date|Time)?String\(/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("hand-formatted dates", () => {
  const files = sources(SRC);

  it("reads the source tree", () => {
    // An empty walk would pass the check below without reading anything.
    expect(files.length).toBeGreaterThan(100);
  });

  it("finds no toLocaleString, toLocaleDateString or toLocaleTimeString", () => {
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          CALL.test(line)
            ? [`${relative(SRC, file)}:${index + 1}: ${line.trim()}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
