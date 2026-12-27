import {
  builtinThemes,
  type ColorScheme,
  resolvePalette,
  schemesOf,
  TAG_COLORS,
  TAG_FILL,
  variantsOf,
} from "@orz/themes";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { LabelChip } from "../src/components/issue/label-chip.tsx";
import { PRESET_COLORS } from "../src/lib/labels.ts";
import { partOf } from "./orz-part.ts";
import { ONE_LINE, todouLook } from "./todou-look.ts";

type Rgb = [number, number, number];
type Lab = [number, number, number];
type Lch = [number, number, number];

const decode = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const encode = (v: number) =>
  255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** CSS Color 4's Oklab matrices, as hover-contrast.test.ts uses them. */
function hexToLab(hex: string): Lab {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) =>
    decode(Number.parseInt((m[1] as string).slice(i, i + 2), 16)),
  ) as Rgb;
  const long = Math.cbrt(
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
  );
  const medium = Math.cbrt(
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
  );
  const short = Math.cbrt(
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  );
  return [
    0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
    0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short,
  ];
}

const toLab = ([l, c, h]: Lch): Lab => [
  l,
  c * Math.cos((h * Math.PI) / 180),
  c * Math.sin((h * Math.PI) / 180),
];
const toLch = ([l, a, b]: Lab): Lch => [
  l,
  Math.hypot(a, b),
  ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
];

/** A palette token: `#rrggbb` or a plain `oklch(L C H)`, nothing else. */
function parseToken(value: string): Lab {
  if (value.startsWith("#")) return hexToLab(value);
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (!m) throw new Error(`not a hex or plain oklch() token: ${value}`);
  const l = m[2] === "%" ? Number(m[1]) / 100 : Number(m[1]);
  return toLab([l, Number(m[3]), Number(m[4])]);
}

/** Linear sRGB, unclamped: a channel outside 0..1 is out of gamut. */
function linear([l, a, b]: Lab): Rgb {
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ];
}

const inGamut = (rgb: Rgb) => rgb.every((v) => v >= -1e-6 && v <= 1 + 1e-6);
const to8bit = (rgb: Rgb): Rgb =>
  rgb.map((v) =>
    Math.round(Math.min(255, Math.max(0, encode(Math.min(1, Math.max(0, v)))))),
  ) as Rgb;

/**
 * Two ways a browser may bring an out-of-gamut colour into sRGB, both
 * measured because they differ by engine: clip each channel, or keep
 * lightness and hue and lower chroma until it fits.
 */
const GAMUT_MAPS: Record<string, (lab: Lab) => Rgb> = {
  clip: (lab) => to8bit(linear(lab)),
  chroma: (lab) => {
    if (inGamut(linear(lab))) return to8bit(linear(lab));
    const [l, c, h] = toLch(lab);
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linear(toLab([l, mid, h])))) lo = mid;
      else hi = mid;
    }
    return to8bit(linear(toLab([l, lo, h])));
  },
};

/** WCAG 2.x relative luminance and the (L1+0.05)/(L2+0.05) ratio. */
function contrast(x: Rgb, y: Rgb): number {
  const luminance = ([r, g, b]: Rgb) =>
    0.2126 * decode(r) + 0.7152 * decode(g) + 0.0722 * decode(b);
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The top-level comma-separated arguments inside a function's parentheses. */
function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")") depth--;
    else if (inner[i] === "," && depth === 0) {
      out.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(inner.slice(start).trim());
  return out;
}

/**
 * Evaluates a colour as the marker writes it — `var(--orz-tag-…)`, or
 * `color-mix()` over those — in one palette's tokens, by CSS Color 5's rules:
 * a missing share is the other's complement; Oklab mixes L, a and b straight,
 * Oklch mixes L and C straight and the hue the shorter way round. Anything
 * else throws rather than measuring a colour nobody draws.
 */
function evaluateColor(
  expression: string,
  tokens: Record<string, string>,
): Lab {
  const text = expression.trim();
  const variable = /^var\(--orz-([\w-]+)\)$/.exec(text);
  if (variable) {
    const token = tokens[variable[1] as string];
    if (token === undefined) throw new Error(`no token --orz-${variable[1]}`);
    return parseToken(token);
  }
  const mix = /^color-mix\((.*)\)$/s.exec(text);
  if (!mix) throw new Error(`not a var() or color-mix(): ${text}`);
  const [space, ...colors] = splitArgs(mix[1] as string);
  if (colors.length !== 2) throw new Error(`color-mix() of ${colors.length}`);
  const parts = colors.map((part) => {
    const share = /^(.*?)\s+([\d.]+)%$/s.exec(part);
    return share
      ? { color: share[1] as string, share: Number(share[2]) / 100 }
      : { color: part, share: undefined as number | undefined };
  }) as [{ color: string; share?: number }, { color: string; share?: number }];
  const first = parts[0].share ?? 1 - (parts[1].share ?? 0.5);
  const second = parts[1].share ?? 1 - first;
  const t = second / (first + second);
  const a = evaluateColor(parts[0].color, tokens);
  const b = evaluateColor(parts[1].color, tokens);
  if (space === "in oklab")
    return a.map((v, i) => v + ((b[i] as number) - v) * t) as Lab;
  if (space === "in oklch") {
    const [l1, c1, h1] = toLch(a);
    const [l2, c2, h2] = toLch(b);
    let dh = h2 - h1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
    return toLab([l1 + (l2 - l1) * t, c1 + (c2 - c1) * t, h1 + dh * t]);
  }
  throw new Error(`color-mix() ${space}`);
}

// Every palette a user can pick, read the way hover-contrast.test.ts reads
// them, so one added upstream is measured too.
const PALETTES = builtinThemes.flatMap((theme) =>
  schemesOf(theme).flatMap((scheme) =>
    variantsOf(theme).flatMap(({ id }) => {
      const palette = resolvePalette(theme, scheme, id);
      if (palette === null || palette.variant !== id) return [];
      const label = `${theme.id}/${scheme}${id === "default" ? "" : `/${id}`}`;
      return [
        {
          label,
          scheme: scheme as ColorScheme,
          tokens: palette.tokens as Record<string, string>,
        },
      ];
    }),
  ),
);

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
