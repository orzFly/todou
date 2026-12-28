import type { Plugin } from "vite";

/**
 * Lets the browser draw before the app's stylesheets are here (T-1240).
 *
 * It paints nothing until it has every stylesheet of the `<head>` that applies,
 * and there are some twenty: on a slow connection the opening screen, which
 * needs none of them, came up long after the second it waits, or never. So they
 * say they apply to nothing, until the app puts all of them on at once, right
 * before it draws anything itself (`src/lib/page-sheets.ts`).
 *
 * They stay where Vite put them. The theme's rule weighs as much as theirs and
 * wins by coming last in the `<head>`, a skin's sheet by coming after them, and
 * so does that of a chunk loaded later.
 */
const SHEET = /^[ \t]*<link rel="stylesheet"[^>]*>$/gm;

/**
 * A stylesheet that applies to nothing is fetched when there is nothing else
 * to do, so each is asked for as the one it is as well.
 */
const asked = (sheet: string) =>
  sheet.replace('rel="stylesheet"', 'rel="preload" as="style"');
const held = (sheet: string) =>
  sheet.replace(
    'rel="stylesheet"',
    'rel="stylesheet" media="not all" data-sheet',
  );

/**
 * Notes on each that it came, or that it never will: by the time the app asks,
 * the event is long over. Ahead of all of them, as one from the cache may be
 * here before the next tag is read.
 */
const NOTE =
  '<script>for(const on of["load","error"])document.addEventListener(on,({target})=>{if(target.matches?.("link[data-sheet]"))target.dataset.sheet=on},true)</script>';

export function holdSheets(html: string): string {
  const sheets = html.match(SHEET) ?? [];
  let at = 0;
  return html.replace(SHEET, () => {
    at++;
    if (at > 1) return "";
    return [`    ${NOTE}`, ...sheets.map(asked), ...sheets.map(held)].join(
      "\n",
    );
  });
}

export function lateSheets(): Plugin {
  return {
    name: "todou-late-sheets",
    transformIndexHtml(html, { path, bundle }) {
      // Dev writes no links: each sheet comes with its script.
      if (path !== "/index.html" || bundle === undefined) return html;
      const out = holdSheets(html);
      if (out === html)
        throw new Error("the page links no stylesheet the way Vite writes one");
      return out;
    },
  };
}
