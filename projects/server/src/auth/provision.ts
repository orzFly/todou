import { randomInt } from "node:crypto";
import { type IdentityRefusal, Login, LoginInput } from "@todou/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/driver.ts";
import { userIdentities, users } from "../db/system-schema.ts";
import { DomainError } from "../errors.ts";
import type { UserRow } from "./pat.ts";

/** Arbitrary, fixed key for the first-human-is-admin advisory lock. */
const FIRST_ADMIN_LOCK = 631_632;

/**
 * `provision_denied`: no account and auto-create is off. `account_disabled`:
 * the account exists and is disabled (T-909) — told apart because the first
 * asks the person to send an admin their subject, which is wrong advice for
 * the second.
 */
export type ProvisionErrorReason = Exclude<IdentityRefusal, "admission_denied">;

/**
 * Kept as a class (not a bare 403) so the oidc callback can turn the reason
 * into a redirect code without parsing message strings; forward mode answers
 * with it as it is, and the web tells the reasons apart by the code (T-1300).
 * `details` are for the person refused to see.
 */
export class ProvisionError extends DomainError {
  readonly reason: ProvisionErrorReason;

  constructor(
    reason: ProvisionErrorReason,
    message: string,
    details?: { subject: string },
  ) {
    super(403, reason, message, details);
    this.reason = reason;
  }
}

/**
 * The upstream username as an identity key: what a forward deployment
 * without auth.forward.subject_header stores as the durable subject, and
 * what migrate_legacy_subjects matches against. Must never change — every
 * account keyed by it would stop matching.
 */
export function upstreamName(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * The login a JIT account starts from, for an upstream username (oidc
 * claim or forward header). A name that is already a valid login is kept
 * as is; anything else is folded into one — Tailscale and many IdPs send
 * `alice@example.com` or `john.doe`, and refusing those would lock the
 * person out (T-676). The result only seeds a new account: provisionUser
 * suffixes it when taken, reserved or all digits, and it is never matched
 * against existing accounts, so two names folding together is harmless.
 * Null only for a blank name.
 */
export function deriveLogin(raw: string): string | null {
  const name = upstreamName(raw);
  if (name === "") return null;
  if (Login.safeParse(name).success) return name;
  // An email-shaped name is the person's handle at some domain; the domain
  // would only make the login long and leak an address.
  const at = name.indexOf("@");
  const handle = at > 0 ? name.slice(0, at) : name;
  const folded = handle
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  // Nothing foldable (a CJK-only name, say): still a person who signed in.
  return folded === "" ? "user" : folded;
}

export type IdentityInput = {
  /** A configured oidc provider id, or "forward". */
  provider: string;
  /**
   * IdP `sub` claim; in forward mode the subject_header value, or the
   * upstreamName of the username when none is configured.
   */
  subject: string;
  /**
   * The upstream name as sent (oidc's login_claim, forward's user_header),
   * kept on the identity for display. Written back only when it changed.
   */
  upstreamName: string | null;
  /**
   * From deriveLogin, which does not make it a login a new account may
   * take as is (taken, reserved, or all digits shadowing /users/<id>).
   */
  login: string;
  name?: string | null;
  email?: string | null;
  /**
   * Subjects the account held under the same provider before it was
   * re-keyed onto `subject`. Tried in order only when `subject` matches
   * nothing; a match is re-keyed to `subject`, so each one can claim an
   * account at most once. Only forward's migrate_legacy_subjects passes any.
   */
  legacySubjects?: string[];
};

const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const SUFFIX_LENGTH = 4;
// Collision odds per suffixed attempt are ~existing/36⁴; five straight
// losses means something other than luck is broken.
const SUFFIX_ATTEMPTS = 5;
// Login schema caps at 64; leave room for "-" + the suffix.
const SUFFIX_BASE_MAX = 64 - SUFFIX_LENGTH - 1;

/** Unpredictable on purpose: logins must not leak registration order. */
export function randomLoginSuffix(): string {
  let suffix = "";
  for (let i = 0; i < SUFFIX_LENGTH; i++) {
    suffix += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)];
  }
  return suffix;
}

