import { disableTypes, imageSize, types } from "image-size";
import type { StorageBackend } from "../storage/types.ts";

export type Dimensions = { width: number; height: number };

/** How much of a file is read to find its size. */
export const HEAD_BYTES = 256 * 1024;

/**
 * Both brands of AVIF: `avis` is an animated one. `image-size` reads every
 * other HEIF brand with the same parser, and browsers draw none of them.
 */
const ACCEPTED = new Set(["png", "jpg", "gif", "webp", "avif", "avis"]);
const PARSERS = new Set(["png", "jpg", "gif", "webp", "heif"]);

// The bytes are whatever somebody uploaded, so no parser runs that no
// accepted format needs. The setting is global to the library, and this is
// its only caller.
disableTypes(types.filter((type) => !PARSERS.has(type)));

/** The header is the uploader's to write, and the columns are `integer`. */
const MAX_SIDE = 65_535;

/**
 * The size a browser draws the image at, read from the start of the file;
 * null for anything that does not say. Never throws: an upload must not fail
 * over a picture nobody can measure.
 */
export function measureImage(head: Uint8Array): Dimensions | null {
  let size: ReturnType<typeof imageSize>;
  try {
    size = imageSize(head);
  } catch {
    return null;
  }
  if (!ACCEPTED.has(size.type ?? "")) return null;
  if (!isSide(size.width) || !isSide(size.height)) return null;
  // Orientations 5 to 8 lie on their side, and the browser turns them up.
  const { orientation = 1 } = size;
  return orientation >= 5 && orientation <= 8
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

function isSide(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_SIDE;
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|avif|svg)$/i;

/**
 * Whether the web client would draw this file as an image: the rule of
 * `isImageFile` in `@orz/ui-content`, which the server cannot import.
 */
export function mayBeImage(contentType: string, filename: string): boolean {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("image/")) return true;
  const generic = type === "" || type === "application/octet-stream";
  return generic && IMAGE_EXTENSION.test(filename);
}

/** Measure a stored object; rejects as `getStream` does when it cannot. */
export async function measureStored(
  storage: StorageBackend,
  key: string,
  size: number,
): Promise<Dimensions | null> {
  // An empty object has no first byte for a range to start at.
  if (size === 0) return null;
  const { stream } = await storage.getStream(key, {
    start: 0,
    end: Math.min(size, HEAD_BYTES) - 1,
  });
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return measureImage(Buffer.concat(chunks));
}
