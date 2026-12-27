import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Nothing in `src` turns the pointer back on for itself (T-1128). An open menu
 * takes the page off the pointer by what `<body>` hands down, and a part that
 * sets `pointer-events: auto` of its own does not inherit that: a tap that was
 * only to close the menu also did what the part does. The floating title bar
 * scrolled the page to its top that way.
 *
 * What wants to let presses through round a control is to be no larger than
 * the control, or to let them through only while it has nothing to show.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/`.
 *
 * What it cannot see: a value put together at run time, one set through
 * `element.style`, and what a package's own stylesheet says.
 */
const SRC = resolve(process.cwd(), "src");

const LIVE = [
  /(?<![\w-])pointer-events-auto(?![\w-])/,
  /pointerEvents:\s*["'`]auto/,
];
/** In a stylesheet the property too; in a component that is a comment. */
const LIVE_IN_CSS = [...LIVE, /pointer-events:\s*auto/];

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.(?:tsx?|css)$/.test(file))
  .sort();

const linesIn = (file: string) => {
  const patterns = file.endsWith(".css") ? LIVE_IN_CSS : LIVE;
  return readFileSync(join(SRC, file), "utf8")
    .split("\n")
    .flatMap((line, i) =>
      patterns.some((pattern) => pattern.test(line))
        ? [`${file}:${i + 1} ${line.trim()}`]
        : [],
    );
};

describe("no part of the page stays live under an open menu (T-1128)", () => {
  it("reads the source", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("knows a part that would", () => {
    expect(LIVE.some((p) => p.test('"flex pointer-events-auto"'))).toBe(true);
    expect(LIVE.some((p) => p.test('{ pointerEvents: "auto" }'))).toBe(true);
    expect(LIVE_IN_CSS.some((p) => p.test("pointer-events: auto;"))).toBe(true);
  });

  it("finds none", () => {
    expect(files.flatMap(linesIn)).toEqual([]);
  });
});
