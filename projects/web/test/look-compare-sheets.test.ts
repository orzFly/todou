import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  inAnyState,
  probesOf,
  readSheets,
  statefulParts,
} from "../../../scripts/look-compare/lib/sheets.mjs";
import { parseSelector } from "./look-selector.ts";

/**
 * `scripts/look-compare` rewrites every selector of `src/css` and hands them
 * all to every page it opens. One that no browser reads stops the whole run at
 * its first page, and nobody finds out before the next upgrade of orz needs it
 * (T-1228).
 */
describe("the selectors look-compare asks a page for", () => {
  it.each([
    [".x:hover", ".x"],
    [".x > :hover", ".x > *"],
    // Two brackets on one element: what is left of the second is not a `*`.
    [".x:is(:hover, :active):not(:focus-visible)", ".x:is(*, *)"],
    [".x:not(:hover):not(:active)", ".x"],
    [".x > :not(:hover):not(:active)", ".x > *"],
    [".x:not(:hover) :not(:active)", ".x *"],
    [".x:not(:hover, [data-on]) i", ".x:not([data-on]) i"],
    // The second of a list stands by itself, as the first does.
    [":is(.x, :not(:hover)) i", ":is(.x, *) i"],
    [".x:has(> :hover, :not(:hover))", ".x:has(> *, *)"],
  ])("%s, in any state, is %s", (selector, bare) => {
    expect(inAnyState(selector)).toBe(bare);
  });

  it("are all ones that can be read", async () => {
    const { rules } = await readSheets(
      resolve(import.meta.dirname, "../../.."),
    );
    const asked = [
      ...probesOf(rules, {}).map(({ where }) => where),
      ...statefulParts(rules, {}),
    ];
    expect(asked.length).toBeGreaterThan(1000);
    const unread = [...new Set(asked)].filter((selector) => {
      try {
        parseSelector(selector);
        return false;
      } catch {
        return true;
      }
    });
    expect(unread).toEqual([]);
  });
});
