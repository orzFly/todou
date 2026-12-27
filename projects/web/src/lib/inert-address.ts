import { isImageFile } from "@orz/ui-content";
import { mailPartFile } from "@orz/ui-mail";
import { htmlText } from "@/lib/staged-preview.ts";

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

/** What a browser takes an SVG image's own size and shape from. */
const SIZING = [
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "font-size",
];

/** One clear pixel. */
const BLANK = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** What stands for an SVG until it has been read. */
export const BLANK_PICTURE = `data:image/gif;base64,${BLANK}`;

/** The same, as a file. */
export const blankPicture = (name: string): File =>
  new File([Uint8Array.from(atob(BLANK), (c) => c.charCodeAt(0))], name, {
    type: "image/gif",
  });

/**
 * Whether this browser draws the picture at `url`. They differ over an SVG that
 * is not in UTF-8.
 */
function draws(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

/**
 * An SVG of todou's, as large as the one in `file` and with nothing in it but
 * that one for a background; null for a file this browser draws nothing of. As
 * a page of its own it runs and loads nothing, since the other is still an
 * image there. An animated one stands still. The second background keeps
 * Firefox's menu from offering to open the first by itself.
 */
async function svgPage(file: Blob): Promise<string | null> {
  const held = await dataUrl(retyped(file, SVG));
  if (!(await draws(held))) return null;
  const { documentElement: sent } = new DOMParser().parseFromString(
    await htmlText(file, "utf-8"),
    SVG,
  );
  const own = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const name of SIZING) {
    const value = sent.getAttribute(name);
    if (value !== null) own.setAttribute(name, value);
  }
  own.setAttribute(
    "style",
    `background:url(${held}) 0 0/100% 100% no-repeat,url(${BLANK_PICTURE})`,
  );
  return new XMLSerializer().serializeToString(own);
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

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

/**
 * An SVG as a file to hand to what makes an object URL of its own from it: the
 * page of that one is todou's, but `svgPage` runs nothing there.
 */
export async function svgPicture(file: File): Promise<File> {
  const page = await svgPage(file);
  return new File([page ?? ""], file.name, {
    type: page === null ? SAVED : SVG,
  });
}
