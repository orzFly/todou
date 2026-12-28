import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { Field } from "@orz/ui/components/field";
import { FileDrop, FileDropTrigger } from "@orz/ui/components/file-drop";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  BRAND_NAME_MAX,
  type Branding,
  type BrandingUpdateInput,
  type BrandLogo,
  type BrandLuna,
  type BrandOpening,
} from "@todou/shared";
import {
  LOGO_20,
  LOGO_ON_DARK,
  LOGO_ON_LIGHT,
  LOGO_ON_LUNA,
  type LogoInks,
} from "@todou/shared/logo";
import { clsx } from "clsx";
import { Trash2Icon, UploadIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { adminBrandingQuery, api } from "@/api/queries.ts";
import {
  OpeningScreenField,
  openingOf,
} from "@/components/admin/opening-screen-field.tsx";
import { FORM_WIDTH } from "@/components/settings-layout.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { LogoPicture } from "@/components/shared/site-logo.tsx";
import { brandLogoTypes, drawBrandLogo } from "@/lib/brand-image.ts";
import {
  brandLogoOn,
  brandLogoOnLuna,
  type PlacedLogo,
  SITE_NAME,
  setBranding,
} from "@/lib/branding.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

type LogoKind = {
  logo: BrandLogo;
  label: string;
  /** It in a sentence. */
  noun: string;
  /** The class of what it stands on here. */
  ground: string;
  /** todou's own on that ground. */
  own: LogoInks;
};

const LOGOS: readonly LogoKind[] = [
  {
    logo: "light",
    label: "Light",
    noun: "light logo",
    ground: "todou-branding-ground--for-light",
    own: LOGO_ON_LIGHT,
  },
  {
    logo: "dark",
    label: "Dark",
    noun: "dark logo",
    ground: "todou-branding-ground--for-dark",
    own: LOGO_ON_DARK,
  },
  {
    logo: "mono",
    label: "Single color",
    noun: "single-color logo",
    ground: "todou-branding-ground--for-mono",
    own: LOGO_ON_LUNA,
  },
];

const ON_LUNA: readonly { luna: BrandLuna; label: string }[] = [
  { luna: "light", label: "Light" },
  { luna: "light-on-white", label: "Light, on white" },
  { luna: "dark", label: "Dark" },
  { luna: "mono", label: "Single color" },
];

/** What a way of standing on Luna Desk needs to be there. */
function hasLogoFor(brand: Branding, luna: BrandLuna): boolean {
  return luna === "light-on-white"
    ? brandLogoOn(brand, "light") !== null
    : brand[luna] !== null;
}

/** What the logo's ground will show: the other one where this is not there. */
function placedOn(brand: Branding, logo: BrandLogo): PlacedLogo | null {
  if (logo === "mono") {
    return brand.mono === null ? null : { src: brand.mono, as: "tint" };
  }
  const src = brandLogoOn(brand, logo);
  return src === null ? null : { src, as: "plain" };
}

/** What the instance is called and drawn as (T-1203). */
export function AdminBrandingPage() {
  const brand = useSuspenseQuery(adminBrandingQuery).data;
  const queryClient = useQueryClient();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [lunaDraft, setLunaDraft] = useState<BrandLuna | null>(null);
  const [openingDraft, setOpeningDraft] = useState<BrandOpening | null>(null);

  // null = untouched: the field shows what is stored until it is edited.
  const name = nameDraft ?? brand.name ?? "";
  const stored = hasLogoFor(brand, brand.luna) ? brand.luna : "light-on-white";
  const luna =
    lunaDraft !== null && hasLogoFor(brand, lunaDraft) ? lunaDraft : stored;

  const storedOpening = openingOf(brand);
  const opening =
    openingDraft === null
      ? storedOpening
      : openingOf({ ...brand, opening: openingDraft });

  const changes: BrandingUpdateInput = {};
  if (name.trim() !== (brand.name ?? "")) changes.name = name.trim() || null;
  if (luna !== stored) changes.luna = luna;
  if (opening !== storedOpening) changes.opening = opening;
  const dirty = Object.keys(changes).length > 0;
  useDirtySource(() => dirty);

  /** Here and in this tab at once; the server writes it into the next page. */
  const show = (next: Branding) => {
    queryClient.setQueryData(adminBrandingQuery.queryKey, next);
    setBranding(next);
  };

  const nameSaved = useAnsweredSave(
    () => nameDraft,
    () => setNameDraft(null),
  );
  const refused = useRefusedSave({ fields: ["name"] });
  const save = useMutation({
    mutationFn: (vars: {
      changes: BrandingUpdateInput;
      nameDraft: string | null;
    }) => api.updateBranding(vars.changes),
    onMutate: refused.sending,
    onSuccess: (saved, vars) => {
      show(saved);
      if (vars.nameDraft !== null) nameSaved(vars.nameDraft);
      if (vars.changes.luna !== undefined) {
        setLunaDraft((now) => (now === vars.changes.luna ? null : now));
      }
      if (vars.changes.opening !== undefined) {
        setOpeningDraft((now) => (now === vars.changes.opening ? null : now));
      }
      toast.success("Branding updated");
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't save the branding", error),
  });

  const anyLogo = LOGOS.some(({ logo }) => brand[logo] !== null);
  const lunaId = useId();

  return (
    <>
      <PageHead title="Branding" />
      <form
        className={clsx("space-y-8", FORM_WIDTH)}
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !save.isPending) save.mutate({ changes, nameDraft });
        }}
      >
        <Field label="Name" error={refused.error("name")}>
          <Input
            ref={refused.box("name")}
            value={name}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder={SITE_NAME}
            maxLength={BRAND_NAME_MAX}
            autoComplete="off"
          />
        </Field>
        <section
          aria-labelledby={`${lunaId}-logo`}
          className="todou-settings-group"
        >
          <GroupHeading asChild>
            <h2 id={`${lunaId}-logo`}>Logo</h2>
          </GroupHeading>
          <div className="grid gap-3">
            {LOGOS.map((row) => (
              <LogoRow key={row.logo} {...row} brand={brand} onChanged={show} />
            ))}
          </div>
        </section>
        {anyLogo && (
          <section aria-labelledby={lunaId} className="todou-settings-group">
            <GroupHeading asChild>
              <h2 id={lunaId}>On Luna Desk</h2>
            </GroupHeading>
            <RadioGroup
              aria-labelledby={lunaId}
              className="todou-branding-ways grid w-fit max-w-full sm:grid-cols-2"
              value={luna}
              onValueChange={(next) => {
                const way = ON_LUNA.find((one) => one.luna === next);
                if (way !== undefined) setLunaDraft(way.luna);
              }}
            >
              {ON_LUNA.map((way) => (
                <LunaWay
                  key={way.luna}
                  {...way}
                  brand={brand}
                  name={name.trim() || SITE_NAME}
                />
              ))}
            </RadioGroup>
          </section>
        )}
        <OpeningScreenField
          brand={brand}
          value={opening}
          onChange={setOpeningDraft}
        />
        {refused.failures}
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          Save
        </Button>
      </form>
    </>
  );
}

