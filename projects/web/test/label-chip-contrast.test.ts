import { type ColorScheme, TAG_COLORS, TAG_FILL } from "@orz/themes";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { LabelChip } from "../src/components/issue/label-chip.tsx";
import { PRESET_COLORS } from "../src/lib/labels.ts";
import { partOf } from "./orz-part.ts";
import {
  contrast,
  evaluateColor,
  GAMUT_MAPS,
  hexToLab,
  type Lab,
  PALETTES,
  parseToken,
  toLch,
} from "./palette-colors.ts";
import { ONE_LINE, todouLook } from "./todou-look.ts";

// The presets; what users pick by hand furthest from them (both ends of
// lightness, the two brightest primaries, two deep ones, a purple the seed
// data has always used); and the four other colours T-812 measured.
const COLORS = [
  ...PRESET_COLORS,
  "#ffffff",
  "#000000",
  "#ffff00",
  "#00ffff",
  "#00008b",
  "#8b0000",
  "#a855f7",
  "#16a34a",
  "#dc2626",
  "#2563eb",
  "#9333ea",
];

/** The chip each colour renders, read off the DOM it actually produces. */
const CHIPS = COLORS.map((color) => {
  const view = render(
    createElement(LabelChip, { label: { id: 1, name: "chip", color } }),
  );
  const badge = view.container.querySelector<HTMLElement>(
    '[data-slot="badge"]',
  );
  if (!badge) throw new Error(`no badge for ${color}`);
  const chip = {
    color,
    variant: partOf(badge, "badge").variant,
    ink: badge.style.getPropertyValue("--orz-tag-ink"),
    inline: ["color", "background-color", "border-color"].filter(
      (property) => badge.style.getPropertyValue(property) !== "",
    ),
  };
  view.unmount();
  return chip;
});

/**
 * What a chip's fill is mixed into: the card on a light side, the groove on a
 * dark one, which is `muted` there, whatever the chip lies on (T-1085). The
 * first test below holds orz's sheet to it.
 */
const GROUND: Record<ColorScheme, string> = { light: "card", dark: "muted" };

/**
 * Text on its fill for every palette and colour. The fill mixes the ink into
 * one ground a scheme, and both are opaque, so the chip reads the same on a
 * page, a card, a popover, a highlighted menu row or a hovered list row: one
 * measurement per palette and colour covers them all.
 */
function failures(
  inkOf: (chip: (typeof CHIPS)[number], tokens: Record<string, string>) => Lab,
) {
  const out: string[] = [];
  for (const { label, scheme, tokens } of PALETTES) {
    const ground = parseToken(tokens[GROUND[scheme]] as string);
    for (const chip of CHIPS) {
      const ink = inkOf(chip, tokens);
      const fill = ground.map(
        (v, i) => v + ((ink[i] as number) - v) * TAG_FILL[scheme],
      ) as Lab;
      for (const [map, gamut] of Object.entries(GAMUT_MAPS)) {
        const ratio = contrast(gamut(ink), gamut(fill));
        if (ratio < 4.5)
          out.push(`${label} ${chip.color} (${map}) ${ratio.toFixed(2)}:1`);
      }
    }
  }
  return out;
}

describe("label chip text contrast (T-798, T-812)", () => {
  it("draws every label as a marker in its colour, writing no colour itself", () => {
    expect(COLORS).toHaveLength(23);
    for (const chip of CHIPS) {
      expect(chip.variant, chip.color).toBe("marker");
      expect(chip.ink, chip.color).not.toBe("");
      expect(chip.inline, chip.color).toEqual([]);
    }
  });

  it("fills a chip with its colour in the card, or in the groove in the dark", async () => {
    const look = await todouLook({ orz: ["badge"] });
    const { container } = render(
      createElement(LabelChip, {
        label: { id: 1, name: "chip", color: "#ef4444" },
      }),
    );
    const badge = container.querySelector('[data-slot="badge"]') as Element;
    const share = (scheme: ColorScheme) => `${TAG_FILL[scheme] * 100}%`;
    const fill = (dark: boolean) =>
      look.on(badge, { dark })["--orz-badge-fill"].replace(/\s+/g, " ");
    expect(fill(false)).toBe(
      `color-mix(in oklab, var(--orz-badge-ink) ${share("light")}, var(--orz-card))`,
    );
    expect(fill(true)).toBe(
      `color-mix(in oklab, var(--orz-badge-ink) ${share("dark")}, var(--orz-color-groove))`,
    );
    expect(look.on(badge)["background-color"]).toBe("var(--orz-badge-fill)");
  });

  it("keeps the colour of a group's floor out of the chips on its rows", async () => {
    // With a status's colour in it, 441 pairs of a chip and a status fell
    // under 4.5:1 in the dark palettes, the lowest at 4.31:1.
    const look = await todouLook({ container: ONE_LINE });
    const rows = ".todou-issue-rows[data-colored]";
    for (const list of [rows, `.dark ${rows}`]) {
      expect(look.of(list)["--todou-group-floor"]).toContain("--todou-status");
      expect(look.of(list)).not.toHaveProperty("--orz-color-groove");
    }
  });

  it("measures every default-style palette, each with all nine tag colours", () => {
    // An empty loop agrees with the assertion below.
    expect(PALETTES.length).toBeGreaterThan(20);
    expect(PALETTES.some((p) => p.scheme === "dark")).toBe(true);
    expect(PALETTES.some((p) => p.scheme === "light")).toBe(true);
    const missing = PALETTES.flatMap(({ label, tokens }) =>
      TAG_COLORS.filter((c) => tokens[`tag-${c}`] === undefined).map(
        (c) => `${label} tag-${c}`,
      ),
    );
    expect(missing).toEqual([]);
  });

  it("evaluates color-mix() as CSS does, and refuses what it cannot", () => {
    const tokens = {
      a: "oklch(0.5 0.1 350)",
      b: "oklch(0.7 0.2 10)",
      c: "#ffffff",
    };
    // 20% of the way from 350° to 10° is 354°, not 282°.
    const mixed = toLch(
      evaluateColor(
        "color-mix(in oklch, var(--orz-a), var(--orz-b) 20%)",
        tokens,
      ),
    );
    expect(mixed[0]).toBeCloseTo(0.54, 6);
    expect(mixed[1]).toBeCloseTo(0.12, 6);
    expect(mixed[2]).toBeCloseTo(354, 6);
    const quarter = evaluateColor(
      "color-mix(in oklab, var(--orz-c) 25%, var(--orz-a))",
      tokens,
    );
    const [white, a] = [parseToken("#ffffff"), parseToken(tokens.a)];
    for (const [i, v] of quarter.entries())
      expect(v).toBeCloseTo(
        (white[i] as number) * 0.25 + (a[i] as number) * 0.75,
        9,
      );
    expect(() => evaluateColor("var(--orz-missing)", tokens)).toThrow();
    expect(() =>
      evaluateColor("color-mix(in srgb, var(--orz-a), var(--orz-b))", tokens),
    ).toThrow();
    expect(() => evaluateColor("rgb(0 0 0)", tokens)).toThrow();
  });

  it("keeps chip text at 4.5:1 or more on its fill in every palette", () => {
    expect(failures((chip, tokens) => evaluateColor(chip.ink, tokens))).toEqual(
      [],
    );
  });

  it("fails on the label's own colour as text, as T-812 reported, so it can fail at all", () => {
    const raw = failures((chip) => hexToLab(chip.color));
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.some((f) => f.includes("#f59e0b"))).toBe(true);
  });
});
