import { randomUUID } from "node:crypto";
import {
  BRAND_IMAGE_MAX_BYTES,
  BRAND_LOGO_SIDE,
  BRAND_LOGOS,
  BRAND_LUNA_DEFAULT,
  BRAND_OPENING_DEFAULT,
  BRAND_TOUCH_SIDE,
  type Branding,
  type BrandingUpdateInput,
  type BrandLogo,
  BrandLuna,
  BrandName,
  BrandOpening,
} from "@todou/shared";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { systemSettings } from "../db/system-schema.ts";
import {
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationFailedError,
} from "../errors.ts";
import { imageTypeOf } from "./external-image/sniff.ts";
import { measureImage } from "./image-dimensions.ts";
import type { BlobKey } from "./storage-admin.ts";

const NAME = "branding_name";
const LUNA = "branding_luna";
const OPENING = "branding_opening";
const logoSetting = (logo: BrandLogo) => `branding_${logo}`;

const StoredLogo = z.object({
  /** New with every upload, and in the logo's address: see `openBrandImage`. */
  version: z.string(),
  key: z.string(),
  touch_key: z.string().nullable(),
});
type StoredLogo = z.infer<typeof StoredLogo>;

type Stored = {
  name: string | null;
  luna: BrandLuna;
  opening: BrandOpening;
  logos: Record<BrandLogo, StoredLogo | null>;
};

/**
 * A setting of its own for each part, so two admins changing two parts at once
 * both keep theirs. Read every time, as `readProjectCreationSettings` is and
 * for its reason; a value that fails its schema was put there by hand, and is
 * reported rather than read as none.
 */
async function readStored(db: Db): Promise<Stored> {
  const rows = await db
    .select()
    .from(systemSettings)
    .where(
      inArray(systemSettings.key, [
        NAME,
        LUNA,
        OPENING,
        ...BRAND_LOGOS.map(logoSetting),
      ]),
    );
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const read = <T>(key: string, schema: z.ZodType<T>): T | null => {
    if (!values.has(key)) return null;
    const parsed = schema.safeParse(values.get(key));
    if (parsed.success) return parsed.data;
    throw new Error(
      `system_settings.${key} does not match its schema; set it again under /api/admin/branding`,
      { cause: parsed.error },
    );
  };
  return {
    name: read(NAME, BrandName),
    luna: read(LUNA, BrandLuna) ?? BRAND_LUNA_DEFAULT,
    opening: read(OPENING, BrandOpening) ?? BRAND_OPENING_DEFAULT,
    logos: {
      light: read(logoSetting("light"), StoredLogo),
      dark: read(logoSetting("dark"), StoredLogo),
      mono: read(logoSetting("mono"), StoredLogo),
    },
  };
}

const addressOf = (image: BrandImage, version: string) =>
  `/api/branding/${image}?v=${version}`;

function brandingOf({ name, luna, opening, logos }: Stored): Branding {
  const url = (logo: BrandLogo) => {
    const stored = logos[logo];
    return stored === null ? null : addressOf(logo, stored.version);
  };
  return {
    name,
    luna,
    opening,
    light: url("light"),
    dark: url("dark"),
    mono: url("mono"),
  };
}

export async function readBranding(db: Db): Promise<Branding> {
  return brandingOf(await readStored(db));
}

async function writeSetting(db: Db, key: string, value: unknown) {
  await db
    .insert(systemSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value } });
}

export async function updateBranding(
  db: Db,
  input: BrandingUpdateInput,
): Promise<Branding> {
  if (input.name === null) {
    await db.delete(systemSettings).where(eq(systemSettings.key, NAME));
  } else if (input.name !== undefined) {
    await writeSetting(db, NAME, input.name);
  }
  if (input.luna !== undefined) await writeSetting(db, LUNA, input.luna);
  if (input.opening !== undefined) {
    await writeSetting(db, OPENING, input.opening);
  }
  return readBranding(db);
}

/**
 * PNG and nothing else, by its bytes rather than by what the upload calls
 * itself: this server hands these out to anybody under its own address, and a
 * PNG is a picture and never a page. The web client draws whatever an admin
 * picked, an SVG included, into one before it sends it.
 */
