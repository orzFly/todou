import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The theme menu's list: every theme of the default style, in each scheme it
 * has, read from @orz/themes where the web package installed it, so the list
 * is the one the app ships. Each entry carries the palette's own diff tokens:
 * the recipes mix those, read from the theme data rather than from the page,
 * so a page that paints the wrong token still fails.
 */
export async function loadThemes(root) {
  const require = createRequire(resolve(root, "projects/web/package.json"));
  const {
    builtinThemes,
    DEFAULT_STYLE,
    resolvePalette,
    schemesOf,
    themesForStyle,
  } = await import(pathToFileURL(require.resolve("@orz/themes")).href);
  return themesForStyle(builtinThemes, DEFAULT_STYLE).flatMap((theme) =>
    schemesOf(theme).map((kind) => {
      const { tokens } = resolvePalette(theme, kind);
      return {
        value: theme.id,
        kind,
        label: `${theme.id}/${kind}`,
        bases: {
          addition: tokens["diff-addition"],
          deletion: tokens["diff-deletion"],
        },
      };
    }),
  );
}

/** The stored preference the app's theme store reads under `todou-theme`. */
export const themePreference = (theme) =>
  JSON.stringify({ ui: { theme: theme.value, mode: theme.kind } });

// The renderer replaces deleted pre nodes with markdown-fence wrappers. Keep
// this existing CSS branch checked without claiming a reachable browser sample.
export function staticPreRule(source) {
  const body = source.match(
    /\.markdown-body pre\.spec-del-structure\s*\{([^}]+)\}/,
  )?.[1];
  return (
    !!body &&
    /background-color:\s*color-mix\(\s*in oklab,\s*var\(--diff-deletion\) 12%,\s*var\(--muted\)\s*\)/.test(
      body,
    )
  );
}
