import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A shadow in `src` is one of orz's tiers, never Tailwind's own scale (T-856).
 *
 * orz's theme leaves `--shadow-xs` … `--shadow-2xl` as Tailwind ships them: a
 * grey that ignores the page's colour and stays as faint on a dark page, beside
 * orz's own surfaces, whose shadows take the page's hue and deepen on dark.
 * Each tier names what the box is: `shadow-raised` a control, `shadow-seam`
 * the line two regions meet on, `shadow-menu` a menu or a lifted row,
 * `shadow-overlay` what floats over the page.
 *
 * This reads the source as text, the sheets of `src/css` with it, where a
 * shadow stands in an `@apply`. So no module graph reaches it and
 * `vitest related` never lists it: run it on purpose after touching `src/`.
 *
 * What it cannot see: a class assembled from parts at run time, a shadow
 * written as an arbitrary value (`shadow-[…]`) or an inline style, and
 * Tailwind's bare `shadow`, which reads the same as the word in prose.
 */
const SRC = resolve(process.cwd(), "src");

const TAILWIND_SCALE =
  /(?<![\w-])(?:inset-|drop-|text-)?shadow-(?:2xs|xs|sm|md|lg|xl|2xl)(?![\w-])/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    // `styles.css` writes no utility.
    return /\.tsx?$|^(?!styles).*\.css$/.test(name) ? [path] : [];
  });
}

function tailwindShadows(source: string): string[] {
  return [...source.matchAll(TAILWIND_SCALE)].map((m) => m[0]);
}

describe("shadows from Tailwind's scale (T-856)", () => {
  const files = sources(SRC);

  it("reads the source tree", () => {
    // An empty walk would pass the check below without reading anything.
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((file) => file.endsWith("css/user-chip.css"))).toBe(true);
  });

  it("finds what it exists to find", () => {
    // The shapes the card found, as the files held them, and the ones a
    // variant or an important mark wraps.
    expect(
      tailwindShadows(
        [
          `className="rounded-md border bg-background p-2.5 shadow-xs"`,
          `"rounded-full shadow-lg",`,
          `text-sm shadow-lg ring-1 ring-foreground/5`,
          `hover:shadow-md shadow-sm! drop-shadow-2xl inset-shadow-2xs`,
        ].join("\n"),
      ),
    ).toEqual([
      "shadow-xs",
      "shadow-lg",
      "shadow-lg",
      "shadow-md",
      "shadow-sm",
      "drop-shadow-2xl",
      "inset-shadow-2xs",
    ]);
    // orz's tiers, and names that only contain one of the sizes.
    expect(
      tailwindShadows(
        `shadow-raised shadow-seam shadow-lid shadow-menu shadow-overlay shadow-lg-ish my-shadow-md`,
      ),
    ).toEqual([]);
  });

  it("finds none in src", () => {
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          tailwindShadows(line).map(
            (match) => `${relative(SRC, file)}:${index + 1}: ${match}`,
          ),
        ),
    );
    expect(found).toEqual([]);
  });
});
