import { useTheme } from "@orz/ui/theme";
import {
  LOGO,
  LOGO_ON_DARK,
  LOGO_ON_LIGHT,
  LOGO_ON_LUNA,
  type LogoCut,
  type LogoInks,
  type LogoPart,
} from "@todou/shared/logo";
import { clsx } from "clsx";
import { type CSSProperties, useState } from "react";
import {
  brandLogoOn,
  brandLogoOnLuna,
  type PlacedLogo,
  useBranding,
} from "@/lib/branding.ts";
import { useSkinShell } from "@/lib/skin-shell.ts";

type OwnLogoProps = {
  /** Its colours on the ground it stands on. */
  inks: LogoInks;
  /** The cut for a coarse screen, where it is as small as an icon. */
  coarse?: LogoCut;
};

/** todou's own, for an instance that has none (T-1202). */
function OwnLogo({ inks, coarse }: OwnLogoProps) {
  const drawn = ({ size, parts }: LogoCut, className?: string) => (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className={clsx("todou-site-logo", className)}
    >
      {parts.map((part) => (
        <LogoPath key={part.d} part={part} inks={inks} />
      ))}
    </svg>
  );
  if (coarse === undefined) return drawn(LOGO);
  return (
    <>
      {drawn(LOGO, "todou-site-logo--on-fine")}
      {drawn(coarse, "todou-site-logo--on-coarse")}
    </>
  );
}

function LogoPath({ part, inks }: { part: LogoPart; inks: LogoInks }) {
  const { d, ink, stroke, transform, opacity } = part;
  const line = stroke !== undefined;
  return (
    <path
      d={d}
      fill={line ? "none" : inks[ink]}
      stroke={line ? inks[ink] : undefined}
      strokeWidth={stroke}
      strokeLinecap={line ? "round" : undefined}
      strokeLinejoin={line ? "round" : undefined}
      transform={transform}
      opacity={opacity}
    />
  );
}

/** One of an instance's logos, or todou's own where there is none to draw. */
export function LogoPicture({
  logo,
  ...own
}: { logo: PlacedLogo | null } & OwnLogoProps) {
  const [broken, setBroken] = useState<string>();
  if (logo === null || logo.src === broken) return <OwnLogo {...own} />;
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
export function SiteLogo({
  masthead = false,
  coarse,
}: {
  masthead?: boolean;
  coarse?: LogoCut;
}) {
  const brand = useBranding();
  const { colorScheme } = useTheme();
  const { brandOnColor } = useSkinShell();
  if (masthead && brandOnColor) {
    return (
      <LogoPicture
        logo={brandLogoOnLuna(brand)}
        inks={LOGO_ON_LUNA}
        coarse={coarse}
      />
    );
  }
  const src = brandLogoOn(brand, colorScheme);
  return (
    <LogoPicture
      logo={src === null ? null : { src, as: "plain" }}
      inks={colorScheme === "dark" ? LOGO_ON_DARK : LOGO_ON_LIGHT}
      coarse={coarse}
    />
  );
}
