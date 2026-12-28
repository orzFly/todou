import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { splitTop } from "./look-css.ts";

/**
 * No way back to the flat look with its lines and square corners (T-1085):
 * things stand in grooves and are blocks, and what parts them is the groove
 * and room, not a line.
 *
 * 1. Nowhere in `src`: a name orz took away with the old look, and a status
 *    colour or the primary to write in. Those are for fills and edges; words
 *    take the `-ink` ones, which keep 4.5:1 in every theme. Most of these
 *    fail nothing by themselves: the class draws nothing, or too faintly.
 * 2. In no sheet: Tailwind's own type sizes and corners, where orz has a
 *    scale of its own, and the grounds of the old look.
 * 3. In no sheet: a line that is not a hairline. A block is parted from
 *    another by the groove, and only within a block may a hairline part two
 *    groups.
 * 4. Every exemption is still one.
 *
 * Rules 2 and 3 are the default look's. A skin (`src/skins`) draws a look of
 * its own, whose lines and corners are not the old one's, and only rule 1 holds
 * there.
 *
 * This reads the source as text, so no module graph reaches it and `vitest
 * related` never lists this file: run it after touching `src/`.
 *
 * What it cannot see: a class put together at run time; the same said in plain
 * CSS, such as `border-radius: 6px` or `var(--radius-sm)`; a bar at the side,
 * `border-l`, which marks a quote or a change and so is no fault by itself;
 * and look on a tag, which `look-on-tags.guard.test.ts` keeps out altogether.
 */
const SRC = resolve(process.cwd(), "src");

/** As a whole word, behind any variant and ahead of any `/50`. */
const word = (names: string) =>
  new RegExp(`(?<![\\w-])(?:${names})(?![\\w-])`, "g");

const GONE = [
  word("text-(?:destructive|success|warning|primary)"),
  word(
    "(?:bg-masthead|text-masthead-foreground|masthead-band|(?:on|off)-masthead)",
  ),
  word("shadow-(?:menu|lid)"),
  word("(?:state|pick|pressed|tab|tab-line|tab-word)-cue"),
  word("bg-(?:key(?:-hover|-held)?|well|tint(?:-hover|-held|-chosen)?)"),
  word("bg-(?:primary-(?:hover|held)|intent-(?:tint|wash))"),
  word("border-(?:key(?:-held)?-edge|tint(?:-held)?-edge|intent-edge)"),
  word("text-tint-ink"),
  // The variables behind them, set or read.
  /--orz-(?:masthead(?:-foreground|-l)?|shadow-(?:menu|lid)|(?:state|pick|pressed|tab|tab-line|tab-word)-cue|step-(?:key|well|primary)[\w-]*|share-(?:tint|wash)[\w-]*|ground-[ch]|media-band)(?![\w-])/g,
  // What `@orz/themes` no longer exports.
  word("groundOf|GROUND_NAMES|GroundName|contrastRows|CONTRAST_CHECKS"),
  /@orz\/themes\/contrast/g,
];

/** Class names of the old look, each without its variants. */
const OLD_UTILITY =
  /^(?:text-(?:xs|sm|base)|rounded(?:-(?:[trblse]|[trbl][lr]|[se][se]))?-(?:sm|md|lg)|bg-(?:muted|accent|ground))(?:\/.+)?$/;
