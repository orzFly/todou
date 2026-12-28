import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useEffect, useRef } from "react";
import { brandLogoOn, useBranding } from "@/lib/branding.ts";

/**
 * Keeps the tab's icon the instance's logo (T-1203). The server writes it into
 * the page already, so there is something to do in two cases only: an instance
 * admin has just changed it, and Firefox, which passes over the `media` that
 * tells a light system's icon from a dark one's.
 */
export function BrandIcons() {
  const brand = useBranding();
  // The tab strip is the system's colour, whatever theme todou is in.
  const dark = useMediaQuery("(prefers-color-scheme: dark)");
  const href = brandLogoOn(brand, dark ? "dark" : "light");
  const own = useRef<Element[]>(undefined);
  useEffect(() => {
    const icons = [
      ...document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'),
    ];
    if (href === null) {
      if (own.current === undefined) return;
      for (const icon of icons) icon.remove();
      document.head.append(...own.current);
      own.current = undefined;
      return;
    }
    if (icons.length === 1 && icons[0]?.getAttribute("href") === href) return;
    // What todou came with, to go back to once the logo is taken away.
    own.current ??= icons.filter(
      (icon) => !icon.getAttribute("href")?.startsWith("/api/branding/"),
    );
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.type = "image/png";
    icon.href = href;
    // A new element: Chromium and Firefox both look again at one, and not
    // always at an old one's new address.
    for (const old of icons) old.remove();
    document.head.append(icon);
  }, [href]);
  return null;
}
