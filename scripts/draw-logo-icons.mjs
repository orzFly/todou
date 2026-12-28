#!/usr/bin/env node
/**
 * Draws todou's logo (`projects/shared/src/logo.ts`) into the icon files that
 * `projects/web/index.html` names, for a tab and for a phone's home screen.
 * Run it after a change to the logo; it needs the browser the smokes use.
 *
 * `--check` draws no picture: it says whether the SVG files are the logo as it
 * is now, which `projects/web/test/logo-icons.test.ts` asks. The PNG files are
 * only ever written along with them.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOGO,
  LOGO_16,
  LOGO_ON_DARK,
  LOGO_ON_LIGHT,
  logoPaths,
} from "../projects/shared/src/logo.ts";
import { startBrowser } from "./lib/browser-cdp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "projects/web/src/assets/logo");

/** What it stands on on a home screen, where no icon is without a ground. */
const HOME_GROUND = "#f8ecd4";
/** How much of that ground's width it takes. */
const HOME_SHARE = 2 / 3;
const PICTURES = [
  // For a browser that takes no SVG for a tab.
  { file: "icon-32.png", size: 32, home: false },
  // Android asks for this one too where there is no manifest.
  { file: "home-180.png", size: 180, home: true },
];

const svg = (inside) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>todou</title>${inside}</svg>\n`;
const vars = (inks) =>
  Object.entries(inks)
    .map(([ink, colour]) => `--${ink}:${colour}`)
    .join(";");

const inks = Object.fromEntries(
  Object.keys(LOGO_ON_LIGHT).map((ink) => [ink, `var(--${ink})`]),
);
/** The tab strip is the system's colour, whatever theme todou is in. */
const SCHEMES = `svg{${vars(LOGO_ON_LIGHT)}}@media (prefers-color-scheme:dark){svg{${vars(LOGO_ON_DARK)}}}`;
const coarse = `<g class="coarse" transform="scale(${LOGO.size / LOGO_16.size})">${logoPaths(LOGO_16, inks)}</g>`;

/**
 * The tab's. A coarse screen has 16 pixels for it, and each browser is told in
 * its own way. Firefox draws `icon.svg`, 16 wide, and lets it ask how fine the
 * screen is. Chromium draws any icon 32 wide and shrinks that, so it picks
 * `icon-coarse.svg` by the `media` of its link, which Firefox passes over.
 */
const ICONS = {
  "icon-coarse.svg": svg(`<style>${SCHEMES}</style>${coarse}`),
  "icon.svg": svg(
    `<style>${SCHEMES}.coarse{display:none}@media (max-width:19px) and (max-resolution:1.19dppx){.fine{display:none}.coarse{display:inline}}</style>` +
      `<g class="fine">${logoPaths(LOGO, inks)}</g>${coarse}`,
  ),
};

if (process.argv.includes("--check")) {
  for (const [file, text] of Object.entries(ICONS)) {
    if (readFileSync(join(out, file), "utf8") === text) continue;
    console.error(
      `${file} is not the logo as it is now: run scripts/draw-logo-icons.mjs`,
    );
    process.exitCode = 1;
  }
} else {
  mkdirSync(join(root, ".tmp"), { recursive: true });
  const dir = mkdtempSync(join(root, ".tmp/logo-icons-"));
  const browser = await startBrowser({ dir });
  try {
    const page = await browser.newPage();
    mkdirSync(out, { recursive: true });
    for (const { file, size, home } of PICTURES) {
      const drawn = logoPaths(LOGO, LOGO_ON_LIGHT);
      const picture = svg(
        home
          ? `<path d="M0 0h64v64H0z" fill="${HOME_GROUND}"/><g transform="translate(32 32) scale(${HOME_SHARE}) translate(-32 -32)">${drawn}</g>`
          : drawn,
      );
      const { result } = await page.send("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
          const image = new Image();
          image.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(picture).toString("base64")}`)};
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = ${size};
          canvas.getContext("2d").drawImage(image, 0, 0, ${size}, ${size});
          return canvas.toDataURL("image/png").split(",")[1];
        })()`,
      });
      writeFileSync(join(out, file), Buffer.from(result.value, "base64"));
      console.log(file);
    }
    for (const [file, text] of Object.entries(ICONS)) {
      writeFileSync(join(out, file), text);
      console.log(file);
    }
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
