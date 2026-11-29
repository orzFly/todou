import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A read that failed says "Couldn't load …" or "Couldn't reach …" (T-758).
 *
 * Nobody had chosen, so three verbs grew up side by side: 20 call sites said
 * "Could not", 9 "Failed to", 3 "Couldn't". The user picked `Couldn't`, the
 * verb @orz/ui writes into its own `RefreshFailure` and every guideline
 * example, so a load, a refresh and a lost connection fail in one voice.
 *
 * This reads the source as text, so no module graph reaches it and
 * `vitest related` never lists it: run it on purpose after touching `src/`.
 *
 * What it cannot see: a load failure worded around some other verb (the
 * search page's "Search failed" was one), and strings inside @orz packages,
 * which the screen tests pin where todou shows them — the pagination tests
 * hold `LoadMoreFailure` to "Couldn't load more.". Failed actions, toasts
 * mostly, are T-859's and not held to this.
 */
const SRC = resolve(process.cwd(), "src");
const OTHER_VERB = /\b(?:Could not|Failed to|Unable to) (?:load|reach)\b/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("load failure wording", () => {
  const files = sources(SRC);

  it("reads the source tree", () => {
    // An empty walk would pass the check below without reading anything.
    expect(files.length).toBeGreaterThan(100);
  });

  it("tells the other verbs from the chosen one", () => {
    // The pattern is the whole check, so it is checked against the shapes
    // that used to ship, and against the one that replaced them.
    for (const old of [
      'message="Could not load the issues"',
      "message={`Failed to load timeline: …`}",
      "message={`Failed to reach the todou server: …`}",
      "Could not reach the server",
    ]) {
      expect(OTHER_VERB.test(old), old).toBe(true);
    }
    expect(OTHER_VERB.test('message="Couldn\'t load the issues"')).toBe(false);
    expect(OTHER_VERB.test("Could not move issue")).toBe(false);
  });

  it("finds no load or reach failure worded with another verb", () => {
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          OTHER_VERB.test(line)
            ? [`${relative(SRC, file)}:${index + 1}: ${line.trim()}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
