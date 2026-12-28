import { BRAND_IMAGE_MAX_BYTES } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  type BrandCodec,
  drawBrandLogo,
  type Sheet,
  sizedSvg,
} from "../src/lib/brand-image.ts";

const svg = (attributes: string, body = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;

const file = (type: string) => new File(["x"], "logo", { type });

/** Stands in for the canvas, which happy-dom has none of. */
function codecOf(
  width: number,
  height: number,
  { bytes = 10, fails = false }: { bytes?: number; fails?: boolean } = {},
) {
  const seen = { sheets: [] as Sheet[], closed: 0 };
  const codec: BrandCodec = {
    decode: async () => ({
      width,
      height,
      source: {} as CanvasImageSource,
      close: () => {
        seen.closed++;
      },
    }),
    draw: async (_picture, sheet) => {
      if (fails) throw new DOMException("tainted", "SecurityError");
      seen.sheets.push(sheet);
      const blob = new Blob([], { type: "image/png" });
      Object.defineProperty(blob, "size", { value: bytes });
      return blob;
    },
  };
  return { codec, seen };
}

describe("drawBrandLogo", () => {
  it("draws a wide logo whole, in the middle, for the page and a home screen", async () => {
    const { codec, seen } = codecOf(512, 256);
    const drawn = await drawBrandLogo("light", file("image/png"), codec);
    expect(drawn.kind).toBe("drawn");
    expect(seen.sheets).toEqual([
      { side: 256, at: { x: 0, y: 64, width: 256, height: 128 } },
      {
        side: 180,
        at: { x: 20, y: 55, width: 140, height: 70 },
        ground: "#ffffff",
      },
    ]);
    expect(seen.closed).toBe(1);
  });

  it("gives a dark logo's home screen a dark ground", async () => {
    const { codec, seen } = codecOf(64, 64);
    await drawBrandLogo("dark", file("image/svg+xml"), codec);
    // Drawn up to the square's edge, small as it came.
    expect(seen.sheets[0]?.at).toEqual({ x: 0, y: 0, width: 256, height: 256 });
    expect(seen.sheets[0]?.ground).toBeUndefined();
    expect(seen.sheets[1]?.ground).toBe("#0e0e10");
  });

  it("draws a single-colour logo for the page alone", async () => {
    const { codec, seen } = codecOf(64, 64);
    const drawn = await drawBrandLogo("mono", file("image/svg+xml"), codec);
    expect(seen.sheets).toHaveLength(1);
    expect(drawn).toMatchObject({ kind: "drawn", touch: undefined });
  });

  it("takes a single-colour logo from an SVG only, and no GIF for any", async () => {
    const { codec } = codecOf(64, 64);
    for (const [logo, type] of [
      ["mono", "image/png"],
      ["light", "image/gif"],
      ["dark", "text/html"],
    ] as const) {
      const drawn = await drawBrandLogo(logo, file(type), codec);
      expect(drawn.kind, `${logo} ${type}`).toBe("wrong-type");
    }
  });

  it("says so when the browser cannot draw it, and lets go of it", async () => {
    const { codec, seen } = codecOf(64, 64, { fails: true });
    const drawn = await drawBrandLogo("light", file("image/svg+xml"), codec);
    expect(drawn.kind).toBe("undecodable");
    expect(seen.closed).toBe(1);
  });

  it("sends nothing the server would refuse for its size", async () => {
    const { codec } = codecOf(64, 64, { bytes: BRAND_IMAGE_MAX_BYTES + 1 });
    const drawn = await drawBrandLogo("light", file("image/png"), codec);
    expect(drawn.kind).toBe("too-large");
  });
});

describe("sizedSvg", () => {
  it("writes in the size an SVG leaves out", () => {
    const sized = sizedSvg(svg('viewBox="0 0 24 12"'), 256);
    expect(sized).toMatchObject({ width: 256, height: 128 });
    expect(sized?.text).toMatch(/width="256"/);
    expect(sized?.text).toMatch(/height="128"/);
  });

  it("goes by the view box before the size, and replaces that", () => {
    const sized = sizedSvg(
      svg('width="100%" height="2em" viewBox="0,0,10,20"'),
      256,
    );
    expect(sized).toMatchObject({ width: 128, height: 256 });
    expect(sized?.text).not.toContain("100%");
  });

  it("makes a view box of the size where there is only that", () => {
    const sized = sizedSvg(svg('width="32px" height="16"'), 256);
    expect(sized).toMatchObject({ width: 256, height: 128 });
    expect(sized?.text).toContain('viewBox="0 0 32 16"');
  });

  it("knows what it cannot draw", () => {
    expect(sizedSvg(svg(""), 256)).toBeNull();
    expect(sizedSvg(svg('viewBox="0 0 0 0"'), 256)).toBeNull();
    expect(sizedSvg("<p xmlns='http://www.w3.org/1999/xhtml'/>", 256)).toBe(
      null,
    );
  });
});
