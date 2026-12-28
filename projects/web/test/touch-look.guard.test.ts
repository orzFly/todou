import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule, type Container, type Rule } from "postcss";
import { describe, expect, it } from "vitest";
import { sheetFiles, splitTop } from "./look-css.ts";

/**
 * What a stylesheet of ours does under a finger, which nobody sees on a desk.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/css` or `src/skins`.
 */
const SKINS = join(process.cwd(), "src/skins");
const skinSheets = readdirSync(SKINS, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".css"))
  .map((file): [string, string] => [
    `skins/${file}`,
    readFileSync(join(SKINS, file), "utf8"),
  ]);
const sheets = [...sheetFiles(process.cwd()), ...skinSheets];

/** The queries of every `@media` round a node, outermost last. */
function mediaOf(node: Rule): string[] {
  const out: string[] = [];
  let at: Container["parent"] = node.parent;
  while (at !== undefined && at.type !== "root") {
    if (at.type === "atrule" && (at as AtRule).name === "media") {
      out.push((at as AtRule).params.replace(/\s+/g, ""));
    }
    at = at.parent;
  }
  return out;
}

const flat = (selector: string) => selector.replace(/\s+/g, "");

/** `selector` without what has `:hover` in it, a list of several states whole. */
function atRest(selector: string): string {
  let out = "";
  for (let i = 0; i < selector.length; ) {
    const pseudo = /^:[\w-]+/.exec(selector.slice(i))?.[0];
    if (pseudo === undefined) {
      out += selector[i++];
      continue;
    }
    let end = i + pseudo.length;
    if (selector[end] === "(") {
      let depth = 0;
      do {
        if (selector[end] === "(") depth++;
        if (selector[end] === ")") depth--;
        end++;
      } while (depth > 0);
    }
    const whole = selector.slice(i, end);
    if (!/:hover\b/.test(whole)) out += whole;
    i = end;
  }
  return out;
}

/** The selectors of a sheet that a finger leaves behind it. */
function left(css: string): string[] {
  const out: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (mediaOf(rule).some((query) => /\(hover:hover\)/.test(query))) return;
    const all = splitTop(rule.selector).map(flat);
    for (const selector of all) {
      // The same rule may name the part without a pointer on it as well, to
      // weigh as much as another that has one: then nothing is left behind.
      if (/:hover\b/.test(selector) && !all.includes(atRest(selector))) {
        out.push(selector);
      }
    }
  });
  return out;
}

/**
 * A browser on a phone goes on matching `:hover` on what a finger last
 * touched, until it touches something else: scrolled by one of its rows, a
 * list kept that row lit (T-1241). `(hover: hover)` is what tells the two
 * apart, and Tailwind's `hover:` has it.
 *
 * What it cannot see: a sheet of orz's, or a style that a script writes.
 */
describe("a finger leaves nothing lit behind it (T-1241)", () => {
  it("knows a rule that would from one that would not", () => {
    expect(left(".a:hover { color: red }")).toEqual([".a:hover"]);
    expect(left(".a:is(:hover, :active) b { color: red }")).toEqual([
      ".a:is(:hover,:active)b",
    ]);
    expect(left(".a:not(:hover) { color: red }")).toEqual([".a:not(:hover)"]);
    expect(left("@media (hover: none) { .a:hover { top: 0 } }")).toEqual([
      ".a:hover",
    ]);
    expect(left("@media (hover: hover) { .a:hover { top: 0 } }")).toEqual([]);
    expect(left(".a, .a:is(:hover, :active) { color: red }")).toEqual([]);
    expect(left("&:hover, .b { color: red }")).toEqual(["&:hover"]);
  });

  it("reads the sheets", () => {
    expect(skinSheets.length).toBeGreaterThan(10);
    expect(
      sheets.filter(([, css]) => /:hover\b/.test(css)).length,
    ).toBeGreaterThan(15);
  });

  it("asks for a pointer that can be on something, wherever it asks for one", () => {
    expect(
      sheets.flatMap(([file, css]) =>
        left(css).map((selector) => `${file} ${selector}`),
      ),
    ).toEqual([]);
  });
});
