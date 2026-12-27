import { isImageFile } from "@orz/ui-content";
import { mailPartFile } from "@orz/ui-mail";

/**
 * A browser's own menu opens the address of an image, a link or a frame as a
 * page, and the page of an object URL is on todou's origin. So whatever draws
 * or links a file somebody else may have written does it from an address that
 * runs and loads nothing there, which is what this decides.
 */

type Named = { name: string; mime: string };

const SVG = "image/svg+xml";

/** What a browser saves, whatever is in it. */
export const SAVED = "application/octet-stream";

const PDF = "application/pdf";

/**
 * Types a browser draws by itself and never reads as markup, as it does any
 * that ends in `+xml`.
 */
const DRAWN = /^(?:image|audio|video)\/[\w.-]+$/;

/** The type to give an object URL of a file that says it is of `type`. */
export const inertType = (type: string): string =>
  type === PDF || DRAWN.test(type) ? type : SAVED;

export const retyped = (file: Blob, type: string): Blob =>
  file.slice(0, file.size, type);

export function isSvgFile({ name, mime }: Named): boolean {
  const type = (mime.split(";")[0] ?? "").trim().toLowerCase();
  return (
    type === SVG ||
    (!type.startsWith("image/") &&
      isImageFile({ name, mime }) &&
      /\.svg$/i.test(name))
  );
}

/** What stands for an SVG until it has been read: one clear pixel. */
export const BLANK_PICTURE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * The address to draw an SVG from, as a mail draws the ones in it; undefined
 * for a file that is no picture.
 */
export async function svgAddress(file: File): Promise<string | undefined> {
  const { url, revoke } = mailPartFile({
    name: file.name,
    mime: SVG,
    content: await file.arrayBuffer(),
  });
  // A `data:` URL. The object URLs made beside it, to save the file and to open
  // it in a tab, are not for a file not sent yet.
  revoke();
  return url;
}
