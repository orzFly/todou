import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND_OPENING_DEFAULT, type Branding } from "@todou/shared";
import type { AppContext } from "../bootstrap.ts";
import { readShellBranding } from "../services/branding.ts";

/**
 * What a phone calls the page on its home screen, todou's own name. Without one
 * it takes the title of the page the reader is on (T-1266).
 */
const NAMES = /<!-- brand-name -->[\s\S]*?<!-- \/brand-name -->/;
/** What stands between these in `index.html` is todou's own icons. */
const ICONS = /<!-- brand-icons -->[\s\S]*?<!-- \/brand-icons -->/;
/**
 * What stands in the window until the scripts have drawn the app, and the
 * potato in it: `projects/web/vite/opening.ts` puts both there.
 */
const OPENING = /<!-- opening -->[\s\S]*?<!-- \/opening -->/;
const RUNNER = /<!-- opening-runner -->[\s\S]*?<!-- \/opening-runner -->/;
const TITLE = /<title>[^<]*<\/title>/;

const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const tag = (name: string, attributes: Record<string, string>) =>
  `<${name}${Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${escaped(value)}"`)
    .join("")}>`;

const png = (href: string, media?: string) =>
  tag("link", {
    rel: "icon",
    type: "image/png",
    href,
    ...(media === undefined ? {} : { media }),
  });

/**
 * The page with what the instance admin picked for the opening screen. A logo
 * that is not there, taken away since perhaps, leaves the potato.
 */
function openingShell(html: string, { opening, light, dark }: Branding) {
  if (opening === "none") return html.replace(OPENING, "");
  const [onLight, onDark] = [light ?? dark, dark ?? light];
  if (opening !== "logo" || onLight === null || onDark === null) return html;
  // Named as variables, so that only the one the theme's ground takes is asked
  // for.
  const style = `--light:url("${onLight}");--dark:url("${onDark}")`;
  return html.replace(RUNNER, () => `<i style="${escaped(style)}"></i>`);
}

/**
 * The shell with the instance's name and logos in it, for the first frame and
 * for whoever has not signed in: the tab's icon and title are drawn from here
 * before any script runs, and the web client reads the rest from the `meta`.
 */
export function brandShell(
  html: string,
  brand: Branding,
  touch: string | null,
): string {
  const { name, light, dark } = brand;
  const icons =
    light !== null && dark !== null
      ? // The tab strip is the system's colour, whatever theme todou is in.
        // Firefox passes over `media` and takes the last, so that is the
        // light one, until the web client picks for it.
        [
          png(dark, "(prefers-color-scheme: dark)"),
          png(light, "(prefers-color-scheme: light)"),
        ]
      : [light ?? dark].flatMap((href) => (href === null ? [] : [png(href)]));
  if (touch !== null) {
    icons.push(tag("link", { rel: "apple-touch-icon", href: touch }));
  }
  const names =
    name === null
      ? []
      : ["application-name", "apple-mobile-web-app-title"].map((key) =>
          tag("meta", { name: key, content: name }),
        );
  const facts = tag("meta", {
    name: "branding",
    content: JSON.stringify(brand),
  });
  // Functions, for `$` in a name means nothing here.
  const titled =
    name === null
      ? html
      : html
          .replace(TITLE, () => `<title>${escaped(name)}</title>`)
          .replace(NAMES, "");
  const drawn =
    icons.length === 0 ? titled : titled.replace(ICONS, () => icons.join(""));
  return openingShell(drawn, brand).replace(
    "</head>",
    () => `${[...names, facts].join("")}</head>`,
  );
}

/**
 * The page to send, or null for the file as it is built: nobody has given this
 * instance anything of its own, or its settings cannot be read, which must not
 * keep the page, and the message it has for that, from coming up.
 */
export async function brandedShell(
  ctx: AppContext,
  root: string,
): Promise<string | null> {
  try {
    const { brand, touch } = await readShellBranding(ctx.router.system());
    const { name, opening, light, dark, mono } = brand;
    if (
      name === null &&
      light === null &&
      dark === null &&
      mono === null &&
      opening === BRAND_OPENING_DEFAULT
    ) {
      return null;
    }
    const html = await readFile(join(root, "index.html"), "utf8");
    return brandShell(html, brand, touch);
  } catch {
    return null;
  }
}
