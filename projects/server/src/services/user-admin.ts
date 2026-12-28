import { and, asc, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { PROVIDER_ID_PATTERN } from "../config.ts";
import type { Db } from "../db/driver.ts";
import { userIdentities, users } from "../db/system-schema.ts";
import {
  type IdentityRow,
  LEGACY_PROVIDER,
  listIdentities,
} from "./identities.ts";

type UserRow = typeof users.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Offline account administration behind `todou-server user …` — the explicit
 * replacement for the login-adoption path provisioning no longer has (T-86).
 * Runs on the deployer's shell against the system database. Moving history
 * onto an IdP identity is a deliberate operator act, never something an
 * asserted username can trigger; an admin-only HTTP surface over these same
 * functions is T-909's.
 */

export type UserAdminErrorCode =
  | "no_account"
  | "same_account"
  | "machine_account"
  | "account_disabled"
  | "identity_exists"
  | "identity_held"
  | "no_identity"
  | "invalid_provider"
  | "legacy_provider"
  | "same_provider"
  | "provider_collision";

/**
 * The message is written for the shell (it names flags); `code` is what an
 * HTTP route maps to a status and a message of its own (T-909), so a change
 * of wording here cannot silently change what a route answers.
 */
export class UserAdminError extends Error {
  readonly code: UserAdminErrorCode;
  readonly details: Record<string, string>;

  constructor(
    code: UserAdminErrorCode,
    message: string,
    details: Record<string, string> = {},
  ) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export type UserWithIdentities = UserRow & {
  identities: { provider: string; subject: string }[];
};

/** By id; each account's identities by provider. */
export async function listUsers(db: Db): Promise<UserWithIdentities[]> {
  const rows = await db.select().from(users).orderBy(asc(users.id));
  const identities = await db
    .select({
      userId: userIdentities.userId,
      provider: userIdentities.provider,
      subject: userIdentities.subject,
    })
    .from(userIdentities)
    .orderBy(asc(userIdentities.provider));
  const byUser = new Map<number, UserWithIdentities["identities"]>();
  for (const { userId, provider, subject } of identities) {
    const list = byUser.get(userId) ?? [];
    list.push({ provider, subject });
    byUser.set(userId, list);
  }
  return rows.map((row) => ({ ...row, identities: byUser.get(row.id) ?? [] }));
}

/**
 * A provider an identity may be filed under: a configured id's shape, or
 * single / forward. `legacy` only holds what the upgrade could not attribute,
 * so binding into it is refused unless the caller is moving out of it.
 */
export function assertProviderId(
  id: string,
  opts?: { allowLegacy?: boolean },
): void {
  if (id === LEGACY_PROVIDER) {
    if (opts?.allowLegacy) return;
    throw new UserAdminError(
      "legacy_provider",
      '"legacy" only holds sign-ins from before the upgrade; bind to a real provider',
    );
  }
  if (id === "single" || id === "forward" || PROVIDER_ID_PATTERN.test(id)) {
    return;
  }
  throw new UserAdminError(
    "invalid_provider",
    `"${id}" is not a provider id (lowercase letters, digits and "-", starting with a letter)`,
  );
}

export type BindIdentityInput = {
  login: string;
  provider: string;
  subject: string;
  /** Replace the account's existing identity under the provider; without
   *  it, an account that already has one there is refused. */
  replace?: boolean;
  /** Move the identity off the account holding it; without it, a subject
   *  another account holds is refused. Kept apart from `replace` because the
   *  web binds after no lookup of its own, so it must never be able to take
   *  an identity a first sign-in created a moment earlier. */
  move?: boolean;
};

export type BindIdentityResult = {
  user: UserRow;
  identity: IdentityRow;
  /** The account the identity was moved off, when `move` displaced one. */
  displaced?: UserRow;
};

export async function bindIdentity(
  db: Db,
  input: BindIdentityInput,
): Promise<BindIdentityResult> {
  assertProviderId(input.provider);
  const target = await byLogin(db, input.login);
  if (target.kind !== "human") {
    throw new UserAdminError(
      "machine_account",
      `"${input.login}" is a machine account — machines authenticate with PATs, a subject binding would never be used`,
    );
  }
  const own = await identityOf(db, target.id, input.provider);
  if (own?.subject === input.subject) return { user: target, identity: own };
  if (own && !input.replace) {
    throw new UserAdminError(
      "identity_exists",
      `"${target.login}" already has a ${input.provider} sign-in ("${own.subject}") — rerun with --force to replace it`,
    );
  }
  const held = await db
    .select({ identity: userIdentities, user: users })
    .from(userIdentities)
    .innerJoin(users, eq(userIdentities.userId, users.id))
    .where(
      and(
        eq(userIdentities.provider, input.provider),
        eq(userIdentities.subject, input.subject),
      ),
    );
  const holder = held[0]?.user;
  if (holder && !input.move) {
    throw new UserAdminError(
      "identity_held",
      `${input.provider} subject "${input.subject}" is already bound to "${holder.login}" — rerun with --force to move it`,
      { holder: holder.login },
    );
  }

  return db.transaction(async (tx) => {
    // Release before bind: both unique indexes are checked per statement.
    if (own) {
      await tx
        .delete(userIdentities)
        .where(
          and(
            eq(userIdentities.userId, target.id),
            eq(userIdentities.provider, input.provider),
          ),
        );
    }
    let identity: IdentityRow | undefined;
    if (holder) {
      // Moved rather than re-created, so it keeps what upstream last called
      // it.
      [identity] = await tx
        .update(userIdentities)
        .set({ userId: target.id })
        .where(
          and(
            eq(userIdentities.provider, input.provider),
            eq(userIdentities.subject, input.subject),
          ),
        )
        .returning();
    } else {
      [identity] = await tx
        .insert(userIdentities)
        .values({
          provider: input.provider,
          subject: input.subject,
          userId: target.id,
        })
        .returning();
    }
    if (!identity) throw new Error("identity write returned no row");
    return holder
      ? { user: target, identity, displaced: holder }
      : { user: target, identity };
  });
}

export type UnbindIdentityResult = {
  user: UserRow;
  removed: IdentityRow | null;
};

/** Not limited to the last sign-in, unlike the self-service unlink: this is
 *  the operator's repair tool. */
export async function unbindIdentity(
  db: Db,
  input: { login: string; provider: string },
): Promise<UnbindIdentityResult> {
  const user = await byLogin(db, input.login);
  const removed = await db
    .delete(userIdentities)
    .where(
      and(
        eq(userIdentities.userId, user.id),
        eq(userIdentities.provider, input.provider),
      ),
    )
    .returning();
  return { user, removed: removed[0] ?? null };
}

export type AdoptInput = {
  /** The account that keeps the history (typically the ex-builtin). */
  into: string;
  /** The freshly JIT-created shell whose identities (and login) move over. */
  from: string;
  /** Keep `into`'s current login instead of taking `from`'s. */
  keepLogin?: boolean;
  /** Replace `into`'s identities under the providers `from` brings. */
  force?: boolean;
};

export type AdoptResult = {
  into: UserWithIdentities;
  retired: UserRow;
  moved: IdentityRow[];
};

/**
 * `into` keeps every identity of its own that `from` does not compete with —
 * the single-mode sentinel included, so switching back to single mode signs
 * in this account rather than seeding a new builtin one.
 */
export async function adoptUser(
  db: Db,
  input: AdoptInput,
): Promise<AdoptResult> {
  const into = await byLogin(db, input.into);
  const from = await byLogin(db, input.from);
  if (into.id === from.id) {
    throw new UserAdminError(
      "same_account",
      "--into and --from name the same account",
    );
  }
  for (const row of [into, from]) {
    if (row.kind !== "human") {
      throw new UserAdminError(
        "machine_account",
        `"${row.login}" is a machine account`,
      );
    }
  }
  const incoming = await listIdentities(db, from.id);
  if (incoming.length === 0) {
    throw new UserAdminError(
      "no_identity",
      `"${from.login}" has no sign-in to adopt — it never signed in through oidc/forward`,
    );
  }
  const providers = incoming.map((identity) => identity.provider);
  const replaced = (await listIdentities(db, into.id)).filter((identity) =>
    providers.includes(identity.provider),
  );
  const clash = replaced[0];
  if (clash && !input.force) {
    throw new UserAdminError(
      "identity_exists",
      `"${into.login}" already has a ${clash.provider} sign-in ("${clash.subject}") — rerun with --force to replace it`,
    );
  }

  const marker = `-retired-${from.id}`;
  const retiredLogin = from.login.slice(0, 64 - marker.length) + marker;

  const { retired, moved } = await db.transaction(async (tx) => {
    // Release the donor's login before the receiver takes it, and the
    // receiver's competing identities before the donor's arrive: the unique
    // indexes are checked per statement.
    const retiredRows = await tx
      .update(users)
      .set({ login: retiredLogin, disabledAt: new Date() })
      .where(eq(users.id, from.id))
      .returning();
    if (replaced.length > 0) {
      await tx
        .delete(userIdentities)
        .where(
          and(
            eq(userIdentities.userId, into.id),
            inArray(userIdentities.provider, providers),
          ),
        );
    }
    const movedRows = await tx
      .update(userIdentities)
      .set({ userId: into.id })
      .where(eq(userIdentities.userId, from.id))
      .returning();
    if (!input.keepLogin) {
      await tx
        .update(users)
        .set({ login: from.login })
        .where(eq(users.id, into.id));
    }
    const retiredRow = retiredRows[0];
    if (!retiredRow) throw new Error("adopt updated no row");
    return { retired: retiredRow, moved: movedRows };
  });
  const after = await byLogin(db, input.keepLogin ? into.login : from.login);
  const identities = (await listIdentities(db, into.id)).map(
    ({ provider, subject }) => ({ provider, subject }),
  );
  return { into: { ...after, identities }, retired, moved };
}

export type MoveProviderResult = { moved: number };

/** How many colliding logins a refusal names before it summarises. */
const COLLISIONS_LISTED = 20;

/**
 * Re-files every identity under `from` as `to`, all or nothing: a provider
 * id that changed in the config, legacy sign-ins the upgrade could not
 * attribute, or a switch between forward and native oidc on one IdP.
 */
export async function moveProvider(
  db: Db,
  input: { from: string; to: string },
): Promise<MoveProviderResult> {
  assertProviderId(input.from, { allowLegacy: true });
  assertProviderId(input.to);
  if (input.from === input.to) {
    throw new UserAdminError(
      "same_provider",
      "--from and --to name the same provider",
    );
  }
  return db.transaction(async (tx) => {
    const there = alias(userIdentities, "there");
    const collisions = await tx
      .selectDistinct({ id: users.id, login: users.login })
      .from(userIdentities)
      .innerJoin(users, eq(userIdentities.userId, users.id))
      .innerJoin(
        there,
        and(
          eq(there.provider, input.to),
          or(
            eq(there.subject, userIdentities.subject),
            eq(there.userId, userIdentities.userId),
          ),
        ),
      )
      .where(eq(userIdentities.provider, input.from))
      .orderBy(asc(users.id));
    if (collisions.length > 0) {
      const logins = collisions.slice(0, COLLISIONS_LISTED).map((c) => c.login);
      const more = collisions.length - logins.length;
      throw new UserAdminError(
        "provider_collision",
        `moving ${input.from} to ${input.to} would collide for: ${logins.join(", ")}${more > 0 ? ` and ${more} more` : ""}\nnothing was moved`,
      );
    }
    const moved = await tx
      .update(userIdentities)
      .set({ provider: input.to })
      .where(eq(userIdentities.provider, input.from))
      .returning({ subject: userIdentities.subject });
    return { moved: moved.length };
  });
}

export type SetInstanceAdminResult = {
  user: UserRow;
  /** False when the account already stood where it was asked to. */
  changed: boolean;
  /** Instance admins left once the write is done. */
  admins: number;
};

/**
 * Grant or revoke the instance-admin bit — the only way to move it after the
 * first human took it at sign-up, short of editing the database by hand.
 */
export async function setInstanceAdmin(
  db: Db,
  login: string,
  admin: boolean,
): Promise<SetInstanceAdminResult> {
  const target = await byLogin(db, login);
  return db.transaction((tx) => applyInstanceAdmin(tx, target, admin));
}

/**
 * {@link setInstanceAdmin} inside a transaction the caller holds, for the
 * HTTP route that has already locked `target`'s row and judges it as read
 * under that lock (T-909).
 */
export async function applyInstanceAdmin(
  tx: Tx,
  target: UserRow,
  admin: boolean,
): Promise<SetInstanceAdminResult> {
  if (admin && target.kind !== "human") {
    // Instance admin is implicit admin of every project; a machine account
    // gets its reach from explicit memberships, which an owner can see.
    throw new UserAdminError(
      "machine_account",
      `"${target.login}" is a machine account — grant it project memberships instead`,
    );
  }
  if (admin && target.disabledAt) {
    throw new UserAdminError(
      "account_disabled",
      `"${target.login}" is deactivated`,
    );
  }
  let user = target;
  if (target.isInstanceAdmin !== admin) {
    const rows = await tx
      .update(users)
      .set({ isInstanceAdmin: admin })
      .where(eq(users.id, target.id))
      .returning();
    const row = rows[0];
    if (!row) throw new Error("admin update matched no row");
    user = row;
  }
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.isInstanceAdmin, true));
  return {
    user,
    changed: target.isInstanceAdmin !== admin,
    admins: admins.length,
  };
}

async function byLogin(db: Db, login: string): Promise<UserRow> {
  const rows = await db.select().from(users).where(eq(users.login, login));
  const row = rows[0];
  if (!row) {
    throw new UserAdminError("no_account", `no account with login "${login}"`);
  }
  return row;
}

async function identityOf(
  db: Db,
  userId: number,
  provider: string,
): Promise<IdentityRow | undefined> {
  const rows = await db
    .select()
    .from(userIdentities)
    .where(
      and(
        eq(userIdentities.userId, userId),
        eq(userIdentities.provider, provider),
      ),
    );
  return rows[0];
}
