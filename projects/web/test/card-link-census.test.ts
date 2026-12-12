import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every link to a card or to its spec goes through `card-link.tsx` (T-936),
 * which decides whether the card opens beside the collection the reader is
 * in. A plain `Link` to the same route would open it on its own instead,
 * with nothing on screen to say a decision was skipped; so the two route
 * strings may be spelled nowhere else in `src`.
 *
 * This reads the source as text, so no module graph reaches it and
 * `vitest related` never lists it: run it on purpose after touching `src/`.
 *
 * What it cannot see: an address built by hand rather than through the
 * router (a permalink, which must not carry `from` anyway), and a route
 * string assembled out of pieces.
 */
const SRC = resolve(process.cwd(), "src");
const HOME = "components/shared/card-link.tsx";
const ROUTES = [
  '"/projects/$slug/issues/$number"',
  '"/projects/$slug/issues/$number/spec"',
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Where `route` is written, as `file:line`. */
function spelledAt(files: string[], route: string): string[] {
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        line.includes(route) ? [`${relative(SRC, file)}:${index + 1}`] : [],
      ),
  );
}

describe("links to a card or a spec", () => {
  const files = sources(SRC);

  it("reads the source tree", () => {
    // An empty walk would pass the checks below without reading anything.
    expect(files.length).toBeGreaterThan(100);
    expect(files.map((file) => relative(SRC, file))).toContain(HOME);
  });

  for (const route of ROUTES) {
    it(`spell ${route} only in ${HOME}`, () => {
      const at = spelledAt(files, route);
      expect(at.filter((where) => !where.startsWith(`${HOME}:`))).toEqual([]);
      // Once, as the constant the rest of `src` imports.
      expect(at).toHaveLength(1);
    });
  }
});
