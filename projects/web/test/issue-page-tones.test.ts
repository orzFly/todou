import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No faded text and no hand-sized type on the issue page (T-800).
 *
 * Muted text faded further — `text-muted-foreground/70` — is where the
 * critique measured 3.5–3.6:1 on light themes; weakened text is
 * `text-muted-foreground` itself. And a size written by hand, `text-[10px]`,
 * sits outside orz's type scale, whose smallest step is `text-ui-xs`.
 *
 * What this reads: the files below, as text, and the sheet of `src/css` each
 * of them has once its look has moved there (T-1077). What it cannot see: a
 * class built from parts at run time, one passed in from a file not listed,
 * and opacity on a whole element, which fades its text as surely.
 */
const SRC = resolve(process.cwd(), "src");

const FILES = [
  "components/timeline",
  "components/shared/comment-header-meta.tsx",
  "components/shared/agent-badge.tsx",
  "components/shared/revision-history.tsx",
  "components/issue/metadata-section.tsx",
  "components/issue/spec-entry.tsx",
  "components/issue/sidebar-section.tsx",
  "components/issue/blocks-section.tsx",
];

const BANNED = /text-(muted-)?foreground\/[0-9]+|text-\[[0-9][^\]]*\]/g;

/** Every banned class in `source`, with its line. */
function fadedOrHandSized(
  source: string,
): Array<{ line: number; match: string }> {
  return [...source.matchAll(BANNED)].map((m) => ({
    line: source.slice(0, m.index).split("\n").length,
    match: m[0],
  }));
}

function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (/\.tsx?$/.test(path)) {
      out.push({ file: relative(SRC, path), text: readFileSync(path, "utf8") });
      const sheet = `css/${basename(path).replace(/\.tsx?$/, ".css")}`;
      if (existsSync(join(SRC, sheet))) {
        out.push({ file: sheet, text: readFileSync(join(SRC, sheet), "utf8") });
      }
    }
  };
  for (const entry of FILES) walk(join(SRC, entry));
  return out;
}

describe("the issue page's text tones (T-800)", () => {
  it("finds what it exists to find", () => {
    // A guard that cannot fail is no guard: the shapes it was written for,
    // as the files held them before.
    expect(
      fadedOrHandSized(
        [
          '<span className="shrink-0 text-xs text-muted-foreground/70">',
          '  nameClassName="font-medium text-foreground/80"',
          '"inline-flex size-4 rounded font-bold text-[10px]"',
          '<span className="text-[10.5px] text-muted-foreground">',
        ].join("\n"),
      ),
    ).toEqual([
      { line: 1, match: "text-muted-foreground/70" },
      { line: 2, match: "text-foreground/80" },
      { line: 3, match: "text-[10px]" },
      { line: 4, match: "text-[10.5px]" },
    ]);
    // And leaves alone what it is not about.
    expect(
      fadedOrHandSized(
        "text-muted-foreground text-ui-xs bg-muted/40 border-foreground/45 text-[color-mix(in_oklab,var(--orz-warning),var(--orz-foreground)_65%)]",
      ),
    ).toEqual([]);
  });

  it("reads every file it names", () => {
    const read = sources();
    expect(read.length).toBeGreaterThanOrEqual(FILES.length);
    for (const entry of FILES.filter((f) => f.endsWith(".tsx"))) {
      expect(read.map((s) => s.file)).toContain(entry);
    }
  });

  it("holds none of them on the issue page", () => {
    const found = sources().flatMap(({ file, text }) =>
      fadedOrHandSized(text).map((hit) => `${file}:${hit.line} ${hit.match}`),
    );
    expect(found).toEqual([]);
  });
});
