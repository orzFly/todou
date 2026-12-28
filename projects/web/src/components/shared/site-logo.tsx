import { useTheme } from "@orz/ui/theme";
import { clsx } from "clsx";
import { type CSSProperties, useState } from "react";
import {
  brandLogoOn,
  brandLogoOnLuna,
  type PlacedLogo,
  useBranding,
} from "@/lib/branding.ts";
import { useSkinShell } from "@/lib/skin-shell.ts";

/** todou's own, for an instance that has none. */
function OwnLogo() {
  return "🥔";
}

/** One of an instance's logos, or todou's own where there is none to draw. */
export function LogoPicture({ logo }: { logo: PlacedLogo | null }) {
  const [broken, setBroken] = useState<string>();
  if (logo === null || logo.src === broken) return <OwnLogo />;
  const { src, as } = logo;
  const onError = () => setBroken(src);
  if (as !== "tint") {
    return (
      <img
        src={src}
        alt=""
        className={clsx(
          "todou-site-logo",
          as === "plate" && "todou-site-logo--as-plate",
        )}
        onError={onError}
      />
    );
  }
  // Its shape alone, filled with the text's colour. The picture inside is not
  // seen: a mask that fails to load says so to nobody.
  return (
    <span
      className="todou-site-logo todou-site-logo--as-tint"
      style={{ "--todou-site-logo": `url("${src}")` } as CSSProperties}
    >
      <img src={src} alt="" hidden onError={onError} />
    </span>
  );
}

/**
 * The site's logo: the instance's own, or todou's (T-1203). A picture of what
 * is said beside it, so whatever holds it hides it from a screen reader.
 */
export function SiteLogo({ masthead = false }: { masthead?: boolean }) {
  const brand = useBranding();
  const { colorScheme } = useTheme();
  const { brandOnColor } = useSkinShell();
  if (masthead && brandOnColor) {
    return <LogoPicture logo={brandLogoOnLuna(brand)} />;
  }
  const src = brandLogoOn(brand, colorScheme);
  return <LogoPicture logo={src === null ? null : { src, as: "plain" }} />;
}
