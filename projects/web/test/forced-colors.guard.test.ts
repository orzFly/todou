import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { sheetFiles } from "./look-css.ts";

/**
 * In Windows' high contrast mode a page has neither grounds nor shadows, and
 * they are all that a groove and a block of ours are drawn with: the options
 * of a question were words in a row (T-1085). orz gives its own parts a border
 * there. Ours take an outline, which moves nothing.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/css`.
 *
 * What it cannot see: a part drawn with neither of the two shadows, and
 * whether the outline is the one that is drawn.
 */
const DRAWN = /(?:^|\s)shadow-(?:groove|raised)(?=\s|$)/;
const EDGED = /(?:^|\s)forced-colors:(?:not-focus-visible:)?outline(?=\s|$)/;

/** Each has to match something: a cleared one is deleted from here. */
const EXEMPT: Record<string, string> = {
  ".todou-search-results": "each card in it is orz's, with a border of its own",
  ".todou-page-skeleton-column": "orz's placeholders in it have borders",
  ".todou-page-skeleton-section": "orz's placeholders in it have borders",
  ".todou-board-loading .orz-skeleton": "orz's placeholder, with a border",
  ".todou-block-comment-trigger": "orz's badge, with a border",
  ".todou-staged-file-remove": "a cross that is seen without its ground",
  ".todou-field-value--kind-status":
    "a button's border, where it can be pressed",
};

const drawn = [...sheetFiles(process.cwd())].flatMap(([sheet, css]) => {
  const found: { sheet: string; selector: string; edged: boolean }[] = [];
  postcss.parse(css).walkAtRules("apply", (node) => {
    if (!DRAWN.test(node.params) || node.parent?.type !== "rule") return;
    const { selector } = node.parent as postcss.Rule;
    found.push({
      sheet,
      selector: selector.replace(/\s+/g, " "),
      edged: EDGED.test(node.params),
    });
  });
  return found;
});

describe("what todou draws keeps its edges without colours (T-1085)", () => {
  it("reads the sheets", () => {
    expect(drawn.length).toBeGreaterThan(10);
  });

  it("outlines every groove and block", () => {
    expect(
      drawn
        .filter(({ selector, edged }) => !edged && !(selector in EXEMPT))
        .map(({ sheet, selector }) => `${sheet} ${selector}`),
    ).toEqual([]);
  });

  it("has no exemption left that is none", () => {
    const bare = new Set(
      drawn.filter(({ edged }) => !edged).map(({ selector }) => selector),
    );
    expect(Object.keys(EXEMPT).filter((s) => !bare.has(s))).toEqual([]);
  });
});
