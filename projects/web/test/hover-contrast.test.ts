import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  builtinThemes,
  type ColorScheme,
  inksOf,
  resolvePalette,
  schemesOf,
  variantsOf,
} from "@orz/themes";
import postcss, { type Container, type Rule } from "postcss";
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
const TOKENS_CSS = readInstalled("@orz/ui/tokens.css");
const FRAME_CSS = readInstalled("@orz/ui/css/frame.css");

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

/** `color-mix(in oklab, a share, b)`, of two opaque colours. */
const mixOklab = (a: Lab, b: Lab, share: number): Lab => [
  a[0] * share + b[0] * (1 - share),
  a[1] * share + b[1] * (1 - share),
  a[2] * share + b[2] * (1 - share),
];

/**
 * A colour with alpha laid over an opaque one, per channel in sRGB: how the
 * browser composites the `/N` utilities and orz's tones, which are a token
 * mixed with `transparent`.
 */
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => [
  Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
  Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
  Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
];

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
      for (const [name, value] of Object.entries({
        ...palette.tokens,
        ...inksOf(palette.tokens, scheme),
      }))
        tokens[`--orz-${name}`] = value;
      const label = `${theme.id}/${scheme}${id === "default" ? "" : `/${id}`}`;
      return [{ label, scheme, tokens }];
    }),
  ),
);
type Palette = (typeof measured)[number] & { scheme: ColorScheme };

/**
 * What orz's tokens.css makes of a palette: `--orz-color-tone-2` and the like,
 * as they stand on a light side, or on a dark one where `.dark` says other.
 */
const MIXED = (() => {
  const light = new Map<string, string>();
  const dark = new Map<string, string>();
  postcss.parse(TOKENS_CSS).walkRules((rule) => {
    const side = rule.selector === ".dark" ? dark : light;
    if (side === light && !rule.selectors.includes(":root")) return;
    // Later is stronger, and a mix stands after the plain colour that a
    // browser without `color-mix` keeps.
    rule.walkDecls(/^--orz-/, ({ prop, value }) => {
      side.set(prop, value.replace(/\s+/g, " ").trim());
    });
  });
  return { light, dark: new Map([...light, ...dark]) };
})();

/** The declarations of the one rule of frame.css with this selector. */
function frameRule(selector: string): Map<string, string> {
  const found: Rule[] = [];
  const said = new Map<string, string>();
  postcss.parse(FRAME_CSS).walkRules((rule) => {
    const parent = rule.parent as Container & { name?: string };
    if (rule.selector !== selector || parent.name !== "layer") return;
    found.push(rule);
    rule.walkDecls(({ prop, value }) => {
      said.set(prop, value);
    });
  });
  if (found.length === 0) throw new Error(`no ${selector} in orz's frame.css`);
  return said;
}

/**
 * What the rows stand on: a frame's own ground, the same in an intent, whose
 * colour is its rim's. The frame hands it down as the page's, for what is
 * drawn on `bg-background` in it.
 */
const FRAME = frameRule(".orz-frame:not([data-inset])");
const GROUND = FRAME.get("background-color");
if (GROUND === undefined || FRAME.get("--orz-background") !== GROUND) {
  throw new Error("orz's frame does not stand its contents on its own ground");
}

/** A colour and how much of it there is. */
type Paint = { lab: Lab; alpha: number };
const NONE: Paint = { lab: [0, 0, 0], alpha: 0 };

/**
 * A colour as the compiled sheet writes it, in a palette. Only the shapes in
 * use are understood: an unrecognised one throws instead of scoring as
 * transparent, because a colour that silently measures as "nothing painted" is
 * indistinguishable from the bug being guarded here.
 */
