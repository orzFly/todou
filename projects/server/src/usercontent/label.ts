import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppContext } from "../bootstrap.ts";
import { systemSecret } from "../services/system-secret.ts";

/**
 * A card's subdomain on the user content site (T-873):
 * `<slug>-<number>-<project id>d<signature>`, e.g. `parasol-873-2d27dafdsgdxzv`.
 *
 * A file the reader opened the network for runs on a second one, with `x` in
 * place of the `d` (T-1021): on one origin the card's pages can read each
 * other, so letting one out would let them all out. The letter is signed with
 * the rest, so a page cannot respell its own host into the other.
 *
 * The signature is what keeps the card's address unguessable: without the
 * key nobody can spell the host a card's files are served from, so an
 * outsider cannot walk project ids and numbers against the site. The slug is
 * only for people to read and is not signed, so a renamed project's old
 * labels keep resolving; the id and number are, so a label survives a rename
 * and names the card it was minted for after a move.
 */

const KEY_SETTING = "usercontent_label_key";

/** A DNS label's limit. */
const MAX_LABEL = 63;

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

const LABEL =
  /^(?:([a-z0-9-]+)-)?([1-9]\d{0,8})-([1-9]\d{0,14})([dx])([a-z2-7]{12})$/;

/** Shared by every process, so a frame's cookie keeps its host. */
export function usercontentLabelKey(ctx: AppContext): Promise<Buffer> {
  return systemSecret(ctx, KEY_SETTING);
}

/** The first 60 bits of `bytes`, as 12 characters of lowercase RFC 4648 base32. */
export function base32Prefix60(bytes: Uint8Array): string {
  let bits = 0n;
  for (let i = 0; i < 8; i++) bits = (bits << 8n) | BigInt(bytes[i] ?? 0);
  bits >>= 4n;
  let out = "";
  for (let shift = 55n; shift >= 0n; shift -= 5n) {
    out += BASE32[Number((bits >> shift) & 31n)];
  }
  return out;
}

export function labelSignature(
  key: Buffer,
  projectId: number,
  number: number,
  external: boolean,
): string {
  // Nothing is added for a `d` label, so those minted before there was an
  // `x` stay valid.
  const mac = createHmac("sha256", key)
    .update(
      `usercontent-label\0${projectId}\0${number}${external ? "\0external" : ""}`,
    )
    .digest();
  return base32Prefix60(mac);
}

/**
 * Runs of `-` collapse and a trailing one goes: a slug such as `xn--abc`
 * would otherwise make the browser read the label as punycode.
 */
function slugSegment(slug: string): string {
  return slug.replace(/-+/g, "-").replace(/-+$/, "");
}

export async function labelFor(
  ctx: AppContext,
  card: {
    projectId: number;
    slug: string;
    number: number;
    external: boolean;
  },
): Promise<string> {
  const key = await usercontentLabelKey(ctx);
  const kind = card.external ? "x" : "d";
  const tail = `${card.number}-${card.projectId}${kind}${labelSignature(key, card.projectId, card.number, card.external)}`;
  const room = MAX_LABEL - tail.length - 1;
  const segment = slugSegment(slugSegment(card.slug).slice(0, room));
  return segment === "" ? tail : `${segment}-${tail}`;
}

/**
 * The card a label names, or null when it names none: the shape is wrong or
 * the signature does not match. The slug part is not read. `label` must
 * already be lowercase, as a host is compared.
 */
export async function parseLabel(
  ctx: AppContext,
  label: string,
): Promise<{ projectId: number; number: number; external: boolean } | null> {
  const match = LABEL.exec(label);
  if (match === null) return null;
  const number = Number(match[2]);
  const projectId = Number(match[3]);
  const external = match[4] === "x";
  const given = Buffer.from(match[5] as string);
  const expected = Buffer.from(
    labelSignature(await usercontentLabelKey(ctx), projectId, number, external),
  );
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return { projectId, number, external };
}
