import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Branding } from "@todou/shared";
import type { AppContext } from "../bootstrap.ts";
import { readShellBranding } from "../services/branding.ts";

/** What stands between these in `index.html` is todou's own icons. */
const ICONS = /<!-- brand-icons -->[\s\S]*?<!-- \/brand-icons -->/;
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
      : html.replace(TITLE, () => `<title>${escaped(name)}</title>`);
  const drawn =
    icons.length === 0 ? titled : titled.replace(ICONS, () => icons.join(""));
  return drawn.replace("</head>", () => `${[...names, facts].join("")}</head>`);
}

/**
 * The page to send, or null for the file as it is built: nobody has named this
 * instance, or its settings cannot be read, which must not keep the page, and
 * the message it has for that, from coming up.
 */
export async function brandedShell(
  ctx: AppContext,
  root: string,
): Promise<string | null> {
  try {
    const { brand, touch } = await readShellBranding(ctx.router.system());
    const { name, light, dark, mono } = brand;
    if (name === null && light === null && dark === null && mono === null) {
      return null;
    }
    const html = await readFile(join(root, "index.html"), "utf8");
    return brandShell(html, brand, touch);
  } catch {
    return null;
  }
}
