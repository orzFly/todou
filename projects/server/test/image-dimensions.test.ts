import { describe, expect, it } from "vitest";
import { mayBeImage, measureImage } from "../src/services/image-dimensions.ts";
import {
  AVIF,
  GIF,
  JPEG,
  jpegTurned,
  PNG,
  pngDeclaring,
  SVG,
  WEBP,
} from "./image-fixtures.ts";

const text = (value: string) => new TextEncoder().encode(value);

describe("measureImage", () => {
  it.each([
    ["png", PNG],
    ["jpeg", JPEG],
    ["gif", GIF],
    ["webp", WEBP],
    ["avif", AVIF],
  ])("reads a %s", (_name, bytes) => {
    expect(measureImage(bytes)).toEqual({ width: 40, height: 24 });
  });

  it("reads an animated avif, whose brand is avis", () => {
    const animated = AVIF.slice();
    animated.set(text("avis"), 8);
    expect(measureImage(animated)).toEqual({ width: 40, height: 24 });
  });

  it.each([1, 2, 3, 4, 0, 9])("keeps orientation %i as it lies", (value) => {
    expect(measureImage(jpegTurned(value))).toEqual({ width: 40, height: 24 });
  });

  it.each([5, 6, 7, 8])("swaps the sides for orientation %i", (value) => {
    expect(measureImage(jpegTurned(value))).toEqual({ width: 24, height: 40 });
  });

  it.each([
    ["an svg", SVG],
    ["a png cut off inside its header", PNG.subarray(0, 20)],
    ["an empty file", new Uint8Array()],
    ["plain text", text("not a picture")],
    ["a png with no width", pngDeclaring(0, 24)],
    ["a png wider than the column holds", pngDeclaring(4_294_967_295, 24)],
    ["a png one past the longest side", pngDeclaring(40, 65_536)],
  ])("has no size for %s", (_name, bytes) => {
    expect(measureImage(bytes)).toBeNull();
  });

  it("takes the longest side there is", () => {
    expect(measureImage(pngDeclaring(65_535, 1))).toEqual({
      width: 65_535,
      height: 1,
    });
  });

  it("has no size for an image in a format it does not accept", () => {
    const bmp = Buffer.alloc(54);
    bmp.write("BM");
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(40, 18);
    bmp.writeInt32LE(24, 22);
    expect(measureImage(bmp)).toBeNull();

    const heic = AVIF.slice();
    heic.set(text("heic"), 8);
    expect(measureImage(heic)).toBeNull();
  });
});

describe("mayBeImage", () => {
  it.each([
    ["image/png", "shot.bin", true],
    ["IMAGE/PNG; charset=binary", "shot", true],
    ["image/svg+xml", "logo.svg", true],
    ["application/octet-stream", "shot.PNG", true],
    ["application/octet-stream", "shot.jpeg", true],
    ["", "shot.avif", true],
    ["application/octet-stream", "notes.txt", false],
    ["application/octet-stream", "shot.png.zip", false],
    ["text/plain", "shot.png", false],
    ["video/mp4", "clip.gif", false],
  ])("%s named %s: %s", (type, name, expected) => {
    expect(mayBeImage(type, name)).toBe(expected);
  });
});
