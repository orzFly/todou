import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  builtinThemes,
  resolvePalette,
  schemesOf,
  variantsOf,
} from "@orz/themes";
import { describe, expect, it } from "vitest";
import { type Look, todouLook } from "./todou-look.ts";

// Not `import.meta.url`: under this setup that is not a `file:` URL.
const CARD = readFileSync(
  resolve(process.cwd(), "src/components/timeline/questions-card.tsx"),
  "utf8",
);
// Resolved, not transcribed: a pasted share or mix would keep reporting the
// contrast of whatever @orz/ui drew on the day somebody copied it, and the
// whole point of these numbers is that they track the real dependency.
const installed = createRequire(import.meta.url);
const readInstalled = (specifier: string) =>
  readFileSync(installed.resolve(specifier), "utf8");
const THEME_CSS = readInstalled("@orz/ui/theme.css");
const FRAME = readInstalled("@orz/ui/css/frame.css");

type Rgb = [number, number, number];
type Lab = [number, number, number];

/**
 * A hex or a plain `oklch()` as OKLab, by CSS Color 4: sRGB decoded to linear
 * light, then Björn Ottosson's matrices, the pair `srgbOf` inverts.
 */
function oklabOf(spec: string): Lab {
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(spec.trim());
  if (hexMatch) {
    const digits =
      hexMatch[1].length === 3
        ? [...hexMatch[1]].map((d) => d + d).join("")
        : hexMatch[1];
    const [r, g, b] = [0, 2, 4].map((i) => {
      const s = Number.parseInt(digits.slice(i, i + 2), 16) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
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
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(
    spec.trim(),
  );
  if (!m) throw new Error(`not a hex or plain oklch() colour: ${spec}`);
  const lightness = m[2] === "%" ? Number(m[1]) / 100 : Number(m[1]);
  const chroma = Number(m[3]);
  const hue = (Number(m[4]) * Math.PI) / 180;
  return [lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)];
}

/** OKLab back to 8-bit sRGB, clipped to the gamut as Chrome paints it. */
function srgbOf([lightness, a, b]: Lab): Rgb {
  const long = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const encode = (v: number) => {
    const e = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, Math.round(e * 255)));
  };
  return [
    encode(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
    encode(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
    encode(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short),
  ];
}

/** `color-mix(in oklab, a share, b)`. */
const mixOklab = (a: Lab, b: Lab, share: number): Lab => [
  a[0] * share + b[0] * (1 - share),
  a[1] * share + b[1] * (1 - share),
  a[2] * share + b[2] * (1 - share),
];

/**
 * A colour with alpha laid over an opaque one, per channel in sRGB: how the
 * browser composites the `/N` utilities, which Tailwind writes as the token
 * mixed with `transparent`.
 */
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => [
  Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
  Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
  Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
];

const hex = (c: Rgb) =>
  `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** WCAG 2.x relative luminance and the (L1+0.05)/(L2+0.05) ratio. */
function contrast(x: Rgb, y: Rgb): number {
  const luminance = (c: Rgb) => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Every palette a user can pick: each theme's light and dark side, in each
// variant that side defines. Read from @orz/themes itself, so a theme or
// variant added upstream is measured the day it lands.
const measured = builtinThemes.flatMap((theme) =>
  schemesOf(theme).flatMap((scheme) =>
    variantsOf(theme).flatMap(({ id }) => {
      const palette = resolvePalette(theme, scheme, id);
      if (palette === null || palette.variant !== id) return [];
      const tokens: Record<string, string> = {};
      for (const [name, value] of Object.entries(palette.tokens))
        tokens[`--orz-${name}`] = value;
      const label = `${theme.id}/${scheme}${id === "default" ? "" : `/${id}`}`;
      return [{ label, scheme, tokens }];
    }),
  ),
);
type Palette = (typeof measured)[number];

/**
 * The custom properties each innermost rule of orz's theme.css declares.
 * Comments go first: their prose is free to hold a brace.
 */
const RULES = [
  ...THEME_CSS.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(
    /([^{};]+)\{([^{}]*)\}/g,
  ),
].map((m) => ({
  selector: m[1].trim(),
  declared: new Map(
    m[2]
      .split(";")
      .map((d) => /^\s*(--[\w-]+)\s*:([\s\S]*)$/.exec(d))
      .filter((d) => d !== null)
      .map((d) => [d[1], d[2].replace(/\s+/g, " ").trim()]),
  ),
}));

/**
 * A share such as `--orz-share-tint`, as it stands under the palette's scheme:
 * the theme root's, unless the `.dark` block sets its own.
 */
function shareOf(name: string, scheme: string): number {
  const holding = RULES.filter((r) => r.declared.has(name));
  const root = holding.filter((r) => r.selector !== ".dark");
  if (root.length !== 1) {
    throw new Error(`orz's theme.css sets ${name} in ${root.length} roots`);
  }
  const rule =
    (scheme === "dark" && holding.find((r) => r.selector === ".dark")) ||
    root[0];
  const value = rule.declared.get(name) as string;
  const m = /^(\d+(?:\.\d+)?)%$/.exec(value);
  if (!m) throw new Error(`${name} is not a percentage: ${value}`);
  return Number(m[1]) / 100;
}