/**
 * Returns the violated constraint/index name when the error — anywhere in
 * its cause chain — is a Postgres unique violation, else null. node-postgres
 * and PGlite shape the error differently and drizzle may wrap either, so
 * walk the chain and fall back to parsing the message.
 */
export function uniqueViolation(error: unknown): string | null {
  let e: unknown = error;
  for (let depth = 0; e != null && depth < 10; depth++) {
    const { code, constraint, message } = e as {
      code?: unknown;
      constraint?: unknown;
      message?: unknown;
    };
    const match =
      typeof message === "string"
        ? message.match(/violates unique constraint "([^"]+)"/)
        : null;
    if (code === "23505" || match) {
      return typeof constraint === "string" ? constraint : (match?.[1] ?? null);
    }
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

export type ProvisionOptions = {
  autoCreate: boolean;
  /** Test seam: replaces the crypto suffix source. */
  suffix?: () => string;
  /** Test seam: runs before each JIT attempt, to construct races. */
  beforeAttempt?: () => Promise<void>;
  /** Test seam: runs before the legacy re-key update, to construct races. */
  beforeRekey?: () => Promise<void>;
};

/**
 * Resolve an upstream-authenticated identity to a user row, keyed by the
 * provider and subject ALONE. The IdP/proxy is fully trusted for WHO the
 * request is — but an asserted username is a public, re-registrable name,
 * never proof of ownership of an existing account, so it must not match one
 * (T-86). Unknown identities are JIT-created; a taken or all-digit login
 * gets a random suffix instead of adopting or refusing.
 */
export async function provisionUser(
  db: Db,
  input: IdentityInput,
  opts: ProvisionOptions,
): Promise<UserRow> {
  const found = await findIdentity(db, input.provider, input.subject);
  if (found) {
    const user = liveOrThrow(found.user);
    // Compared first so that, while the name stays the same, the lookup
    // forward mode makes on every request is the only statement.
    if (found.upstreamName !== input.upstreamName) {
      await db
        .update(userIdentities)
        .set({ upstreamName: input.upstreamName })
        .where(
          and(
            eq(userIdentities.provider, input.provider),
            eq(userIdentities.subject, input.subject),
          ),
        );
    }
    return user;
  }

  const rekeyed = await rekeyLegacy(db, input, opts);
  if (rekeyed) return rekeyed;

  if (!opts.autoCreate) {
    throw new ProvisionError(
      "provision_denied",
      `no account for identity "${input.login}" (subject "${input.subject}") and auto_create is disabled`,
      { subject: input.subject },
    );
  }

  // The Me schema serialises email as z.email() — an upstream value that
  // would not round-trip is dropped rather than poisoning every /me call.
  const email =
    input.email && z.email().safeParse(input.email).success
      ? input.email
      : null;
  const suffix = opts.suffix ?? randomLoginSuffix;
  // JIT is the one path that skips the LoginInput rules renames obey; a
  // suffixed login always contains "-" and is never reserved, so starting
  // there satisfies them.
  const first = LoginInput.safeParse(input.login).success ? 0 : 1;

  for (let attempt = first; attempt <= SUFFIX_ATTEMPTS; attempt++) {
    const login =
      attempt === 0
        ? input.login
        : `${input.login.slice(0, SUFFIX_BASE_MAX)}-${suffix()}`;
    await opts.beforeAttempt?.();
    try {
      // Create and the first-admin check in one transaction so two
      // concurrent first logins cannot both come out admin-less (or both
      // admin). A unique violation aborts the whole transaction, account row
      // included, so the retry loop wraps it.
      return await db.transaction(async (tx) => {
        // The transaction alone is not enough: under READ COMMITTED two
        // first logins on different pool connections each count zero
        // humans, and with distinct logins and subjects no unique index
        // stops the second insert. The lock serialises count-then-insert;
        // it is released at commit, and PGlite is single-connection anyway.
        await tx.execute(
          sql`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK}::bigint)`,
        );
        const humans = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.kind, "human"))
          .limit(1);
        const inserted = await tx
          .insert(users)
          .values({
            kind: "human",
            login,
            displayName: input.name?.trim() || input.login,
            email,
            isInstanceAdmin: humans.length === 0,
          })
          .returning();
        const row = inserted[0];
        if (!row) throw new Error("user insert returned no row");
        await tx.insert(userIdentities).values({
          provider: input.provider,
          subject: input.subject,
          userId: row.id,
          upstreamName: input.upstreamName,
        });
        return row;
      });
    } catch (cause) {
      const constraint = uniqueViolation(cause);
      if (constraint === IDENTITY_PK) {
        // Lost a same-identity race: the concurrent insert IS this identity.
        const winner = await findIdentity(db, input.provider, input.subject);
        if (winner) return liveOrThrow(winner.user);
        throw cause;
      }
      if (constraint === "users_login_idx") continue;
      throw cause;
    }
  }
  throw new Error(
    `could not allocate a login for "${input.login}" after ${SUFFIX_ATTEMPTS} suffix attempts`,
  );
}

