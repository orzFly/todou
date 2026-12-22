import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppContext } from "../../bootstrap.ts";
import { signingWindow } from "../../http/presign-window.ts";
import { systemSecret } from "../system-secret.ts";

/**
 * Addresses on the image proxy (T-1021):
 * `<origin>/<signature>/<expiry>/<address>/<name>`, after GitHub's camo. A
 * valid signature is all it takes to have the image fetched, so one is made
 * only for an address the reader was shown in a text (`mentionsIn`,
 * `imageAddresses`). The name is there for people and is not signed.
 */

const KEY_SETTING = "external_image_key";
const SIGNATURE_LENGTH = 43;

/** Over the address as spelled in the path: base64url has spare bits. */
function signature(key: Buffer, expires: string, address: string): string {
  return createHmac("sha256", key)
    .update(`external-image\0${expires}\0${address}`)
    .digest("base64url");
}

/** The image's own file name, or one that says as much as an address does. */
function nameOf(url: URL): string {
  const last = url.pathname.split("/").at(-1) ?? "";
  // Already encoded; cut where it cannot split an escape.
  return last.length === 0 || last.length > 100 ? "image" : last;
}

export type ImageSigner = {
  expiresAt: Date;
  sign(href: string): string;
};

/** Signs for the current window, dated as `storage.s3`'s links are. */
export async function imageSigner(
  ctx: AppContext,
  now = Date.now(),
): Promise<ImageSigner | null> {
  const { origin, presign_align_seconds, presign_expiry_seconds } =
    ctx.config.external_content.image_proxy;
  if (origin === undefined) return null;
  const key = await systemSecret(ctx, KEY_SETTING);
  const from =
    signingWindow(presign_align_seconds, now)?.start ?? Math.floor(now / 1000);
  const expires = String(from + presign_expiry_seconds);
  return {
    expiresAt: new Date(Number(expires) * 1000),
    sign: (href) => {
      const address = Buffer.from(href).toString("base64url");
      const mac = signature(key, expires, address);
      return `${origin}/${mac}/${expires}/${address}/${nameOf(new URL(href))}`;
    },
  };
}

export type SignedAddress =
  /** Not one of these addresses at all. */
  { kind: "none" } | { kind: "refused" } | { kind: "image"; url: URL };

/** What a path on the proxy asks for, once its signature is checked. */
export async function readSignedPath(
  ctx: AppContext,
  pathname: string,
  now = Date.now(),
): Promise<SignedAddress> {
  const [lead, mac, expires, address, name, ...rest] = pathname.split("/");
  if (
    lead !== "" ||
    mac?.length !== SIGNATURE_LENGTH ||
    expires === undefined ||
    address === undefined ||
    name === undefined ||
    rest.length > 0
  ) {
    return { kind: "none" };
  }
  const key = await systemSecret(ctx, KEY_SETTING);
  const given = Buffer.from(mac);
  const expected = Buffer.from(signature(key, expires, address));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { kind: "refused" };
  }
  if (Number(expires) * 1000 <= now) return { kind: "refused" };
  return {
    kind: "image",
    url: new URL(Buffer.from(address, "base64url").toString()),
  };
}
