import { crc32 } from "node:zlib";

/**
 * Real 40×24 images, one per format, encoded by ffmpeg — except the GIF, a
 * one-pixel frame on a 40×24 screen, because ffmpeg writes a full palette.
 */
const b64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

export const PNG = b64(
  "iVBORw0KGgoAAAANSUhEUgAAACgAAAAYCAIAAAAH5iiXAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAJklEQVR4nO3NsQkAAAgDsF6ur/cMQQLZk8zeEIvFYrFYLBaL/8QFm1S07nWO9bQAAAAASUVORK5CYII=",
);
export const JPEG = b64(
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMQD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAGAAoAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AmQFZn4AAAAAAAAAD/9k=",
);
export const GIF = b64(
  "R0lGODlhKAAYAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
);
export const WEBP = b64(
  "UklGRkQAAABXRUJQVlA4IDgAAAAwAwCdASooABgAPpFGnkslo6KhpWgAsBIJZwB2AABX74bgAP7sJl/60LQgc//+Ur+fPyD4ZAAAAAA==",
);
export const AVIF = b64(
  "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAcAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAoAAAAGAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAkbWRhdAoGGBUnu2AQMhIYAAAAUAAAAAs8+DhF2moMBeA=",
);

export const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"/>',
);

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.byteLength);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG that declares a size, whatever its pixels hold. */
export function pngDeclaring(
  width: number,
  height: number,
): Uint8Array<ArrayBuffer> {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return new Uint8Array(
    Buffer.concat([
      PNG.subarray(0, 8),
      chunk("IHDR", header),
      PNG.subarray(33),
    ]),
  );
}

/** `JPEG` with an EXIF block that carries only an orientation. */
export function jpegTurned(orientation: number): Uint8Array<ArrayBuffer> {
  const exif = Buffer.from(
    "457869660000" + // "Exif\0\0"
      "4d4d002a00000008" + // big-endian TIFF, first directory at 8
      "0001" +
      "011200030000000100000000" + // tag 274, SHORT, one value
      "00000000",
    "hex",
  );
  exif.writeUInt16BE(orientation, 24);
  const head = Buffer.from([0xff, 0xe1, 0, exif.byteLength + 2]);
  return new Uint8Array(
    Buffer.concat([JPEG.subarray(0, 2), head, exif, JPEG.subarray(2)]),
  );
}
