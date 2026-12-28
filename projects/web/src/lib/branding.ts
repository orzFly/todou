import {
  BRAND_LUNA_DEFAULT,
  BRAND_OPENING_DEFAULT,
  Branding,
} from "@todou/shared";
import { useSyncExternalStore } from "react";

/** What the site is called where no instance admin has named it. */
export const SITE_NAME = "todou";

const NONE: Branding = {
  name: null,
  luna: BRAND_LUNA_DEFAULT,
  opening: BRAND_OPENING_DEFAULT,
  light: null,
  dark: null,
  mono: null,
};

/**
 * The instance's own name and logos (T-1203), as the server wrote them into
 * the page: known before the first frame, and to whoever has not signed in.
 * A page the server did not write into, Vite's own among them, is todou's.
 */
export function readBranding(page: Document): Branding {
  const text = page.querySelector<HTMLMetaElement>(
    'meta[name="branding"]',
  )?.content;
  if (text === undefined) return NONE;
  try {
    return Branding.parse(JSON.parse(text));
  } catch {
    return NONE;
  }
}

let current: Branding | undefined;
const listeners = new Set<() => void>();

export function getBranding(): Branding {
  current ??= readBranding(document);
  return current;
}

/** After an instance admin's change: this tab at once, the others as they load. */
export function setBranding(next: Branding): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBranding(): Branding {
  return useSyncExternalStore(subscribe, getBranding);
}

export function useSiteName(): string {
  return useBranding().name ?? SITE_NAME;
}

/**
 * The logo for one of the two grounds; the other's where there is only that.
 * Null is todou's own.
 */
export function brandLogoOn(
  brand: Branding,
  ground: "light" | "dark",
): string | null {
  return ground === "light"
    ? (brand.light ?? brand.dark)
    : (brand.dark ?? brand.light);
}

export type PlacedLogo = {
  src: string;
  /** `plate` puts it on white, `tint` draws it in the text's colour. */
  as: "plain" | "plate" | "tint";
};

/**
 * What stands on Luna Desk's green block. A way whose logo is not there, taken
 * away since perhaps, falls back on the plate, which any logo can be seen on.
 */
export function brandLogoOnLuna(brand: Branding): PlacedLogo | null {
  const { luna, light, dark, mono } = brand;
  if (luna === "mono" && mono !== null) return { src: mono, as: "tint" };
  if (luna === "dark" && dark !== null) return { src: dark, as: "plain" };
  if (luna === "light" && light !== null) return { src: light, as: "plain" };
  const src = brandLogoOn(brand, "light");
  return src === null ? null : { src, as: "plate" };
}