async function pngOf(file: File, name: string, side: number) {
  if (file.size > BRAND_IMAGE_MAX_BYTES) {
    throw new PayloadTooLargeError(
      `${name} exceeds the ${BRAND_IMAGE_MAX_BYTES / 1024 / 1024} MB limit`,
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (imageTypeOf(Buffer.from(bytes.buffer)) !== "image/png") {
    throw new UnsupportedMediaTypeError(`${name} must be a PNG image`);
  }
  const size = measureImage(bytes);
  if (size?.width !== side || size.height !== side) {
    throw new ValidationFailedError(`${name} must be ${side} by ${side}`);
  }
  return bytes;
}

async function putBlob(ctx: AppContext, bytes: Uint8Array): Promise<string> {
  const uuid = randomUUID();
  const key = `branding/${uuid.slice(0, 2)}/${uuid.slice(2, 4)}/${uuid}`;
  await ctx.storage.put(key, bytes);
  return key;
}

/** Puts `next` in the logo's place, then deletes what stood there before. */
async function replaceLogo(
  ctx: AppContext,
  logo: BrandLogo,
  next: StoredLogo | null,
): Promise<void> {
  const setting = logoSetting(logo);
  const before = await ctx.router.system().transaction(async (tx) => {
    const rows = await tx
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, setting))
      .for("update");
    if (next === null) {
      await tx.delete(systemSettings).where(eq(systemSettings.key, setting));
    } else {
      await writeSetting(tx, setting, next);
    }
    return StoredLogo.safeParse(rows[0]?.value);
  });
  if (!before.success) return;
  await ctx.storage.delete(before.data.key);
  if (before.data.touch_key) await ctx.storage.delete(before.data.touch_key);
}

export async function setBrandLogo(
  ctx: AppContext,
  logo: BrandLogo,
  files: { image: File; touch?: File },
): Promise<Branding> {
  const image = await pngOf(files.image, "image", BRAND_LOGO_SIDE);
  let touch: Uint8Array | null = null;
  if (logo !== "mono") {
    if (files.touch === undefined) {
      throw new ValidationFailedError(`a ${logo} logo needs a touch part`);
    }
    touch = await pngOf(files.touch, "touch", BRAND_TOUCH_SIDE);
  }
  await replaceLogo(ctx, logo, {
    version: randomUUID().slice(0, 8),
    key: await putBlob(ctx, image),
    touch_key: touch === null ? null : await putBlob(ctx, touch),
  });
  return readBranding(ctx.router.system());
}

export async function deleteBrandLogo(
  ctx: AppContext,
  logo: BrandLogo,
): Promise<Branding> {
  await replaceLogo(ctx, logo, null);
  return readBranding(ctx.router.system());
}

export const BRAND_IMAGES = [...BRAND_LOGOS, "touch"] as const;
export type BrandImage = (typeof BRAND_IMAGES)[number];

/** The picture a phone's home screen takes: the light logo's, or the dark's. */
const touchLogo = (logos: Stored["logos"]) => logos.light ?? logos.dark;

/** What the web client's page says of the instance, `touch` included. */
export async function readShellBranding(
  db: Db,
): Promise<{ brand: Branding; touch: string | null }> {
  const stored = await readStored(db);
  const logo = touchLogo(stored.logos);
  return {
    brand: brandingOf(stored),
    touch: logo === null ? null : addressOf("touch", logo.version),
  };
}

/**
 * Where one of the pictures is kept; 404 while there is none. `current` says
 * whether `version` is this very picture's, which is what makes the answer
 * safe to keep: an open page may still ask for the one before it.
 */
export async function openBrandImage(
  db: Db,
  image: BrandImage,
  version: string | undefined,
): Promise<{ key: string; current: boolean }> {
  const { logos } = await readStored(db);
  const stored = image === "touch" ? touchLogo(logos) : logos[image];
  const key = image === "touch" ? stored?.touch_key : stored?.key;
  if (stored === null || !key) throw new NotFoundError("no such logo");
  return { key, current: stored.version === version };
}

export async function brandBlobKeys(db: Db): Promise<BlobKey[]> {
  const { logos } = await readStored(db);
  return BRAND_LOGOS.flatMap((logo) =>
    [logos[logo]?.key, logos[logo]?.touch_key].flatMap((key) =>
      key ? [{ key, origin: `branding:${logo}` }] : [],
    ),
  );
}