/**
 * The migration path of auth.forward.migrate_legacy_subjects: an account
 * still keyed by a pre-subject_header value moves onto the stable subject
 * the first time its owner signs in. Until then the legacy value — often a
 * reissuable username — can still claim it, which is why the switch is
 * meant to be on only for the migration window. Only the same provider's
 * identities are candidates.
 */
async function rekeyLegacy(
  db: Db,
  input: IdentityInput,
  opts: ProvisionOptions,
): Promise<UserRow | undefined> {
  for (const legacy of new Set(input.legacySubjects ?? [])) {
    if (legacy === input.subject) continue;
    const found = await findIdentity(db, input.provider, legacy);
    if (found?.user.kind !== "human") continue;
    const row = liveOrThrow(found.user);
    await opts.beforeRekey?.();
    let updated: { userId: number }[];
    try {
      updated = await db
        .update(userIdentities)
        .set({ subject: input.subject, upstreamName: input.upstreamName })
        .where(
          and(
            eq(userIdentities.provider, input.provider),
            eq(userIdentities.subject, legacy),
            eq(userIdentities.userId, row.id),
          ),
        )
        .returning({ userId: userIdentities.userId });
    } catch (cause) {
      if (uniqueViolation(cause) !== IDENTITY_PK) throw cause;
      // A concurrent request of this identity re-keyed or created first.
      const winner = await findIdentity(db, input.provider, input.subject);
      if (winner) return liveOrThrow(winner.user);
      throw cause;
    }
    if (updated.length > 0) {
      console.log(
        `provision: re-keyed account "${row.login}" (id ${row.id}) from its legacy subject`,
      );
      return row;
    }
    // Zero rows: the legacy subject moved under us, most likely onto this
    // very identity by a concurrent login.
    const winner = await findIdentity(db, input.provider, input.subject);
    if (winner) return liveOrThrow(winner.user);
  }
  return undefined;
}

/** The constraint concurrent writes of one identity arbitrate on. */
export const IDENTITY_PK = "user_identities_pk";

/** One statement: forward mode makes it on every request. */
async function findIdentity(
  db: Db,
  provider: string,
  subject: string,
): Promise<{ user: UserRow; upstreamName: string | null } | undefined> {
  const rows = await db
    .select({ user: users, upstreamName: userIdentities.upstreamName })
    .from(userIdentities)
    .innerJoin(users, eq(userIdentities.userId, users.id))
    .where(
      and(
        eq(userIdentities.provider, provider),
        eq(userIdentities.subject, subject),
      ),
    );
  return rows[0];
}

export async function findUserByIdentity(
  db: Db,
  provider: string,
  subject: string,
): Promise<UserRow | undefined> {
  return (await findIdentity(db, provider, subject))?.user;
}

function liveOrThrow(row: UserRow): UserRow {
  if (row.disabledAt) {
    throw new ProvisionError(
      "account_disabled",
      `account "${row.login}" is deactivated`,
    );
  }
  return row;
}
