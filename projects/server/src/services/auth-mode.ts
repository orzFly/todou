import { eq, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/driver.ts";
import { sessions, systemSettings } from "../db/system-schema.ts";
import { listLiveCredentials } from "./credentials.ts";

type AuthMode = Config["auth"]["mode"];

/** In system_settings: the `auth.mode` of the last start. */
const SETTING = "auth_mode";
/** Arbitrary, fixed key: processes starting together settle a change once. */
export const AUTH_MODE_LOCK = 631_633;

export function authModeWarnings(config: Config): string[] {
  if (config.auth.mode !== "single") return [];
  return [
    'auth.mode is "single": everyone who can reach this server is signed in as its administrator, without a password — keep it to a trial at an address only you can reach, and set auth.mode to oidc or forward for anything else',
  ];
}

/**
 * Records the running mode and, on the first start outside single mode, ends
 * every session: single mode asks nobody for a credential, so there is no
 * telling whose browsers those are. Runs before the server answers its first
 * request.
 *
 * Tokens stay valid, because agents and the CLI depend on them; whether to
 * revoke them is the operator's call. A database with no record is left
 * alone too: it may have left single mode long ago, and its sessions may
 * come from real sign-ins.
 */
export async function settleAuthMode(db: Db, mode: AuthMode): Promise<void> {
  const left = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${AUTH_MODE_LOCK}::bigint)`,
    );
    const [last] = await tx
      .select({ mode: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, SETTING));
    await tx
      .insert(systemSettings)
      .values({ key: SETTING, value: mode })
      .onConflictDoUpdate({ target: systemSettings.key, set: { value: mode } });
    if (mode === "single" || last?.mode !== "single") return null;
    const live = await listLiveCredentials(tx, null);
    await tx.delete(sessions);
    return live;
  });
  if (left === null) return;
  console.warn(
    `auth: this server left single mode: ended ${left.sessions.length} session(s)`,
  );
  if (left.tokens.length > 0) {
    console.warn(
      `auth: ${left.tokens.length} token(s) issued before now keep working — \`todou-server user revoke-credentials --all --dry-run\` lists them, and without --dry-run revokes them`,
    );
  }
}