/** One way, drawn as Luna Desk draws it, whatever theme this page is in. */
function LunaWay({
  luna,
  label,
  brand,
  name,
}: {
  luna: BrandLuna;
  label: string;
  brand: Branding;
  name: string;
}) {
  const id = useId();
  const there = hasLogoFor(brand, luna);
  return (
    <div className="todou-branding-way grid min-w-0 justify-items-start">
      <Label
        htmlFor={id}
        aria-hidden
        className={clsx(
          "todou-branding-block flex max-w-full items-center",
          !there && "todou-branding-block--missing",
        )}
      >
        <LogoPicture
          logo={there ? brandLogoOnLuna({ ...brand, luna }) : null}
          inks={LOGO_ON_LUNA}
          coarse={LOGO_20}
        />
        <span className="todou-branding-block-name min-w-0 truncate">
          {name}
        </span>
      </Label>
      <div className="flex items-center gap-2">
        <RadioGroupItem id={id} value={luna} disabled={!there} />
        <Label htmlFor={id}>{label}</Label>
      </div>
    </div>
  );
}

function LogoRow({
  logo,
  label,
  noun,
  ground,
  own,
  brand,
  onChanged,
}: LogoKind & {
  brand: Branding;
  onChanged: (next: Branding) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const types = brandLogoTypes(logo);
  const wrongType = () =>
    toastFailure(
      "Couldn't use that file",
      logo === "mono"
        ? "Must be an SVG image."
        : "Must be a PNG, JPEG, WebP, or SVG image.",
    );

  const put = useMutation({
    mutationFn: async (file: File) => {
      const drawn = await drawBrandLogo(logo, file);
      if (drawn.kind !== "drawn") return drawn.kind;
      onChanged(await api.putBrandLogo(logo, drawn));
      return null;
    },
    onSuccess: (problem) => {
      if (problem === "wrong-type") wrongType();
      if (problem === "undecodable") toastFailure("Couldn't read that image");
      if (problem === "too-large") {
        toastFailure("Couldn't get this under the 1 MB limit");
      }
    },
    onError: (error) => toastFailure(`Couldn't upload the ${noun}`, error),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteBrandLogo(logo),
    onSuccess: onChanged,
    onError: (error) => toastFailure(`Couldn't remove the ${noun}`, error),
    onSettled: () => setConfirming(false),
  });
  const busy = put.isPending || remove.isPending;
  const placed = placedOn(brand, logo);

  return (
    <>
      <FileDrop
        aria-label={noun}
        accept={types.join(",")}
        onFile={(file) => put.mutate(file)}
        onReject={wrongType}
        disabled={busy}
        className="todou-branding-logo flex flex-wrap items-center"
      >
        <span
          aria-hidden
          className={clsx(
            "todou-branding-ground grid shrink-0 place-items-center",
            ground,
          )}
        >
          {(placed !== null || logo !== "mono") && (
            <LogoPicture logo={placed} inks={own} />
          )}
        </span>
        <span className="todou-branding-label w-28">{label}</span>
        <span className="flex gap-2">
          <FileDropTrigger size="sm">
            <UploadIcon /> Upload…<span className="sr-only"> {noun}</span>
          </FileDropTrigger>
          {brand[logo] !== null && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              <Trash2Icon /> Remove…<span className="sr-only"> {noun}</span>
            </Button>
          )}
        </span>
      </FileDrop>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove the ${noun}?`}
        description="The image is erased and cannot be brought back."
        confirmLabel="Remove"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}
