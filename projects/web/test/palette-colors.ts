import {
  builtinThemes,
  type ColorScheme,
  inksOf,
  resolvePalette,
  schemesOf,
  variantsOf,
} from "@orz/themes";

export type Rgb = [number, number, number];
export type Lab = [number, number, number];
export type Lch = [number, number, number];

const decode = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const encode = (v: number) =>
  255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** CSS Color 4's Oklab matrices, as hover-contrast.test.ts uses them. */
export function hexToLab(hex: string): Lab {
  const long6 = hex.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  const m = /^#([0-9a-f]{6})$/i.exec(long6);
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
export const toLch = ([l, a, b]: Lab): Lch => [
  l,
  Math.hypot(a, b),
  ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
];

/** A palette token: `#rrggbb` or a plain `oklch(L C H)`, nothing else. */
export function parseToken(value: string): Lab {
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
export const GAMUT_MAPS: Record<string, (lab: Lab) => Rgb> = {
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
export function contrast(x: Rgb, y: Rgb): number {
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
 * Evaluates a colour as a sheet writes it: a `var()`, which `tokens` holds by
 * its name without the `--orz-`; a token itself; `color-mix()`; or
 * `oklch(from …)` with a channel as it is or times a number, or the lightness
 * held to one side of a number. By CSS Color 5's
 * rules: a missing share is the other's complement; Oklab mixes L, a and b
 * straight, Oklch mixes L and C straight and the hue the shorter way round.
 * Anything else throws rather than measuring a colour nobody draws.
 */
export function evaluateColor(
  expression: string,
  tokens: Record<string, string>,
): Lab {
  const text = expression.trim();
  const variable = /^var\(--(?:orz-)?([\w-]+)\)$/.exec(text);
  if (variable) {
    const token = tokens[variable[1] as string];
    if (token === undefined) throw new Error(`no token ${text}`);
    return parseToken(token);
  }
  if (/^(?:#|oklch\(\s*[\d.])/.test(text)) return parseToken(text);
  const relative =
    /^oklch\(\s*from (var\([\w-]+\)) (l|(?:calc|min|max)\(.*?\)) (c|calc\(.*?\)) h\s*\)$/.exec(
      text,
    );
  if (relative) {
    const [, from, ...channels] = relative as unknown as string[];
    const [l, c, h] = toLch(evaluateColor(from as string, tokens));
    const [l2, c2] = channels.map((channel, i) => {
      const value = i === 0 ? l : c;
      if (channel.length === 1) return value;
      const held = /^(min|max)\(l, ?([\d.]+)\)$/.exec(channel);
      if (held) return Math[held[1] as "min" | "max"](value, Number(held[2]));
      const times = /^calc\([lc] ?\* ?([\d.]+)\)$/.exec(channel);
      if (!times) throw new Error(`cannot read the channel ${channel}`);
      return value * Number(times[1]);
    }) as [number, number];
    return toLab([l2, c2, h]);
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

// Every palette a user can pick and the inks orz works out for it, read the
// way hover-contrast.test.ts reads them, so one added upstream is measured too.
export const PALETTES = builtinThemes.flatMap((theme) =>
  schemesOf(theme).flatMap((scheme) =>
    variantsOf(theme).flatMap(({ id }) => {
      const palette = resolvePalette(theme, scheme, id);
      if (palette === null || palette.variant !== id) return [];
      const label = `${theme.id}/${scheme}${id === "default" ? "" : `/${id}`}`;
      return [
        {
          label,
          scheme: scheme as ColorScheme,
          tokens: {
            ...palette.tokens,
            ...inksOf(palette.tokens, scheme),
          } as Record<string, string>,
        },
      ];
    }),
  ),
);
