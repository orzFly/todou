import { and, asc, eq, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { IDENTITY_PK, uniqueViolation } from "../auth/provision.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db/driver.ts";
import { userIdentities, users } from "../db/system-schema.ts";
import { LastSignInError, NotFoundError } from "../errors.ts";

export type IdentityRow = typeof userIdentities.$inferSelect;

/** Where the upgrade parked every subject it could not attribute. */
export const LEGACY_PROVIDER = "legacy";

export function listIdentities(db: Db, userId: number): Promise<IdentityRow[]> {
  return db
    .select()
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId))
    .orderBy(asc(userIdentities.provider));
}

export type LinkOutcome = "linked" | "identity_taken" | "already_linked";

/**
 * Gives an account one more way in. Never moves an identity off another
 * account: merging two accounts is the operator's `user adopt`.
 */
export async function linkIdentity(
  db: Db,
  input: {
    userId: number;
    provider: string;
    subject: string;
    upstreamName: string | null;
  },
): Promise<LinkOutcome> {
  const holder = async (): Promise<LinkOutcome | null> => {
    const rows = await db
      .select({ userId: userIdentities.userId })
      .from(userIdentities)
      .where(
        and(
          eq(userIdentities.provider, input.provider),
          eq(userIdentities.subject, input.subject),
        ),
      );
    const row = rows[0];
    if (!row) return null;
    return row.userId === input.userId ? "already_linked" : "identity_taken";
  };
  const before = await holder();
  if (before) return before;
  try {
    await db.insert(userIdentities).values(input);
  } catch (cause) {
    const constraint = uniqueViolation(cause);
    if (constraint === IDENTITY_PK) {
      const after = await holder();
      if (after) return after;
    }
    if (constraint === "user_identities_user_provider_idx") {
      return "already_linked";
    }
    throw cause;
  }
  return "linked";
}

/**
 * Self-service unlink. Refuses to remove the account's last identity under
 * a provider the server is configured for — one left behind by a provider
 * since taken out of the config cannot sign anybody in.
 */
export async function unlinkOwnIdentity(
  db: Db,
  input: { userId: number; provider: string; configured: readonly string[] },
  /** Test seam: runs between the count and the delete, to construct races. */
  opts?: { beforeDelete?: () => Promise<void> },
): Promise<void> {
  await db.transaction(async (tx) => {
    // Serialises two unlinks of one account: each would otherwise count the
    // other's identity as the one that remains, and together remove both.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    const held = await tx
      .select({ provider: userIdentities.provider })
      .from(userIdentities)
      .where(eq(userIdentities.userId, input.userId));
    if (!held.some((row) => row.provider === input.provider)) {
      throw new NotFoundError(`no ${input.provider} sign-in on this account`);
    }
    const remaining = held.filter(
      (row) =>
        row.provider !== input.provider &&
        input.configured.includes(row.provider),
    );
    if (remaining.length === 0) throw new LastSignInError();
    await opts?.beforeDelete?.();
    await tx
      .delete(userIdentities)
      .where(
        and(
          eq(userIdentities.userId, input.userId),
          eq(userIdentities.provider, input.provider),
        ),
      );
  });
}

export type LegacyAssignment = {
  /** Where legacy identities went; null when the running config names no
   *  provider they can be attributed to. */
  target: string | null;
  assigned: number;
  /** Left in legacy because the target already has the subject, or the
   *  account already has an identity there. */
  skipped: { login: string; subject: string }[];
  /** Legacy identities still there afterwards. */
  remaining: number;
};

/**
 * Hands the subjects the upgrade parked under `legacy` to the provider of the
 * running mode, which is the one they were matched against before it: the
 * old column was compared against whichever mode was running. Runs at every
 * start, so it is a no-op once nothing is left.
 */
export async function assignLegacyIdentities(
  db: Db,
  config: Config,
): Promise<LegacyAssignment> {
  const target =
    config.auth.mode === "forward"
      ? "forward"
      : config.auth.mode === "oidc" &&
          config.oidcProviders.some((provider) => provider.id === "oidc")
        ? "oidc"
        : null;

  let assigned = 0;
  const skipped: LegacyAssignment["skipped"] = [];
  if (target !== null) {
    const taken = alias(userIdentities, "taken");
    const clash = db
      .select({ one: sql`1` })
      .from(taken)
      .where(
        and(
          eq(taken.provider, target),
          or(
            eq(taken.subject, userIdentities.subject),
            eq(taken.userId, userIdentities.userId),
          ),
        ),
      );
    const moved = await db
      .update(userIdentities)
      .set({ provider: target })
      .where(
        and(eq(userIdentities.provider, LEGACY_PROVIDER), notExists(clash)),
      )
      .returning({ subject: userIdentities.subject });
    assigned = moved.length;
    const left = await db
      .select({ login: users.login, subject: userIdentities.subject })
      .from(userIdentities)
      .innerJoin(users, eq(userIdentities.userId, users.id))
      .where(eq(userIdentities.provider, LEGACY_PROVIDER))
      .orderBy(asc(users.id));
    for (const row of left) {
      skipped.push(row);
      console.warn(
        `legacy sign-in "${row.subject}" of "${row.login}" left unassigned: ${target} already has it or the account already has a ${target} sign-in`,
      );
    }
  }

  const counted = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(userIdentities)
    .where(eq(userIdentities.provider, LEGACY_PROVIDER));
  const remaining = Number(counted[0]?.n ?? 0);
  if (config.auth.mode === "oidc" && target === null && remaining > 0) {
    console.warn(
      `${remaining} sign-in(s) from before this upgrade are not tied to any provider yet: run \`todou-server user move-provider --from legacy --to <id>\` with the provider they belong to`,
    );
  }
  return { target, assigned, skipped, remaining };
}
