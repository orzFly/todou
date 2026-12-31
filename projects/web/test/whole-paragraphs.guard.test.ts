import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Wherever markdown is drawn, three clicks take the whole paragraph (T-1313).
 * Chromium and WebKit end them at a file or a person in it, and orz sets that
 * right in the regions of a `SelectionAction` alone, so each file that draws a
 * `MarkdownView` puts it in one: Quote reply's, the spec page's, or that of
 * `WholeParagraphs`, over which nothing comes up.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/`.
 *
 * What it cannot see: a region on another element than the markdown's, a
 * second `MarkdownView` of a file whose first has one, and one with no
 * `SelectionAction` around it. scripts/quote-selection-smoke.mjs clicks.
 */
const SRC = resolve(process.cwd(), "src");
const REGION =
  /\b(?:WholeParagraphsBlock|useWholeParagraphs|useQuoteTarget|useQuoteRow|useSelectionRegion)\b/;

/** Samples that nobody can select in: they are inert. */
const INERT = ["components/appearance-previews.tsx"];

const lacksRegion = (source: string) =>
  /<MarkdownView\b/.test(source) &&
  !source.split("\n").some((line) => !/import/.test(line) && REGION.test(line));

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx"))
  .sort();
const read = (file: string) => readFileSync(join(SRC, file), "utf8");

describe("markdown is drawn where three clicks take a paragraph (T-1313)", () => {
  it("reads the source", () => {
    expect(
      files.filter((file) => read(file).includes("<MarkdownView")).length,
    ).toBeGreaterThan(8);
  });

  it("knows a file that forgot", () => {
    const file = "components/shared/comment-hover-card.tsx";
    const source = read(file);
    expect(lacksRegion(source)).toBe(false);
    expect(
      lacksRegion(source.replaceAll(/(<\/?)WholeParagraphsBlock/g, "$1div")),
    ).toBe(true);
  });

  it("finds none", () => {
    expect(files.filter((file) => lacksRegion(read(file)))).toEqual(INERT);
  });
});