const LINE = /^(?:border(?:-[tby])?|divide-y)(?:-(?:\d|\[).*)?$/;
const NO_LINE = /-0$/;
const HAIRLINE = /^(?:border(?:-[tby])?|divide)-hairline$/;
const LINE_PROPERTY =
  /^border(?:-(?:top|bottom|block|block-start|block-end))?$/;

type Hit = { file: string; line: number; match: string };

const lineAt = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;

/** Rule 1, in any file. */
const goneNames = (file: string, text: string): Hit[] =>
  GONE.flatMap((shape) =>
    [...text.matchAll(shape)].map((m) => ({
      file,
      line: lineAt(text, m.index),
      match: m[0],
    })),
  );

/** `hover:data-[a:b]:bg-muted` is `bg-muted`. */
const bare = (utility: string) =>
  splitTop(utility.replace(/^!|!$/g, ""), /:/).at(-1) ?? "";

/** A sheet of the default look, and not of a skin that takes its place. */
const isDefaultLook = (file: string) =>
  file.endsWith(".css") && !file.startsWith("skins/");

/** Rules 2 and 3, in a sheet. */
function oldLook(file: string, css: string): Hit[] {
  const found: Hit[] = [];
  const root = postcss.parse(css);
  root.walkAtRules("apply", (node) => {
    const words = node.params.split(/\s+/);
    const hairline = words.some((w) => HAIRLINE.test(bare(w)));
    for (const w of words) {
      const name = bare(w);
      const line = LINE.test(name) && !NO_LINE.test(name) && !hairline;
      if (line || OLD_UTILITY.test(name)) {
        found.push({ file, line: node.source?.start?.line ?? 0, match: w });
      }
    }
  });
  root.walkDecls(LINE_PROPERTY, (node) => {
    if (/^(?:0|0px|none)$/.test(node.value) || /hairline/.test(node.value)) {
      return;
    }
    found.push({ file, line: node.source?.start?.line ?? 0, match: node.prop });
  });
  return found;
}

/** Each has to match something: a cleared one is deleted from here. */
const EXEMPT: Array<{ file: string; match: string; why: string }> = [
  {
    file: "css/indent-elbow.css",
    match: "border-b",
    why: "the elbow is a drawing of a branch, not a line between two things",
  },
  {
    file: "css/grant-access.css",
    match: "border-2",
    why: "the dashes are a drawing of a face that is missing, not a line between two things",
  },
];

const exempts = (hit: Hit) =>
  EXEMPT.some((e) => e.file === hit.file && e.match === hit.match);

const format = (h: Hit) => `${h.file}:${h.line} ${h.match}`;

describe("the old look does not come back (T-1085)", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(?:tsx?|css)$/.test(path))
    .map((path) => ({
      file: path.split(sep).join("/"),
      text: readFileSync(join(SRC, path), "utf8"),
    }));
  const hits = files.flatMap(({ file, text }) => [
    ...goneNames(file, text),
    ...(isDefaultLook(file) ? oldLook(file, text) : []),
  ]);

  it("finds a name that is gone, and a status colour to write in", () => {
    const sample = [
      '"text-destructive hover:text-primary/80 text-success-ink"',
      '"bg-masthead masthead-band todou-masthead-band text-primary-foreground"',
      "@apply bg-tint border-tint-edge text-tint-ink state-cue shadow-menu;",
      "background: var(--orz-step-key-hover); --orz-masthead: red;",
      'import { groundOf } from "@orz/themes/contrast";',
      "@apply bg-primary border-warning bg-key-held bg-intent-wash;",
    ].join("\n");
    expect(
      goneNames("a.css", sample)
        .map(format)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      "a.css:1 text-destructive",
      "a.css:1 text-primary",
      "a.css:2 bg-masthead",
      "a.css:2 masthead-band",
      "a.css:3 bg-tint",
      "a.css:3 border-tint-edge",
      "a.css:3 shadow-menu",
      "a.css:3 state-cue",
      "a.css:3 text-tint-ink",
      "a.css:4 --orz-masthead",
      "a.css:4 --orz-step-key-hover",
      "a.css:5 @orz/themes/contrast",
      "a.css:5 groundOf",
      "a.css:6 bg-intent-wash",
      "a.css:6 bg-key-held",
    ]);
  });

  it("finds the old sizes, corners and grounds, and a line in full colour", () => {
    const css = `.a { @apply text-sm hover:bg-accent dark:bg-muted/50 rounded-md; }
      .b { @apply rounded-t-lg data-[state=on]:text-xs/4 bg-ground!; }
      .c { @apply border border-border; }
      .d { @apply flex border-t pt-1; }
      .e { @apply divide-y divide-border last:border-b-2; }
      @media (width < 40rem) { .f { border-top: 1px solid red; } }`;
    expect(oldLook("b.css", css).map(format)).toEqual([
      "b.css:1 text-sm",
      "b.css:1 hover:bg-accent",
      "b.css:1 dark:bg-muted/50",
      "b.css:1 rounded-md",
      "b.css:2 rounded-t-lg",
      "b.css:2 data-[state=on]:text-xs/4",
      "b.css:2 bg-ground!",
      "b.css:3 border",
      "b.css:4 border-t",
      "b.css:5 divide-y",
      "b.css:5 last:border-b-2",
      "b.css:6 border-top",
    ]);
  });

  it("leaves alone what the new look is made of", () => {
    const css = `.a { @apply text-ui text-ui-sm text-title bg-card bg-groove shadow-groove rounded-control rounded-surface; }
      .b { @apply border-t border-hairline divide-y-0 last:border-0; }
      .c { @apply divide-y divide-hairline text-muted-foreground border-dashed; }
      .d { border-left: 3px solid red; border-radius: 0; border: 0; @apply border-l-2; }
      .e { @apply bg-destructive/10 border-warning text-destructive-ink bg-raised-held; }
      /* The old one had text-sm and a border-b. */`;
    expect([...goneNames("c.css", css), ...oldLook("c.css", css)]).toEqual([]);
    expect(
      goneNames(
        "shell.tsx",
        'import { Masthead } from "@orz/ui/components/masthead"; "todou-masthead-brand"',
      ),
    ).toEqual([]);
  });

  it("reads the source tree", () => {
    // A wrong root would read nothing and pass everything below.
    expect(files.length).toBeGreaterThan(300);
    expect(
      files.filter(({ file }) => /^css\//.test(file)).length,
    ).toBeGreaterThan(90);
    expect(files.map(({ file }) => file)).toContain("styles.css");
  });

  it("leaves a skin its own lines, and not the names that are gone", () => {
    expect(isDefaultLook("skins/luna-desk/lists.css")).toBe(false);
    expect(isDefaultLook("css/issue-row.css")).toBe(true);
    expect(isDefaultLook("styles.css")).toBe(true);
    const skins = files.filter(({ file }) => /^skins\/.+\.css$/.test(file));
    expect(skins.length).toBeGreaterThan(0);
    expect(skins.flatMap(({ file, text }) => goneNames(file, text))).toEqual(
      [],
    );
  });

  it("finds none in it", () => {
    expect(hits.filter((hit) => !exempts(hit)).map(format)).toEqual([]);
  });

  it("has no exemption left that is none", () => {
    expect(
      EXEMPT.filter(
        (e) => !hits.some((h) => h.file === e.file && h.match === e.match),
      ).map((e) => `${e.file} ${e.match}`),
    ).toEqual([]);
  });
});
