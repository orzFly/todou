import type { ColorScheme } from "@orz/themes";
import { CANONICAL_STATUSES } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  contrast,
  evaluateColor,
  GAMUT_MAPS,
  PALETTES,
} from "./palette-colors.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * How full a status's cup is, and whether its lid is on, is read off its
 * colour against what is under it (T-1222), so that has to be 3:1, whatever
 * theme the reader picks. The project picks the hue, and may pick any.
 */
const HUES = Array.from({ length: 24 }, (_, i) =>
  [
    [0.93, 0.12],
    [0.75, 0.2],
    [0.5, 0.2],
  ].map(([l, c]) => `oklch(${l} ${c} ${i * 15})`),
).flat();
const OWN = CANONICAL_STATUSES.map((status) => status.color);

const drawn = (chain: string, dark: boolean) =>
  look.of(`${dark ? ".dark " : ""}${chain} .todou-status-glyph`)
    .color as string;
const floor = look.of(".todou-issue-rows[data-colored]")[
  "--todou-group-floor"
] as string;
const field = look.of(".todou-field-value--kind-status")[
  "background-color"
] as string;
const under = (tone: number, name: string) =>
  `color-mix(in oklab, var(--orz-foreground) ${tone}%, var(--orz-${name}))`;

/** Where it stands: its colour there, and each ground it may be on. */
const PLACES: Record<ColorScheme, [string, string, string[]][]> = {
  light: [
    [
      "on a page",
      drawn(".todou-issue-row", false),
      ["card", "popover", "background"].flatMap((name) => [
        `var(--orz-${name})`,
        under(8, name),
      ]),
    ],
    ["in a head", drawn(".todou-status-heading", false), [floor]],
    ["in its field", drawn(".todou-field-value--kind-status", false), [field]],
  ],
  dark: [
    [
      "on a page",
      drawn(".todou-issue-row", true),
      ["var(--orz-card)", "var(--orz-background)"],
    ],
    ["in a head", drawn(".todou-status-heading", true), ["var(--orz-muted)"]],
    [
      "in a menu",
      drawn(".orz-dropdown-menu-content", true),
      ["var(--orz-popover)"],
    ],
  ],
};

/** The faintest of `colors` in each place that is under `least`. */
function faint(colors: string[], least: number) {
  const out: string[] = [];
  let read = 0;
  for (const { label, scheme, tokens } of PALETTES) {
    for (const [place, ink, grounds] of PLACES[scheme]) {
      for (const status of colors) {
        const names = { ...tokens, "todou-status": status };
        for (const ground of grounds) {
          for (const [map, gamut] of Object.entries(GAMUT_MAPS)) {
            read++;
            const ratio = contrast(
              gamut(evaluateColor(ink, names)),
              gamut(evaluateColor(ground, names)),
            );
            if (ratio < least)
              out.push(
                `${label} ${place} ${status} on ${ground} (${map}) ${ratio.toFixed(2)}`,
              );
          }
        }
      }
    }
  }
  expect(read).toBeGreaterThan(1000);
  return out;
}

describe("a status's glyph on what is under it (T-1222)", () => {
  it("is 3:1 in every theme, in the colours a project starts with", () => {
    expect(faint(OWN, 3)).toEqual([]);
  });

  it("stays near that in every hue a project may pick", () => {
    expect(faint(HUES, 2.6)).toEqual([]);
  });

  it("is what is read here, and not a colour that is written elsewhere", () => {
    for (const places of Object.values(PLACES))
      for (const [place, ink] of places)
        expect(ink, place).toMatch(
          /^oklch\(from var\(--todou-status\) (min|max)\(l, ?0?\.\d+\) c h\)$/,
        );
  });
});
