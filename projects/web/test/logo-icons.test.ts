import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LOGO_16, LOGO_20 } from "@todou/shared/logo";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const WEB = resolve(ROOT, "projects/web");

// Two copies of one drawing: the one the app draws, and the files a tab asks for.
it("has the tab's icons drawn from the logo as it is now", () => {
  const check = spawnSync(
    process.execPath,
    [resolve(ROOT, "scripts/draw-logo-icons.mjs"), "--check"],
    { encoding: "utf8" },
  );
  expect(check.stderr).toBe("");
  expect(check.status).toBe(0);
});

it("names icons that are there, each as large as it says", () => {
  const page = readFileSync(resolve(WEB, "index.html"), "utf8");
  const links = [...page.matchAll(/<link\b[^>]*>/g)].map(([link]) => ({
    rel: /rel="([^"]*)"/.exec(link)?.[1],
    size: /sizes="(\d+)x/.exec(link)?.[1],
    href: /href="([^"]*)"/.exec(link)?.[1] ?? "",
  }));
  const said = links.map(({ rel, href, size }) => {
    const file = readFileSync(resolve(WEB, `.${href}`));
    const side = href.endsWith(".png") ? file.readUInt32BE(16) : "any";
    if (size !== undefined) expect(side).toBe(Number(size));
    return [rel, side];
  });
  // Firefox takes the last SVG there is, which has to be the one that fits
  // any screen; and any larger PNG for a tab, home screen or not.
  expect(links.at(-2)?.href).toMatch(/\/icon\.svg$/);
  expect(said).toEqual([
    ["icon", 32],
    ["icon", "any"],
    ["icon", "any"],
    ["apple-touch-icon", 180],
  ]);
});

// Half a pixel here is the blur these are drawn to be without.
it.each([
  ["16", LOGO_16],
  ["20", LOGO_20],
])("keeps the board of the %s-pixel cut on whole pixels", (_size, cut) => {
  const [skin, ...rest] = cut.parts;
  expect(skin?.ink).toBe("skin");
  expect(rest.filter(({ d }) => /[^\dMHVZhvz ,-]/.test(d))).toEqual([]);
});
