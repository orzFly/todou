import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No status colour painted on a box by hand (T-910). orz draws a frame or a
 * card that waits on the reader, failed or finished with `intent`, a status
 * label with `Badge intent`, a form's error with `FieldError`; a box that
 * mixes its own edge, fill or ink from `--orz-warning`, `--orz-destructive` or
 * `--orz-success` is one of those drawn locally, and it drifts from the theme the
 * moment orz redraws its own.
 *
 * What this reads: the source text of every `.ts` and `.tsx` under `src`, and
 * of every sheet in `src/css`, where a tint stands in an `@apply` or a rule.
 * What it cannot see: a class assembled at run time, one passed in from
 * another package, and rules in `styles.css`. Status colour on text alone
 * (`text-warning`) and a solid dot (`bg-success`) are allowed by orz and not
 * matched.
 */
const SRC = resolve(process.cwd(), "src");

const SHAPES = [
  // A translucent status tint on an edge, a fill, a ring or a gradient stop.
  /\b(?:bg|border(?:-[trblxy])?|ring|outline|from|via|to|shadow|fill|stroke|decoration|divide)-(?:warning|destructive|success)\/\d+/g,
  // A colour mixed by hand from a status token.
  /var\(--orz-(?:warning|destructive|success)\)/g,
];

type Hit = { file: string; line: number; match: string };

/** Each place a status colour is painted by hand, with its line. */
function hits(file: string, source: string): Hit[] {
  return SHAPES.flatMap((shape) =>
    [...source.matchAll(shape)].map((m) => ({
      file,
      line: source.slice(0, m.index).split("\n").length,
      match: m[0],
    })),
  ).sort((a, b) => a.line - b.line);
}

/**
 * The places allowed to keep one. A `match` of null exempts the whole file.
 * Each entry must still match something: a cleared one is deleted from here.
 */
const EXEMPT: Array<{ file: string; match: string | null; why: string }> = [
  {
    file: "css/watcher-stack.css",
    match: "ring-success/20",
    why: "the halo of the online dot, a pulsing indicator rather than a box",
  },
  {
    file: "components/timeline/spec-comment-card.tsx",
    match: "bg-warning/10",
    why: "marks which lines a comment anchors to, as the spec page's annotated blocks do",
  },
  {
    file: "components/timeline/questions-card.tsx",
    match: "border-destructive/60",
    why: "a declined option, a row rather than a box; hover-contrast.test.ts holds its contrast (T-889)",
  },
  {
    file: "components/timeline/questions-card.tsx",
    match: "bg-destructive/10",
    why: "a declined option, a row rather than a box; hover-contrast.test.ts holds its contrast (T-889)",
  },
];

const exempts = (hit: Hit) =>
  EXEMPT.some(
    (e) => e.file === hit.file && (e.match === null || e.match === hit.match),
  );

function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (/\.tsx?$|\/css\/[^/]+\.css$/.test(path)) {
      out.push({
        file: relative(SRC, path).split(sep).join("/"),
        text: readFileSync(path, "utf8"),
      });
    }
  };
  walk(SRC);
  return out;
}

const format = (h: Hit) => `${h.file}:${h.line} ${h.match}`;

describe("status colours drawn by orz, not by hand (T-910)", () => {
  it("finds what it exists to find", () => {
    // The shapes it was written for, as the files held them before.
    const sample = [
      'className="border-warning/35 bg-warning/10 px-2.5 py-2 dark:bg-warning/20"',
      '"inline-flex rounded-full border px-1.5 border-warning/40 text-[color-mix(in_oklab,var(--orz-warning),var(--orz-foreground)_65%)]"',
      '<div className="rounded-md bg-destructive/10 p-2 text-xs text-destructive">',
      'className="rounded-md border border-destructive/40 px-3"',
      '"border-success/40 bg-success/10 text-[color-mix(in_oklab,var(--orz-success),var(--orz-foreground)_65%)]"',
      '"border-[color-mix(in_oklab,var(--orz-warning)_35%,var(--orz-border))] border-b"',
      '"size-2 rounded-full bg-success ring-3 ring-destructive/20"',
    ].join("\n");
    expect(hits("sample.tsx", sample).map(format)).toEqual([
      "sample.tsx:1 border-warning/35",
      "sample.tsx:1 bg-warning/10",
      "sample.tsx:1 bg-warning/20",
      "sample.tsx:2 border-warning/40",
      "sample.tsx:2 var(--orz-warning)",
      "sample.tsx:3 bg-destructive/10",
      "sample.tsx:4 border-destructive/40",
      "sample.tsx:5 border-success/40",
      "sample.tsx:5 bg-success/10",
      "sample.tsx:5 var(--orz-success)",
      "sample.tsx:6 var(--orz-warning)",
      "sample.tsx:7 ring-destructive/20",
    ]);
  });

  it("leaves alone what it is not about", () => {
    expect(
      hits(
        "sample.tsx",
        [
          '"text-warning text-destructive text-success"',
          '"size-2 rounded-full bg-success ring-2 ring-background"',
          '"bg-warning hover:text-destructive"',
          '"border-primary/40 bg-primary/10 text-[color-mix(in_oklab,var(--orz-primary),var(--orz-foreground)_65%)]"',
          '"diff-addition-text bg-muted/30 border-border/60"',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("reads the sheets as well", () => {
    const files = sources().map(({ file }) => file);
    expect(files).toContain("css/watcher-stack.css");
    expect(hits("a.css", "@apply rounded-md bg-warning/10;")).toHaveLength(1);
  });

  it("finds none outside the exemptions", () => {
    const found = sources()
      .flatMap(({ file, text }) => hits(file, text))
      .filter((hit) => !exempts(hit));
    expect(found.map(format)).toEqual([]);
  });

  it("has no exemption left that matches nothing", () => {
    const all = sources().flatMap(({ file, text }) => hits(file, text));
    const stale = EXEMPT.filter(
      (e) =>
        !all.some(
          (hit) =>
            hit.file === e.file && (e.match === null || e.match === hit.match),
        ),
    );
    expect(stale.map((e) => `${e.file} ${e.match ?? "(file)"}`)).toEqual([]);
  });
});
