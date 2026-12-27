import { defaultTheme } from "@orz/themes";
import type { Theme } from "@orz/ui/theme";
import href from "./skin.css?url";

const base = defaultTheme.light;
if (!base) throw new Error("the default theme has no light side");

const ink = "oklch(0.21 0.012 264)";
const blue = "oklch(0.5 0.217 264)";

export const lunaDesk: Theme = {
  id: "luna-desk",
  label: "Luna Desk",
  light: {
    ...base,
    variants: undefined,
    skin: { name: "luna-desk", href },
    tokens: {
      ...base.tokens,
      foreground: ink,
      "card-foreground": ink,
      "popover-foreground": ink,
      background: "oklch(0.982 0.009 262)",
      card: "#ffffff",
      popover: "#ffffff",
      primary: blue,
      "primary-foreground": "#ffffff",
      secondary: "oklch(0.945 0.017 96)",
      "secondary-foreground": ink,
      muted: "oklch(0.962 0.012 96)",
      "muted-foreground": "oklch(0.46 0.012 90)",
      accent: "oklch(0.9 0.05 262)",
      "accent-foreground": ink,
      border: "oklch(0.83 0.052 264)",
      input: "oklch(0.62 0.09 264)",
      ring: blue,
      marker: "oklch(0.86 0.02 264)",
      selection: blue,
      "selection-foreground": "#ffffff",
      sidebar: "oklch(0.945 0.03 262)",
      "sidebar-foreground": "oklch(0.4 0.17 264)",
      "sidebar-primary": blue,
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-accent": blue,
      "sidebar-accent-foreground": "#ffffff",
      "sidebar-border": "oklch(0.83 0.052 264)",
      "sidebar-ring": blue,
    },
  },
};
