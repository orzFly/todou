/**
 * Draws the file an instance admin picked for a logo into the PNGs the server
 * keeps (T-1203). An SVG is a page that can carry scripts, so no SVG leaves
 * the browser it was picked in: it goes through an `<img>` of no document,
 * which runs none and loads nothing from anywhere, and what is sent is pixels.
 *
 * The browser's part is behind a codec, as in `avatar-resize.ts` and for its
 * reason.
 */

import {
  BRAND_IMAGE_MAX_BYTES,
  BRAND_LOGO_SIDE,
  BRAND_TOUCH_SIDE,
  type BrandLogo,
} from "@todou/shared";

const SVG = "image/svg+xml";

/** A single colour is a shape, and a photograph has none. */
export const brandLogoTypes = (logo: BrandLogo): readonly string[] =>
  logo === "mono" ? [SVG] : ["image/png", "image/jpeg", "image/webp", SVG];

/**
 * What a home screen's picture stands on. iOS fills what is see-through with
 * black, so the ground is drawn; it is the one its logo was made for.
 */
const behindTouch = (logo: BrandLogo) =>
  logo === "dark" ? "#0e0e10" : "#ffffff";

const TOUCH_MARGIN = 20;

export type Picture = {
  readonly width: number;
  readonly height: number;
  readonly source: CanvasImageSource;
  close(): void;
};

export type Sheet = {
  side: number;
  /** Where on it the picture goes. */
  at: { x: number; y: number; width: number; height: number };
  /** Left out: see-through. */
  ground?: string;
};

export type BrandCodec = {
  decode(file: File): Promise<Picture>;
  /** Null when the browser gives no PNG back. */
  draw(picture: Picture, sheet: Sheet): Promise<Blob | null>;
};

/**
 * The size an SVG is drawn at, written into it: Firefox draws nothing of one
 * that names no size of its own. Null for what is no SVG, or has no measure
 * in it at all.
 */
export function sizedSvg(
  text: string,
  box: number,
): { text: string; width: number; height: number } | null {
  const root = new DOMParser().parseFromString(text, SVG).documentElement;
  if (root.localName !== "svg") return null;
  const length = (name: string) => {
    const value = root.getAttribute(name) ?? "";
    return /^\s*[\d.]+(px)?\s*$/.test(value) ? Number.parseFloat(value) : 0;
  };
  const view = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [width, height] =
    view.length === 4 && view[2] > 0 && view[3] > 0
      ? [view[2], view[3]]
      : [length("width"), length("height")];
  if (!(width > 0 && height > 0)) return null;
  if (view.length !== 4) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  // Up as well as down: it is lines, and sharp at any size.
  const scale = box / Math.max(width, height);
  const size = { width: width * scale, height: height * scale };
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  return { text: new XMLSerializer().serializeToString(root), ...size };
}

const browserCodec: BrandCodec = {
  async decode(file) {
    if (file.type !== SVG) {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        width: bitmap.width,
        height: bitmap.height,
        source: bitmap,
        close: () => bitmap.close(),
      };
    }
    const svg = sizedSvg(await file.text(), BRAND_LOGO_SIDE);
    if (svg === null) throw new Error("not an SVG with a size");
    const url = URL.createObjectURL(new Blob([svg.text], { type: SVG }));
    const close = () => URL.revokeObjectURL(url);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return { width: svg.width, height: svg.height, source: image, close };
    } catch (error) {
      close();
      throw error;
    }
  },
  async draw(picture, { side, at, ground }) {
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const context = canvas.getContext("2d");
    if (context === null) return null;
    if (ground !== undefined) {
      context.fillStyle = ground;
      context.fillRect(0, 0, side, side);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(picture.source, at.x, at.y, at.width, at.height);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  },
};

/**
 * The whole picture in the middle of a square, `margin` clear on each side.
 * A small one is drawn larger: each place gives the square one size, and a
 * logo kept small in it would be a dot there.
 */
function centred(picture: Picture, side: number, margin = 0): Sheet["at"] {
  const scale = (side - 2 * margin) / Math.max(picture.width, picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return { x: (side - width) / 2, y: (side - height) / 2, width, height };
}

export type DrawnLogo =
  | { kind: "drawn"; image: File; touch?: File }
  | { kind: "wrong-type" }
  | { kind: "undecodable" }
  | { kind: "too-large" };

export async function drawBrandLogo(
  logo: BrandLogo,
  file: File,
  codec: BrandCodec = browserCodec,
): Promise<DrawnLogo> {
  if (!brandLogoTypes(logo).includes(file.type)) return { kind: "wrong-type" };
  let picture: Picture | undefined;
  try {
    picture = await codec.decode(file);
    if (picture.width < 1 || picture.height < 1) return { kind: "undecodable" };
    const image = await codec.draw(picture, {
      side: BRAND_LOGO_SIDE,
      at: centred(picture, BRAND_LOGO_SIDE),
    });
    if (image === null) return { kind: "undecodable" };
    const touch =
      logo === "mono"
        ? undefined
        : await codec.draw(picture, {
            side: BRAND_TOUCH_SIDE,
            at: centred(picture, BRAND_TOUCH_SIDE, TOUCH_MARGIN),
            ground: behindTouch(logo),
          });
    if (touch === null) return { kind: "undecodable" };
    if (Math.max(image.size, touch?.size ?? 0) > BRAND_IMAGE_MAX_BYTES) {
      return { kind: "too-large" };
    }
    return {
      kind: "drawn",
      image: pngFile(image, "image"),
      touch: touch && pngFile(touch, "touch"),
    };
  } catch {
    // A canvas an SVG has tainted throws here too.
    return { kind: "undecodable" };
  } finally {
    picture?.close();
  }
}

const pngFile = (blob: Blob, name: string) =>
  new File([blob], `${name}.png`, { type: "image/png" });
