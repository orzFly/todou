import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppContext } from "../bootstrap.ts";
import { systemSettings } from "../db/system-schema.ts";

const secrets = new WeakMap<AppContext, Map<string, Promise<Buffer>>>();

/**
 * A signing key of the deployment's own, 32 random bytes under `setting` in
 * system_settings, made on first use. In the database rather than per
 * process, so every process — and the next one after a restart — signs alike.
 */
export function systemSecret(
  ctx: AppContext,
  setting: string,
): Promise<Buffer> {
  let held = secrets.get(ctx);
  if (held === undefined) {
    held = new Map();
    secrets.set(ctx, held);
  }
  let secret = held.get(setting);
  if (secret === undefined) {
    secret = load(ctx, setting);
    const cache = held;
    cache.set(setting, secret);
    // A failed read is not the key; the next request asks again.
    secret.catch(() => cache.delete(setting));
  }
  return secret;
}

async function load(ctx: AppContext, setting: string): Promise<Buffer> {
  const system = ctx.router.system();
  const read = async () =>
    (
      await system
        .select({ value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, setting))
    )[0]?.value;
  let stored = await read();
  if (stored === undefined) {
    // Two processes racing here both insert; the first write is the key and
    // the loser reads it back.
    await system
      .insert(systemSettings)
      .values({ key: setting, value: randomBytes(32).toString("base64") })
      .onConflictDoNothing();
    stored = await read();
  }
  if (typeof stored !== "string") {
    throw new Error(`system_settings.${setting} is not a string`);
  }
  return Buffer.from(stored, "base64");
}
