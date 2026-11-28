import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  builtinThemes,
  resolvePalette,
  schemesOf,
  themesForStyle,
  variantsOf,
} from "@orz/themes";
import { describe, expect, it } from "vitest";
import { PRESET_COLORS } from "../src/lib/labels.ts";

// Not `import.meta.url`: under this setup that is not a `file:` URL.
const CHIP = readFileSync(
  resolve(process.cwd(), "src/components/issue/label-chip.tsx"),
  "utf8",
);

/**
 * The two lightness bounds, read off the chip's own classes: a bound that
 * drifts in the source is measured as it now stands, never as it was when
 * this file was written. Missing either one fails rather than falling back.
 */
function bounds(source: string): { light: number; dark: number } {
  const light =
    /(?<![:\w-])text-\[oklch\(from_var\(--label\)_min\(l,([\d.]+)\)_c_h\)\]/.exec(
      source,
    );
  const dark =
    /\bdark:text-\[oklch\(from_var\(--label\)_max\(l,([\d.]+)\)_c_h\)\]/.exec(
      source,
    );
  if (!light || !dark)
    throw new Error("label-chip.tsx no longer holds both lightness bounds");
  return { light: Number(light[1]), dark: Number(dark[1]) };
}

type Rgb = [number, number, number];
type Lch = { l: number; c: number; h: number };

const decode = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const encode = (v: number) =>
  255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** CSS Color 4's Oklab matrices, as hover-contrast.test.ts uses them. */
function toOklch([r, g, b]: Rgb): Lch {
  const [lr, lg, lb] = [decode(r), decode(g), decode(b)];
  const long = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const medium = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const short = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );
  const l = 0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short;
  const a = 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short;
  const bb = 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short;
  return {
    l,
    c: Math.hypot(a, bb),
    h: (Math.atan2(bb, a) * 180) / Math.PI,
  };
}

/** Linear sRGB, unclamped: a channel outside 0..1 is out of gamut. */
function linear({ l, c, h }: Lch): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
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
 * Two ways a browser may bring an out-of-gamut oklch into sRGB, both measured
 * because they differ by engine: clip each channel, or keep lightness and hue
 * and lower chroma until it fits.
 */
const GAMUT_MAPS: Record<string, (lch: Lch) => Rgb> = {
  clip: (lch) => to8bit(linear(lch)),
  chroma: (lch) => {
    if (inGamut(linear(lch))) return to8bit(linear(lch));
    let lo = 0;
    let hi = lch.c;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linear({ ...lch, c: mid }))) lo = mid;
      else hi = mid;
    }
    return to8bit(linear({ ...lch, c: lo }));
  },
};

function parse(spec: string): Rgb {
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(spec.trim());
  if (hexMatch) {
    const digits =
      hexMatch[1].length === 3
        ? [...hexMatch[1]].map((d) => d + d).join("")
        : hexMatch[1];
    return [0, 2, 4].map((i) =>
      Number.parseInt(digits.slice(i, i + 2), 16),
    ) as Rgb;
  }
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(
    spec.trim(),
  );
  if (!m) throw new Error(`not a hex or plain oklch() colour: ${spec}`);
  const l = m[2] === "%" ? Number(m[1]) / 100 : Number(m[1]);
  return to8bit(linear({ l, c: Number(m[3]), h: Number(m[4]) }));
}

const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  fg.map((v, i) =>
    Math.round(v * alpha + (bg[i] as number) * (1 - alpha)),
  ) as Rgb;

/** WCAG 2.x relative luminance and the (L1+0.05)/(L2+0.05) ratio. */
function contrast(x: Rgb, y: Rgb): number {
  const luminance = (c: Rgb) => {
    const [r, g, b] = c.map(decode) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Every palette a user can pick under the default style, read the way
// hover-contrast.test.ts reads them, so one added upstream is measured too.
const PALETTES = themesForStyle(builtinThemes, "default").flatMap((theme) =>
  schemesOf(theme).flatMap((scheme) =>
    variantsOf(theme).flatMap(({ id }) => {
      const palette = resolvePalette(theme, scheme, id);
      if (palette === null || palette.variant !== id) return [];
      const label = `${theme.id}/${scheme}${id === "default" ? "" : `/${id}`}`;
      return [{ label, dark: scheme === "dark", tokens: palette.tokens }];
    }),
  ),
);

// The presets, then what users pick by hand that sits furthest from them:
// both ends of lightness, the two brightest primaries, two deep ones, and a
// purple the seed data has always used.
const COLORS = [
  ...PRESET_COLORS,
  "#ffffff",
  "#000000",
  "#ffff00",
  "#00ffff",
  "#00008b",
  "#8b0000",
  "#a855f7",
];

// The chip's tint is `${color}22`, drawn over whatever it sits on.
const TINT = 0x22 / 255;
const SURFACES = ["background", "card", "popover"] as const;

function failures(limits: { light: number; dark: number }) {
  const out: string[] = [];
  for (const { label, dark, tokens } of PALETTES) {
    for (const color of COLORS) {
      const source = toOklch(parse(color));
      const text: Lch = {
        ...source,
        l: dark
          ? Math.max(source.l, limits.dark)
          : Math.min(source.l, limits.light),
      };
      for (const surface of SURFACES) {
        const ground = over(parse(color), parse(tokens[surface]), TINT);
        for (const [map, gamut] of Object.entries(GAMUT_MAPS)) {
          const ratio = contrast(gamut(text), ground);
          if (ratio < 4.5)
            out.push(
              `${label} ${color} on ${surface} (${map}) ${ratio.toFixed(2)}:1`,
            );
        }
      }
    }
  }
  return out;
}

describe("label chip text contrast (T-798)", () => {
  it("reads both bounds from the chip's classes", () => {
    expect(bounds(CHIP)).toEqual({
      light: expect.any(Number),
      dark: expect.any(Number),
    });
    expect(() => bounds('className="text-foreground"')).toThrow();
  });

  it("measures every default-style palette against every colour", () => {
    // An empty loop agrees with the assertion below.
    expect(PALETTES.length).toBeGreaterThan(20);
    expect(PALETTES.some((p) => p.dark)).toBe(true);
    expect(PALETTES.some((p) => !p.dark)).toBe(true);
    expect(COLORS).toHaveLength(19);
  });

  it("keeps chip text at 4.5:1 or more on page, card and popover", () => {
    expect(failures(bounds(CHIP))).toEqual([]);
  });

  it("fails once the bounds are loosened, so it can fail at all", () => {
    const loose = failures({ light: 0.5, dark: 0.8 });
    expect(loose.length).toBeGreaterThan(0);
    expect(loose.some((f) => f.includes("/light"))).toBe(true);
    expect(loose.some((f) => f.includes("/dark"))).toBe(true);
  });
});
