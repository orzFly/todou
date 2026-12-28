import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule, type Container, type Rule } from "postcss";
import { beforeAll, describe, expect, it } from "vitest";
import { sheetFiles, splitTop } from "./look-css.ts";
import { type TodouLook, todouLook } from "./todou-look.ts";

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

const looks = new Map<string, TodouLook>();
beforeAll(async () => {
  looks.set("the default look", await todouLook());
  for (const skin of readdirSync(SKINS)) {
    const extra = skinSheets
      .filter(([file]) => file.startsWith(`skins/${skin}/`))
      .map(([, css]) => css.replace(/^@import .*$/gm, ""))
      .join("\n");
    looks.set(skin, await todouLook({ extra }));
  }
});

/** What a skin lifts or places for a finger alone, and why nothing is under it. */
const LIFTED: Record<string, string> = {
  ".todou-issue-row-title": "its marks are lifted higher, as below",
  ".todou-issue-row-cluster": "over the title it floats in",
};

/**
 * What a skin puts on a layer of its own under a finger alone is over whatever
 * else is there, and nobody at a desk presses it: a row's title was over the
 * row's marks, and each of them opened the card (T-1242).
 *
 * What it cannot see: a layer that a skin has under a mouse as well.
 */
describe("a finger reaches what it is put on (T-1242)", () => {
  it("in a row, whose marks float in its title's box", () => {
    const page = document.createElement("div");
    page.innerHTML = `<ul class="todou-issue-rows"><li class="orz-list-item orz-list-item--variant-listbox todou-issue-row"><div class="todou-issue-row-band"><div class="todou-issue-row-line"><span class="todou-issue-row-cluster"></span><a class="todou-issue-row-title"></a></div></div></li></ul>`;
    const [marks, title] = [".todou-issue-row-cluster", "a"].map(
      (part) => page.querySelector(part) as Element,
    );
    for (const [name, look] of looks) {
      const layer = (part: Element) => {
        const said = look.on(part, { touch: true, container: 390 });
        return (said.position ?? "static") === "static"
          ? 0
          : Number(said["z-index"] ?? 0);
      };
      // The marks come first in the document: level with it, they are under it.
      expect(
        layer(title) === 0 || layer(marks) > layer(title),
        `${name}: marks at ${layer(marks)}, title at ${layer(title)}`,
      ).toBe(true);
    }
  });

  it("asks about everything a skin lifts for a finger", () => {
    const lifted = new Set<string>();
    for (const [, css] of skinSheets) {
      postcss.parse(css).walkDecls(/^(?:z-index|position)$/, (node) => {
        const rule = node.parent as Rule;
        if (
          mediaOf(rule).some((query) =>
            /(?<!not)\((?:pointer:coarse|hover:none)\)/.test(query),
          )
        ) {
          lifted.add(flat(rule.selector));
        }
      });
    }
    expect([...lifted].sort()).toEqual(Object.keys(LIFTED).sort());
  });
});

/** Further out than a page's side, and not past the page's own edge. */
const FURTHER: Record<string, string> = {
  "components/shared/return-link.tsx":
    "beside a title where the page has the room, and nowhere else",
};

/**
 * What reaches out over the page's side padding reaches past the page where
 * the padding is less, and then the whole page slides under a finger: 16px of
 * it on Luna Desk's 12px (T-1259). `--todou-page-side` is what there is.
 *
 * What it cannot see: a margin in a skin's sheet, or one of a part inside
 * another that has no padding.
 */
describe("nothing reaches past the page's side (T-1259)", () => {
  const src = join(process.cwd(), "src");
  /** The least that a look keeps at the side of a page, in pixels. */
  const least = Math.min(
    ...sheets.flatMap(([, css]) =>
      [...css.matchAll(/--todou-page-side:\s*([\d.]+)(px|rem);/g)].map(
        ([, size, unit]) => Number(size) * (unit === "rem" ? 16 : 1),
      ),
    ),
  );

  it("knows how much there is", () => {
    expect(least).toBe(12);
  });

  it("asks for no more, or for it by name", () => {
    const found = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx$|^css\//.test(file))
      .filter((file) =>
        [
          ...readFileSync(join(src, file), "utf8").matchAll(
            /(?<=[\s"`:])-m[xlrse]-([\d.]+)(?=[\s"`;])/g,
          ),
        ].some(([, steps]) => Number(steps) * 4 > least),
      );
    expect(found.sort()).toEqual(Object.keys(FURTHER).sort());
  });
});
