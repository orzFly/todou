/**
 * todou's logo (T-1202): a potato with its head to one side, going through the
 * board in its arm. Drawn by hand for todou, no icon set behind it, and under
 * the repository's own licence.
 *
 * Whatever shows it draws it from here: the web client, the page a CLI login
 * ends on, and `scripts/draw-logo-icons.mjs`, which writes the icon files a
 * tab and a home screen ask for. Run that script after a change.
 */

export type LogoInks = {
  skin: string;
  board: string;
  tick: string;
  line: string;
  /** The eyes, and at less than full strength the marks in the skin. */
  eyes: string;
};

/** The board's corner stands on the ground itself, so each has its own. */
export const LOGO_ON_LIGHT: LogoInks = {
  skin: "#b8721d",
  board: "#24292f",
  tick: "#f6b73c",
  line: "#ffffff",
  eyes: "#24292f",
};
export const LOGO_ON_DARK: LogoInks = {
  skin: "#eab25e",
  board: "#636e7d",
  tick: "#ffc95c",
  line: "#f7f3ea",
  eyes: "#24292f",
};
/** On the green of Luna Desk's header. */
export const LOGO_ON_LUNA: LogoInks = {
  skin: "#ffdf9e",
  board: "#3a2106",
  tick: "#ffc23d",
  line: "#fffaf0",
  eyes: "#3a2106",
};

export type LogoPart = {
  d: string;
  ink: keyof LogoInks;
  /** How wide its line is; a part without one is filled. */
  stroke?: number;
  transform?: string;
  opacity?: number;
};

/** One way of drawing it, on a square of `size` units. */
export type LogoCut = { size: number; parts: readonly LogoPart[] };

const HELD = "rotate(-8 41 42)";

export const LOGO: LogoCut = {
  size: 64,
  parts: [
    {
      d: "M28 2C48.1 2 61.5 12.4 61.5 28S40 62.5 28 62.5S2 52.5 2 36S12.4 2 28 2Z",
      ink: "skin",
    },
    {
      d: "M6.5 35c-.3-1.6-.2-3.2.4-4.7M56 20.5c.9 1.2 1.5 2.5 1.8 4",
      ink: "eyes",
      stroke: 2.6,
      opacity: 0.4,
    },
    {
      d: "M24.5 24.3H30.5V22.3a3 3 0 0 1 3 -3H42.5a3 3 0 0 1 3 3V24.3H52a4.5 4.5 0 0 1 4.5 4.5V54.3a4.5 4.5 0 0 1 -4.5 4.5H24.5a4.5 4.5 0 0 1 -4.5 -4.5V28.8a4.5 4.5 0 0 1 4.5 -4.5Z",
      ink: "board",
      transform: HELD,
    },
    {
      d: "M26.5 33.3l3 3l6 -6",
      ink: "tick",
      stroke: 4.4,
      transform: HELD,
    },
    {
      d: "M42.8 33.3H48M26.5 44.3H45",
      ink: "line",
      stroke: 4.4,
      transform: HELD,
    },
    // Its arm under the board, and the other hand at the board's edge.
    { d: "M17 53.5C21 57.5 26 58.5 34 58", ink: "skin", stroke: 9 },
    { d: "M54.2 37.6L53 37.8", ink: "skin", stroke: 8.5 },
    {
      d: "M14.5 11.5C15.5 15 20.5 15 21.5 11.5M33.5 11.5C34.5 15 39.5 15 40.5 11.5",
      ink: "eyes",
      stroke: 3.3,
      transform: "rotate(-8 28 12)",
    },
  ],
};

/**
 * For a square of 16 pixels, and of 20, on a screen that has no more: the
 * board stands straight, its edges and what is on it whole pixels. On a finer
 * screen `LOGO` is the clearer one at these sizes too.
 */
export const LOGO_16: LogoCut = {
  size: 16,
  parts: [
    {
      d: "M7 1C11.5 1 14.5 3 14.5 7V15H5C2.5 15 1 12 1 8C1 3.5 3 1 7 1Z",
      ink: "skin",
    },
    { d: "M6 4H10V3H12V4H15V15H6Z", ink: "board" },
    { d: "M7 6h1v2h-1zM8 7h1v2h-1zM9 6h1v2h-1zM10 5h1v2h-1z", ink: "tick" },
    { d: "M12 6h2v1h-2zM7 10h6v1h-6z", ink: "line" },
    { d: "M5 13h5v2h-5zM14 8h1v2h-1z", ink: "skin" },
    { d: "M3 3h2v1h-2zM7 2h2v1h-2z", ink: "eyes" },
  ],
};
export const LOGO_20: LogoCut = {
  size: 20,
  parts: [
    {
      d: "M9 1C14.5 1 18 4 18 9V19H7C3 19 1 15.5 1 11C1 4.5 4 1 9 1Z",
      ink: "skin",
    },
    { d: "M8 7H11V5H15V7H18V8H19V18H18V19H7V8H8Z", ink: "board" },
    {
      d: "M8 10h1v2h-1zM9 11h1v2h-1zM10 11h1v2h-1zM11 10h1v2h-1zM12 9h1v2h-1zM13 8h1v2h-1z",
      ink: "tick",
    },
    { d: "M15 9h2v1h-2zM9 15h7v1h-7z", ink: "line" },
    { d: "M6 17h6v2h-6zM18 11h1v3h-1z", ink: "skin" },
    { d: "M4 4h3v1h-3zM9 3h3v1h-3z", ink: "eyes" },
  ],
};

/** A cut's paths as SVG text, for what is written to a file or a page. */
export function logoPaths({ parts }: LogoCut, inks: LogoInks): string {
  return parts
    .map(({ d, ink, stroke, transform, opacity }) => {
      const paint =
        stroke === undefined
          ? ` fill="${inks[ink]}"`
          : ` fill="none" stroke="${inks[ink]}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"`;
      const turned = transform === undefined ? "" : ` transform="${transform}"`;
      const faint = opacity === undefined ? "" : ` opacity="${opacity}"`;
      return `<path d="${d}"${paint}${turned}${faint}/>`;
    })
    .join("");
}
