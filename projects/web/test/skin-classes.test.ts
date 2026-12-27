import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classesOf, sheetFiles } from "./look-css.ts";

const WEB = process.cwd();
const SKINS = join(WEB, "src/skins");

const sheets = (skin: string) =>
  readdirSync(join(SKINS, skin))
    .filter((file) => file.endsWith(".css"))
    .map((file) => ({
      file,
      css: readFileSync(join(SKINS, skin, file), "utf8"),
    }));

/** What a renderer calls its own: a list of ticks, an editor's line of code, its popups. */
const RENDERERS = [
  "contains-task-list",
  "task-list-item",
  "cm-code",
  "cm-tooltip",
  "cm-tooltip-autocomplete",
];

/**
 * orz's plugin fails the build over an `orz-` class that no part has. Nothing
 * does for one of todou's own: renamed in `src/css`, the skin goes on drawing
 * the old name, and the part quietly falls back to its default look. A class
 * of Tailwind's says how one tag is laid out today, and is no name of a part.
 */
describe.each(readdirSync(SKINS))("the skin %s", (skin) => {
  it("draws todou's parts by the names they have in src/css", () => {
    const known = new Set([
      ...RENDERERS,
      ...[...sheetFiles(WEB).values()].flatMap((css) => [...classesOf(css)]),
    ]);
    const drawn = sheets(skin).flatMap(({ file, css }) =>
      [...classesOf(css)].map((name) => ({ file, name })),
    );
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.filter(({ name }) => !known.has(name))).toEqual([]);
  });

  it("wins by its layer, not by !important", () => {
    expect(
      sheets(skin)
        .filter(({ css }) => css.includes("!important"))
        .map(({ file }) => file),
    ).toEqual([]);
  });
});