type Mix = { colour: string; share: string | number; into: string };

// The status colour a warning frame sets, as the variable its mixes read.
const WARNING = (() => {
  const m =
    /\.orz-frame--intent-warning\s*\{\s*(--[\w-]+):\s*var\((--[\w-]+)\);/.exec(
      FRAME,
    );
  if (!m) throw new Error("orz's warning intent does not set a token");
  return { variable: m[1], token: m[2] };
})();

// What a raised frame in an intent lays under what it holds, read from the
// frame's own rule: the rows are measured on that wash.
const WASH: Mix = (() => {
  const m =
    /\.orz-frame--intent-warning[^{}]*:not\(\[data-inset\]\)\s*\{\s*background-color:\s*color-mix\(in oklab,\s*var\((--[\w-]+)\) var\((--[\w-]+)\),\s*var\((--[\w-]+)\)\)/.exec(
      FRAME,
    );
  if (!m) throw new Error("orz's raised frame in an intent mixes no wash");
  return { colour: m[1], share: m[2], into: m[3] };
})();

const tokenOf = (palette: Palette, name: string): string => {
  const spec = palette.tokens[name === WARNING.variable ? WARNING.token : name];
  if (spec === undefined) throw new Error(`${palette.label} has no ${name}`);
  return spec;
};

const rgbOf = (palette: Palette, name: string) =>
  srgbOf(oklabOf(tokenOf(palette, name)));

const mixed = (mix: Mix, palette: Palette): Rgb =>
  srgbOf(
    mixOklab(
      oklabOf(tokenOf(palette, mix.colour)),
      oklabOf(tokenOf(palette, mix.into)),
      typeof mix.share === "number"
        ? mix.share
        : shareOf(mix.share, palette.scheme),
    ),
  );

type Paint =
  | { kind: "none" }
  | { kind: "alpha"; token: string; alpha: number }
  | { kind: "mix"; mix: Mix };

/**
 * A colour as the compiled sheet writes it. Only the shapes this card uses are
 * understood: an unrecognised one throws instead of scoring as transparent,
 * because a colour that silently measures as "nothing painted" is
 * indistinguishable from the bug being guarded here.
 */
function paint(value: string | undefined): Paint {
  if (value === undefined || value === "transparent") return { kind: "none" };
  const token = /^var\((--orz-[\w-]+)\)$/.exec(value);
  if (token) return { kind: "alpha", token: token[1], alpha: 1 };
  const m =
    /^color-mix\(\s*in oklab,\s*var\((--orz-[\w-]+)\) (?:var\((--[\w-]+)\)|(\d+(?:\.\d+)?)%),\s*(?:(transparent)|var\((--orz-[\w-]+)\))\s*\)$/.exec(
      value,
    );
  if (!m) throw new Error(`unmapped colour: ${value}`);
  const [, colour, named, percent, clear, into] = m;
  const share = named ?? Number(percent) / 100;
  if (clear === undefined) return { kind: "mix", mix: { colour, share, into } };
  if (typeof share === "string") throw new Error(`unmapped colour: ${value}`);
  return { kind: "alpha", token: colour, alpha: share };
}

const look = await todouLook();
const OPTION = ".todou-question-option";
const DECLINE = `${OPTION}.todou-question-option--kind-decline`;
const ROWS = [
  { kind: "option", part: OPTION },
  { kind: "decline", part: DECLINE },
];
type Faces = { rest: Look; hover: Look };
/** A row at rest and under the pointer, as `src/css` draws it. */
const facesOf = (part: string): Faces => ({
  rest: look.of(part),
  hover: look.of(`${part}:hover`),
});
const picked = (part: string) => facesOf(`${part}[data-selected]`);

/** A row's edge, which is one colour on every side. */
function edgeOf(face: Look): Paint {
  const sides = ["top", "right", "bottom", "left"].map(
    (side) => face[`border-${side}-color`],
  );
  if (new Set(sides).size !== 1) {
    throw new Error(`an edge of several colours: ${sides.join(", ")}`);
  }
  return paint(sides[0]);
}

/** The box's own ground: the warning frame's wash. */
const groundOf = (palette: Palette) => mixed(WASH, palette);

function surfaces(palette: Palette, faces: Faces) {
  const ground = groundOf(palette);
  const fill = (p: Paint, under: Rgb): Rgb =>
    p.kind === "none"
      ? under
      : p.kind === "mix"
        ? mixed(p.mix, palette)
        : over(rgbOf(palette, p.token), under, p.alpha);
  const rest = fill(paint(faces.rest["background-color"]), ground);
  const hover = fill(paint(faces.hover["background-color"]), ground);
  const hoverEdge = edgeOf(faces.hover);
  return {
    ground,
    rest,
    hover,
    // An edge is painted over the row's own fill, as the browser draws it.
    restEdge: fill(edgeOf(faces.rest), rest),
    hoverEdge: fill(hoverEdge, hover),
    // Composited over the ground rather than over the row's own hover fill:
    // the real border paints on top of that fill, which pushes it further from
    // the neighbouring resting row, so measuring against the ground
    // under-reports.
    hoverEdgeOnGround:
      hoverEdge.kind === "none" ? null : fill(hoverEdge, ground),
  };
}

// The minima design.md measured, less a hair of rounding headroom. Raising a
// threshold above its measured value is how this test is meant to be proven
// capable of failing.
const MIN_TEXT = 4.5;
const MIN_EDGE = 1.9;
const MIN_SELECTED_EDGE_STEP = 1.15;
const MIN_DECLINE_EDGE_STEP = 1.5;

// Palettes whose option descriptions read on the box's wash but not on a
// picked option's tint: the cost accepted with the tinted row
// (T-889#comment-18287).
const ACCEPTED_ON_TINT = new Set([
  "prohibitorum/dark",
  "afterglow/dark",
  "prohibitorum/dark/matcha",
  "catppuccin/dark/frappe",
  "catppuccin/dark/frappe-gray",
  "prohibitorum/light",
  "one-dark/dark",
  "gruvbox/dark",
  "prohibitorum/dark/nord",
]);

const TEXTS = ["--orz-foreground", "--orz-muted-foreground"] as const;

// Words that already fall short on the wash itself, which no row can be
// blamed for. Each palette's text is judged on a row only where it reads on
// the ground the row stands on.
const SHORT_ON_GROUND = measured.flatMap((palette) =>
  TEXTS.filter(
    (text) => contrast(rgbOf(palette, text), groundOf(palette)) < MIN_TEXT,
  ).map((text) => `${palette.label} ${text}`),
);
const shortOnGround = (palette: Palette, text: string) =>
  SHORT_ON_GROUND.includes(`${palette.label} ${text}`);

type Finding = { what: string; ratio: number };
const worstFirst = (rows: Finding[]) =>
  rows
    .sort((a, b) => a.ratio - b.ratio)
    .map((r) => `${r.what} ${r.ratio.toFixed(3)}:1`);

/** Each text, at rest and under the pointer, below MIN_TEXT on its row. */
function textShortfalls(
  row: string,
  drawn: Faces,
  texts: readonly string[],
  states: readonly ("rest" | "hover")[],
  exempt: (palette: Palette, text: string) => boolean = () => false,
): Finding[] {
  const found: Finding[] = [];
  for (const palette of measured) {
    const faces = surfaces(palette, drawn);
    for (const text of texts) {
      if (shortOnGround(palette, text) || exempt(palette, text)) continue;
      for (const state of states) {
        const ratio = contrast(rgbOf(palette, text), faces[state]);
        if (ratio < MIN_TEXT) {
          found.push({
            what: `${palette.label} ${row} ${state} ${text}`,
            ratio,
          });
        }
      }
    }
  }
  return found;
}

const skipped = () =>
  `skipped, short on the wash already: ${SHORT_ON_GROUND.join(", ")}`;

describe("question row hover contrast", () => {
  it("reproduces the pixels Chrome paints for the box and a picked row", () => {
    // Read off Chrome's canvas on the mockup (design.md); every other number
    // here rides on the same mixes and matrices, so when one of them is
    // mistyped this is the assertion that says so.
    const painted = (label: string) => {
      const palette = measured.find((m) => m.label === label) as Palette;
      const { rest, restEdge } = surfaces(palette, picked(OPTION));
      return [hex(groundOf(palette)), hex(rest), hex(restEdge)];
    };
    expect(painted("default/light")).toEqual(["#f9f6f3", "#e1e1e1", "#a1a1a0"]);
    expect(painted("default/dark")).toEqual(["#22201f", "#333336", "#5f5f62"]);
  });

  it("measures both rows the card actually renders", () => {
    // Nothing else in this file fails if the card draws its rows on another
    // class: these would be measured all the same, and seen by nobody.
    for (const name of DECLINE.split(".").filter(Boolean)) {
      expect(CARD).toMatch(new RegExp(`"(?:[^"]* )?${name}[ "]`));
    }
    expect(CARD.match(/<OptionRow$/gm)).toHaveLength(ROWS.length);
    // Nor if the open box stopped being orz's warning frame the ground is
    // read from: the rows would be measured against a surface nobody draws.
    const form = [...CARD.matchAll(/<Frame\s(?:=>|[^<>])*>/g)]
      .map((m) => m[0])
      .find((tag) => tag.includes("root.current"));
    expect(form).toMatch(/\bintent="warning"/);
    expect(CARD).not.toMatch(/\b(?:ring|border)-warning\b/);
  });

  it("knows which palettes' words fall short on the wash itself", () => {
    // Judged nowhere below. A palette joining them would drop out of every
    // text check silently; this names it instead.
    expect(SHORT_ON_GROUND).toEqual([
      "catppuccin/light --orz-muted-foreground",
      "catppuccin/light/mocha-gray --orz-muted-foreground",
      "catppuccin/light/frappe-gray --orz-muted-foreground",
      "catppuccin/light/macchiato-gray --orz-muted-foreground",
    ]);
  });

  it("keeps an unselected or declined row's words readable, at rest and hovered", () => {
    const found = [
      ...ROWS.flatMap(({ kind, part }) =>
        textShortfalls(kind, facesOf(part), TEXTS, ["rest", "hover"]),
      ),
      // Declined, its label is no longer grey and the row holds no
      // description: grey never lands on the red.
      ...textShortfalls(
        "declined",
        picked(DECLINE),
        ["--orz-foreground"],
        ["rest", "hover"],
      ),
    ];
    expect(worstFirst(found), skipped()).toEqual([]);
  });

  it("never lowers a picked option's words under the pointer", () => {
    const option = picked(OPTION);
    const found: Finding[] = [];
    for (const palette of measured) {
      const { rest, hover } = surfaces(palette, option);
      for (const text of TEXTS) {
        const colour = rgbOf(palette, text);
        const atRest = contrast(colour, rest);
        const hovered = contrast(colour, hover);
        if (hovered < atRest) {
          found.push({
            what: `${palette.label} ${text} (${atRest.toFixed(3)} at rest)`,
            ratio: hovered,
          });
        }
      }
    }
    expect(worstFirst(found)).toEqual([]);
  });

  it("keeps a picked option's words readable at rest", () => {
    const found = textShortfalls(
      "picked",
      picked(OPTION),
      TEXTS,
      ["rest"],
      (palette, text) =>
        text === "--orz-muted-foreground" &&
        ACCEPTED_ON_TINT.has(palette.label),
    );
    expect(worstFirst(found), skipped()).toEqual([]);
  });

  it("draws an unselected row's hover edge clear of the row beside it", () => {
    const found: Finding[] = [];
    for (const palette of measured) {
      for (const row of ROWS) {
        const { ground, hoverEdgeOnGround } = surfaces(
          palette,
          facesOf(row.part),
        );
        if (hoverEdgeOnGround === null) {
          found.push({
            what: `${palette.label} ${row.kind} (no hover border)`,
            ratio: 0,
          });
          continue;
        }
        const ratio = contrast(hoverEdgeOnGround, ground);
        if (ratio < MIN_EDGE) {
          found.push({ what: `${palette.label} ${row.kind}`, ratio });
        }
      }
    }
    expect(worstFirst(found)).toEqual([]);
  });

  it("steps a picked or declined row's edge under the pointer", () => {
    const found: Finding[] = [];
    for (const palette of measured) {
      for (const row of ROWS) {
        const least =
          row.kind === "decline"
            ? MIN_DECLINE_EDGE_STEP
            : MIN_SELECTED_EDGE_STEP;
        const { restEdge, hoverEdge } = surfaces(palette, picked(row.part));
        const ratio = contrast(hoverEdge, restEdge);
        if (ratio < least) {
          found.push({ what: `${palette.label} ${row.kind}`, ratio });
        }
      }
    }
    expect(worstFirst(found)).toEqual([]);
  });

  it("measures every theme a todou-theme preference can map to", () => {
    // The themes the old todou-theme values land on (design.md, theme
    // table). Each must be offered by the default style and measured above,
    // light and dark where it has both.
    const legacy = [
      "default",
      "picotera",
      "solarized",
      "vs",
      "github",
      "catppuccin",
      "gruvbox",
      "dracula",
      "nord",
      "tokyo-night",
      "one-dark",
      "monokai",
    ];
    const ids = new Set(measured.map((m) => m.label.split("/")[0]));
    expect(legacy.filter((id) => !ids.has(id))).toEqual([]);
    expect(measured.map((m) => m.label)).toEqual(
      expect.arrayContaining(["default/light", "default/dark"]),
    );
  });
});
