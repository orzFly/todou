/** The page states there are, and the windows each is opened in. */
import { readdirSync } from "node:fs";
import { join } from "node:path";

export const ENVIRONMENTS = [
  { name: "mouse-1280-light", width: 1280, height: 900, motion: true },
  { name: "mouse-700-dark", width: 700, height: 900, dark: true },
  { name: "touch-390-dark", width: 390, height: 844, touch: true, dark: true },
  { name: "touch-820-light", width: 820, height: 1180, touch: true },
];

/**
 * The switches that give a browser this environment's pointer. Headless
 * Chromium has neither a mouse nor a finger unless told, and a page opened in
 * it answers as to neither: a picker keeps the focus from its box, and what is
 * typed goes nowhere (T-1292).
 */
export const pointerArgs = ({ touch = false }) => [
  `--blink-settings=${
    touch
      ? "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"
      : "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"
  }`,
];

export async function loadUnits() {
  const dir = join(import.meta.dirname, "../units");
  const units = [];
  for (const file of readdirSync(dir).sort()) {
    const number = /^(\d\d)-.*\.mjs$/.exec(file)?.[1];
    if (number) units.push([Number(number), await import(join(dir, file))]);
  }
  return units;
}

/** What every unit has to show, or those whose name `names` matches. */
export function pagesOf(units, seeded, names) {
  const pages = units
    .flatMap(([, unit]) => unit.pages?.(seeded) ?? [])
    .filter(({ name }) => names === null || names.test(name));
  const twice = pages.filter(
    (p, i) => pages.findIndex((q) => q.name === p.name) !== i,
  );
  if (twice.length > 0) {
    throw new Error(`two pages are called ${twice[0].name}`);
  }
  return pages;
}
