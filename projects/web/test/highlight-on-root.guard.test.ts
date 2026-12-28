import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flatten, splitTop, stylesCompiler } from "./look-css.ts";

/**
 * In Chromium a root that has a highlight of its own restyles every element
 * of the page whenever it is restyled itself, which each view transition does
 * twice: closing a card held the old screen for 200ms. orz's `::selection`
 * did it (T-970), and then a bare `::highlight()` of ours (T-1197). The words
 * are never the root's, so a rule says where they are.
 *
 * This reads the whole stylesheet as Tailwind compiles it, orz's part too, and
 * `vitest related` never lists it: run it after touching a stylesheet.
 *
 * What it cannot see: a sheet that a script puts on the page.
 */
const HIGHLIGHT =
  /::(?:highlight\([^)]*\)|selection|target-text|search-text|spelling-error|grammar-error)/;

const SKINS = join(process.cwd(), "src/skins");
const skins = readdirSync(SKINS, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".css") && !file.endsWith("skin.css"))
  .map((file) => readFileSync(join(SKINS, file), "utf8"));

/** As the page has it while it shows, for a rule that asks for one of these. */
const html = document.implementation.createHTMLDocument().documentElement;
html.className = "dark";
html.dataset.orzThemeRoot = "";
html.dataset.theme = "any";
html.dataset.skin = "any";

/**
 * Whether the root can be what `selector` ends in. happy-dom is asked about
 * one compound at a time: of `:where(a b)` it reads the `a` alone.
 */
function reachesRoot(selector: string): boolean {
  const [compound, ...inside] = splitTop(selector, /[\s>+~]/);
  // Nothing is around the root, or beside it.
  if (inside.length > 0) return false;
  const [plain, ...pseudos] = splitTop(compound.replace(/^:/, "*:"), /:/);
  return (
    html.matches(plain) &&
    pseudos.every((pseudo) => {
      if (pseudo.startsWith("not(")) return html.matches(`:${pseudo}`);
      const [, list] = /^(?:is|where)\((.*)\)$/s.exec(pseudo) ?? [];
      // Any other is a state, which the root may be in.
      return list === undefined || splitTop(list).some(reachesRoot);
    })
  );
}

const highlights = (selectors: readonly string[]) =>
  selectors.flatMap((list) =>
    splitTop(list).filter((selector) => HIGHLIGHT.test(selector)),
  );

const onRoot = (selectors: readonly string[]) =>
  highlights(selectors).filter((selector) =>
    reachesRoot(selector.replace(HIGHLIGHT, ":highlit")),
  );

describe("no highlight is the root's (T-1197)", async () => {
  const compiler = await stylesCompiler(process.cwd(), skins.join("\n"));
  const selectors = flatten(compiler.build([])).rules.map(
    ({ selector }) => selector,
  );

  it("reads todou's rules and orz's", () => {
    const found = highlights(selectors);
    expect(found.some((s) => s.includes("::highlight("))).toBe(true);
    expect(found.some((s) => s.includes("::selection"))).toBe(true);
  });

  it("tells one that reaches the root", () => {
    const reaches = [
      "::highlight(a)",
      "*::selection",
      "html::selection",
      ":root.dark::target-text",
      "[data-theme]::selection",
      "html:active-view-transition::selection",
      ":where(html, body *)::highlight(a)",
    ];
    const misses = [
      "p ::highlight(a)",
      ":root ::selection",
      "html > *::selection",
      ":where([data-theme]:not(:root), [data-theme] *)::selection",
      ":where(:not(:root))::selection",
      ".any::selection",
    ];
    expect(onRoot([...reaches, ...misses])).toEqual(reaches);
  });

  it("leaves the root without one", () => {
    expect(onRoot(selectors)).toEqual([]);
  });
});