function paint(palette: Palette, value: string | undefined): Paint {
  if (value === undefined || value === "transparent") return NONE;
  if (/^(?:#|oklch\(\s*[\d.])/.test(value)) {
    return { lab: oklabOf(value), alpha: 1 };
  }
  const named = /^var\((--orz-[\w-]+)\)$/.exec(value);
  if (named) {
    const name = named[1];
    if (name === "--orz-background" && value !== GROUND) {
      return paint(palette, GROUND);
    }
    const said = palette.tokens[name] ?? MIXED[palette.scheme].get(name);
    if (said === undefined) throw new Error(`${palette.label} has no ${name}`);
    return paint(palette, said);
  }
  // `oklch(from <colour> calc(l * k) calc(c * k) h)`: darker, or paler.
  const from =
    /^oklch\(from (var\([\w-]+\)) (?:l|calc\(l \* ([\d.]+)\)) (?:c|calc\(c \* ([\d.]+)\)) h\)$/.exec(
      value,
    );
  if (from) {
    const { lab, alpha } = paint(palette, from[1]);
    const [byL, byC] = [Number(from[2] ?? 1), Number(from[3] ?? 1)];
    return { lab: [lab[0] * byL, lab[1] * byC, lab[2] * byC], alpha };
  }
  const m =
    /^color-mix\( ?in oklab, (.+?)(?: ([\d.]+)%)?, (.+?)(?: ([\d.]+)%)? ?\)$/.exec(
      value.replace(/\s+/g, " "),
    );
  if (!m) throw new Error(`unmapped colour: ${value}`);
  const [, one, ofOne, other, ofOther] = m;
  const share =
    ofOne !== undefined
      ? Number(ofOne) / 100
      : ofOther !== undefined
        ? 1 - Number(ofOther) / 100
        : 0.5;
  const a = paint(palette, one);
  const b = paint(palette, other);
  if (b.alpha === 0) return { lab: a.lab, alpha: a.alpha * share };
  if (a.alpha !== 1 || b.alpha !== 1) throw new Error(`unmapped mix: ${value}`);
  return { lab: mixOklab(a.lab, b.lab, share), alpha: 1 };
}

const fill = (palette: Palette, value: string | undefined, under: Rgb): Rgb => {
  const { lab, alpha } = paint(palette, value);
  return alpha === 0 ? under : over(srgbOf(lab), under, alpha);
};

const inkOf = (palette: Palette, name: string): Rgb =>
  srgbOf(paint(palette, `var(${name})`).lab);

const look = await todouLook();
const OPTION = ".todou-question-option";
const DECLINE = `${OPTION}.todou-question-option--kind-decline`;
const ROWS = [
  { kind: "option", part: OPTION },
  { kind: "decline", part: DECLINE },
];
const STATES = ["rest", "hover", "held"] as const;
type State = (typeof STATES)[number];
const SELECTOR = { rest: "", hover: ":hover", held: ":hover:active" };
type Faces = Record<State, Look>;
/** A row at rest, under the pointer and pressed, as `src/css` draws it. */
const facesOf = (part: string): Faces => ({
  rest: look.of(part),
  hover: look.of(`${part}${SELECTOR.hover}`),
  held: look.of(`${part}${SELECTOR.held}`),
});
const picked = (part: string) => facesOf(`${part}[data-selected]`);

const groundOf = (palette: Palette): Rgb =>
  fill(palette, GROUND, [255, 255, 255]);

function surfaces(palette: Palette, faces: Faces): Record<State, Rgb> {
  const ground = groundOf(palette);
  const drawn = (state: State) =>
    fill(palette, faces[state]["background-color"], ground);
  return { rest: drawn("rest"), hover: drawn("hover"), held: drawn("held") };
}

/** WCAG's least for words, and for a mark that says something. */
const MIN_TEXT = 4.5;
const MIN_MARK = 3;

/** An option's label and the hint under it. */
const TEXTS = () => ["--orz-foreground", "--orz-muted-foreground"];

/** What stands in a row to decline: its words, and its icon where picked. */
const declineTexts = (isPicked: boolean) => (state: State) => {
  const row = `${DECLINE}${isPicked ? "[data-selected]" : ""}${SELECTOR[state]}`;
  const inks = [
    look.of(`${row} .todou-question-option-decline`),
    look.of(`${row} .todou-question-option-decline-icon`),
  ].map((drawn) => drawn.color);
  return inks.map((ink) => {
    if (ink === undefined) return "--orz-foreground";
    const name = /^var\((--orz-[\w-]+)\)$/.exec(ink)?.[1];
    if (name === undefined) throw new Error(`unmapped colour: ${ink}`);
    return name;
  });
};

/**
 * Palettes whose own primary or red is too near a card's white or grey to
 * ring a row by itself. The mark in the row's control says it too.
 */
const FAINT_RING = [
  "catppuccin/dark/frappe decline",
  "catppuccin/dark/frappe-gray decline",
  "prohibitorum/light/citrus option",
];

type Finding = { what: string; ratio: number };
const worstFirst = (rows: Finding[]) =>
  rows
    .sort((a, b) => a.ratio - b.ratio)
    .map((r) => `${r.what} ${r.ratio.toFixed(3)}:1`);

/** Each text below MIN_TEXT on its row, in each state it is in. */
const textShortfalls = (
  row: string,
  drawn: Faces,
  textsIn: (state: State) => readonly string[],
): Finding[] => {
  const texts = STATES.map((state) => ({ state, names: textsIn(state) }));
  return measured.flatMap((palette) => {
    const faces = surfaces(palette, drawn);
    return texts.flatMap(({ state, names }) =>
      names
        .map((text) => ({
          what: `${palette.label} ${row} ${state} ${text}`,
          ratio: contrast(inkOf(palette, text), faces[state]),
        }))
        .filter(({ ratio }) => ratio < MIN_TEXT),
    );
  });
};

/** The colour of a ring, out of the shadow that draws it. */
function ringOf(face: Look): string {
  const m = /0 0 0 calc\(2px[^,]*\) (var\(--orz-[\w-]+\))/.exec(
    face["box-shadow"] ?? "",
  );
  if (!m) throw new Error(`no ring of 2px in ${face["box-shadow"]}`);
  return m[1];
}

describe("question row hover contrast", () => {
  it("reproduces the pixels Chrome paints for the box and its rows", () => {
    // Read off Chrome's canvas on the card page; every other number here
    // rides on the same mixes and matrices, so when one of them is mistyped
    // this is the assertion that says so. A step to either side: Chrome lays
    // one colour over another in 8 bits, its alpha too.
    const painted = {
      "default/light": ["#ffffff", "#f7f7f7", "#ededed", "#f9e6e9"],
      "default/dark": ["#2e2e30", "#1d1d1e", "#3c3c3f", "#423436"],
    };
    for (const [label, pixels] of Object.entries(painted)) {
      const palette = measured.find((m) => m.label === label) as Palette;
      const ours = [
        groundOf(palette),
        surfaces(palette, facesOf(OPTION)).held,
        surfaces(palette, facesOf(DECLINE)).hover,
        surfaces(palette, picked(DECLINE)).rest,
      ];
      for (const [at, pixel] of pixels.entries()) {
        const theirs = srgbOf(oklabOf(pixel));
        const off = ours[at].map((v, i) => Math.abs(v - theirs[i]));
        expect(Math.max(...off), `${label} ${pixel}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("measures both rows the card actually renders", () => {
    // Nothing else in this file fails if the card draws its rows on another
    // class: these would be measured all the same, and seen by nobody.
    for (const name of DECLINE.split(".").filter(Boolean)) {
      expect(CARD).toMatch(new RegExp(`"(?:[^"]* )?${name}[ "]`));
    }
    expect(CARD.match(/<OptionRow$/gm)).toHaveLength(ROWS.length);
    // Nor if the open box stopped being orz's warning frame, which the ground
    // is read from, or were sunk in the card, where it stands on another.
    const form = [...CARD.matchAll(/<Frame\s(?:=>|[^<>])*>/g)]
      .map((m) => m[0])
      .find((tag) => tag.includes("root.current"));
    expect(form).toMatch(/\bintent="warning"/);
    expect(form).not.toMatch(/\binset\b/);
    expect(CARD).not.toMatch(/\b(?:ring|border)-warning\b/);
  });

  it("keeps the words of a row that is not picked readable, at rest, hovered and pressed", () => {
    const found = [
      ...textShortfalls("option", facesOf(OPTION), TEXTS),
      ...textShortfalls("decline", facesOf(DECLINE), declineTexts(false)),
    ];
    expect(worstFirst(found)).toEqual([]);
  });

  it("keeps the words of a picked row readable, at rest, hovered and pressed", () => {
    const found = [
      ...textShortfalls("picked", picked(OPTION), TEXTS),
      ...textShortfalls("declined", picked(DECLINE), declineTexts(true)),
    ];
    expect(worstFirst(found)).toEqual([]);
  });

  it("never lowers a picked row's words under the pointer", () => {
    for (const { part } of ROWS) {
      const { rest, hover, held } = picked(part);
      expect(hover["background-color"]).toBe(rest["background-color"]);
      expect(held["background-color"]).toBe(rest["background-color"]);
    }
  });

  it("rings a picked row clear of what it stands on", () => {
    const found: Finding[] = [];
    for (const palette of measured) {
      const ground = groundOf(palette);
      for (const { kind, part } of ROWS) {
        const ring = fill(palette, ringOf(picked(part).rest), ground);
        const ratio = contrast(ring, ground);
        if (ratio < MIN_MARK) {
          found.push({ what: `${palette.label} ${kind}`, ratio });
        }
      }
    }
    expect(
      found.map(({ what }) => what).sort(),
      String(worstFirst(found)),
    ).toEqual(FAINT_RING);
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
