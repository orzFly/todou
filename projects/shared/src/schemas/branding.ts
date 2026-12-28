import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";

export const BRAND_NAME_MAX = 40;

/** Side of a stored logo: enough for the sign-in page on a phone's screen. */
export const BRAND_LOGO_SIDE = 256;

/** Side of the picture a phone puts on its home screen. */
export const BRAND_TOUCH_SIDE = 180;

export const BRAND_IMAGE_MAX_BYTES = 1024 * 1024;

/** The three logos an instance may have; `mono` is drawn in the text's colour. */
export const BRAND_LOGOS = ["light", "dark", "mono"] as const;
export type BrandLogo = (typeof BRAND_LOGOS)[number];

/** What stands on Luna Desk's green block beside the instance's name. */
export const BrandLuna = lazySchema(() =>
  z.enum(["light", "light-on-white", "dark", "mono"]),
);
export type BrandLuna = z.infer<typeof BrandLuna>;

export const BRAND_LUNA_DEFAULT: BrandLuna = "light-on-white";

/** What stands in the window until the web client has drawn itself (T-1216). */
export const BrandOpening = lazySchema(() =>
  z.enum(["potato", "logo", "none"]),
);
export type BrandOpening = z.infer<typeof BrandOpening>;

export const BRAND_OPENING_DEFAULT: BrandOpening = "potato";

/** One line, with something to see in it. */
export const BrandName = lazySchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(BRAND_NAME_MAX)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, "must be one line of text"),
);

/**
 * The instance's own name and logos, each null where an instance admin has set
 * none. A logo is an address on this server that changes with the picture.
 */
export const Branding = lazySchema(() =>
  z.object({
    name: z.string().nullable(),
    luna: BrandLuna,
    opening: BrandOpening,
    light: z.string().nullable(),
    dark: z.string().nullable(),
    mono: z.string().nullable(),
  }),
);
export type Branding = z.infer<typeof Branding>;

export const BrandingUpdateInput = lazySchema(() =>
  z.strictObject({
    name: BrandName.nullable().optional(),
    luna: BrandLuna.optional(),
    opening: BrandOpening.optional(),
  }),
);
export type BrandingUpdateInput = z.infer<typeof BrandingUpdateInput>;
