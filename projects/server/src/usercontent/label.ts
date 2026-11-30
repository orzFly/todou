import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppContext } from "../bootstrap.ts";
import { systemSettings } from "../db/system-schema.ts";

/**
 * A card's subdomain on the user content site (T-873):
 * `<slug>-<number>-<project id>d<signature>`, e.g. `parasol-873-2d27dafdsgdxzv`.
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
  /^(?:([a-z0-9-]+)-)?([1-9]\d{0,8})-([1-9]\d{0,14})d([a-z2-7]{12})$/;

const keys = new WeakMap<AppContext, Promise<Buffer>>();

/**
 * The deployment's signing key, made on first use. Kept in the database
 * rather than per process, so every process — and the next one after a
 * restart — spells a card's host the same way, and a frame's cookie keeps
 * its host.
 */
export function usercontentLabelKey(ctx: AppContext): Promise<Buffer> {
  let key = keys.get(ctx);
  if (key === undefined) {
    key = loadKey(ctx);
    keys.set(ctx, key);
    // A failed read is not the key; the next request asks again.
    key.catch(() => keys.delete(ctx));
  }
  return key;
}

async function loadKey(ctx: AppContext): Promise<Buffer> {
  const system = ctx.router.system();
  const read = async () =>
    (
      await system
        .select({ value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, KEY_SETTING))
    )[0]?.value;
  let stored = await read();
  if (stored === undefined) {
    // Two processes racing here both insert; the first write is the key and
    // the loser reads it back.
    await system
      .insert(systemSettings)
      .values({
        key: KEY_SETTING,
        value: randomBytes(32).toString("base64"),
      })
      .onConflictDoNothing();
    stored = await read();
  }
  if (typeof stored !== "string") {
    throw new Error(`system_settings.${KEY_SETTING} is not a string`);
  }
  return Buffer.from(stored, "base64");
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
): string {
  const mac = createHmac("sha256", key)
    .update(`usercontent-label\0${projectId}\0${number}`)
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
  card: { projectId: number; slug: string; number: number },
): Promise<string> {
  const key = await usercontentLabelKey(ctx);
  const tail = `${card.number}-${card.projectId}d${labelSignature(key, card.projectId, card.number)}`;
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
): Promise<{ projectId: number; number: number } | null> {
  const match = LABEL.exec(label);
  if (match === null) return null;
  const number = Number(match[2]);
  const projectId = Number(match[3]);
  const given = Buffer.from(match[4] as string);
  const expected = Buffer.from(
    labelSignature(await usercontentLabelKey(ctx), projectId, number),
  );
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return { projectId, number };
}
