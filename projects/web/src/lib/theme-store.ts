import { builtinThemes } from "@orz/themes";
import { createThemeStore } from "@orz/ui/theme";
import { lunaDesk } from "@/skins/luna-desk/theme.ts";

/**
 * The key todou has always kept the theme under. The store reads the slugs
 * written before @orz/ui (`"dark"`, `"solarized-light"`, …) as their themes
 * and rewrites them as JSON on the next pick.
 */
export const THEME_STORAGE_KEY = "todou-theme";

export function createTodouThemeStore() {
  return createThemeStore({
    storageKey: THEME_STORAGE_KEY,
    themes: [...builtinThemes, lunaDesk],
  });
}

export const themeStore = createTodouThemeStore();
