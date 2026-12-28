import { GroupHeading } from "@orz/ui/components/group-heading";
import { Label } from "@orz/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import type { Branding, BrandOpening } from "@todou/shared";
import { LOGO_ON_LIGHT } from "@todou/shared/logo";
import { useId } from "react";
import potatoRunner from "@/assets/potato-runner.svg";
import { LogoPicture } from "@/components/shared/site-logo.tsx";
import { brandLogoOn } from "@/lib/branding.ts";

const OPENINGS: readonly { opening: BrandOpening; label: string }[] = [
  { opening: "potato", label: "Potato" },
  { opening: "logo", label: "Logo" },
  { opening: "none", label: "Nothing" },
];

/** What the instance's pages open with: the potato where its logo is gone. */
export function openingOf(brand: Branding): BrandOpening {
  return brand.opening === "logo" && brandLogoOn(brand, "light") === null
    ? "potato"
    : brand.opening;
}

/** What stands in the window until the scripts have drawn the app (T-1216). */
export function OpeningScreenField({
  brand,
  value,
  onChange,
}: {
  brand: Branding;
  value: BrandOpening;
  onChange: (next: BrandOpening) => void;
}) {
  const id = useId();
  const logo = brandLogoOn(brand, "light");
  return (
    <section aria-labelledby={id} className="todou-settings-group">
      <GroupHeading asChild>
        <h2 id={id}>Opening screen</h2>
      </GroupHeading>
      <RadioGroup
        aria-labelledby={id}
        className="todou-branding-ways flex w-fit max-w-full flex-wrap"
        value={value}
        onValueChange={(next) => {
          const picked = OPENINGS.find((one) => one.opening === next);
          if (picked !== undefined) onChange(picked.opening);
        }}
      >
        {OPENINGS.map(({ opening, label }) =>
          opening === "logo" && logo === null ? null : (
            <div
              key={opening}
              className="todou-branding-way grid justify-items-start"
            >
              <Label
                htmlFor={`${id}-${opening}`}
                aria-hidden
                className="todou-branding-ground todou-branding-ground--for-light grid place-items-center"
              >
                {opening === "potato" && (
                  <img
                    src={potatoRunner}
                    alt=""
                    className="todou-branding-potato"
                  />
                )}
                {opening === "logo" && logo !== null && (
                  <LogoPicture
                    logo={{ src: logo, as: "plain" }}
                    inks={LOGO_ON_LIGHT}
                  />
                )}
              </Label>
              <div className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${opening}`} value={opening} />
                <Label htmlFor={`${id}-${opening}`}>{label}</Label>
              </div>
            </div>
          ),
        )}
      </RadioGroup>
    </section>
  );
}
