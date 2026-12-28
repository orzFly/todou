import type { AdminUser } from "@todou/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import { configuredProviderIds } from "../auth/providers.ts";
import { IDENTITY_PK, uniqueViolation } from "../auth/provision.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { sessions, userIdentities, users } from "../db/system-schema.ts";
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  IdentityTakenError,
  NotFoundError,
  ValidationFailedError,
} from "../errors.ts";
import { disableAgent, enableAgent } from "./agents.ts";
import {
  type IdentityRow,
  listIdentities,
  unlinkOwnIdentity,
} from "./identities.ts";
import {
  applyInstanceAdmin,
  bindIdentity,
  UserAdminError,
  unbindIdentity,
} from "./user-admin.ts";
import { findUserByRef, toMe } from "./users.ts";

/**
 * Administration → Users (T-909): every account, and what an instance admin
 * may change on one. The routes check the caller is an instance admin before
 * any of this runs; the two writes that could leave nobody able to undo them
 * — a demotion and a disable — check it again under a lock.
 */

type OwnerRef = { id: number; login: string } | null;

function toAdminUser(
  row: UserRow,
  owner: OwnerRef,
  identities: IdentityRow[],
): AdminUser {
  return {
    ...toMe(row, owner),
    disabled_at: row.disabledAt?.toISOString() ?? null,
    identities: identities.map((identity) => ({
      provider: identity.provider,
      subject: identity.subject,
      upstream_name: identity.upstreamName,
      linked_at: identity.createdAt.toISOString(),
    })),
  };
}

/** By id; each account's identities by provider. Two queries in all. */
export async function listAdminUsers(ctx: AppContext): Promise<AdminUser[]> {
  const db = ctx.router.system();
  const rows = await db.select().from(users).orderBy(asc(users.id));
  const identities = await db
    .select()
    .from(userIdentities)
    .orderBy(asc(userIdentities.provider));
  const byUser = new Map<number, IdentityRow[]>();
  for (const identity of identities) {
    const list = byUser.get(identity.userId) ?? [];
    list.push(identity);
    byUser.set(identity.userId, list);
  }
  const loginById = new Map(rows.map((row) => [row.id, row.login]));
  return rows.map((row) => {
    const ownerLogin =
      row.ownerId === null ? undefined : loginById.get(row.ownerId);
    const owner =
      row.ownerId === null || ownerLogin === undefined
        ? null
        : { id: row.ownerId, login: ownerLogin };
    return toAdminUser(row, owner, byUser.get(row.id) ?? []);
  });
}

/** `{ref}` → account, by id when all digits and by login otherwise; 404
 *  otherwise. No visibility rule: an instance admin sees every account. */
export function resolveAccount(ctx: AppContext, ref: string): Promise<UserRow> {
  return findUserByRef(ctx.router.system(), ref);
}

export async function adminUserOf(
  ctx: AppContext,
  row: UserRow,
): Promise<AdminUser> {
  const db = ctx.router.system();
  const fresh = (await db.select().from(users).where(eq(users.id, row.id)))[0];
  if (!fresh) throw new NotFoundError("user not found");
  let owner: OwnerRef = null;
  if (fresh.ownerId !== null) {
    owner =
      (
        await db
          .select({ id: users.id, login: users.login })
          .from(users)
          .where(eq(users.id, fresh.ownerId))
      )[0] ?? null;
  }
  return toAdminUser(fresh, owner, await listIdentities(db, fresh.id));
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Runs `write` with the actor's and the target's rows locked, after reading
 * the actor again under that lock. Without it two admins demoting or
 * disabling each other at once would both succeed, possibly leaving no
 * admin who can undo it — and `todou-server` has no `user enable`.
 */
async function asLiveAdmin<T>(
  ctx: AppContext,
  actor: UserRow,
  target: UserRow,
  write: (tx: Tx, target: UserRow) => Promise<T>,
): Promise<T> {
  await ctx.testHooks?.beforeAdminAccountWrite?.();
  return ctx.router.system().transaction(async (tx) => {
    // Ordered by id so two of these locking the same pair cannot deadlock.
    const locked = await tx
      .select()
      .from(users)
      .where(inArray(users.id, [actor.id, target.id]))
      .orderBy(asc(users.id))
      .for("update");
    const me = locked.find((row) => row.id === actor.id);
    if (!me?.isInstanceAdmin || me.disabledAt) {
      throw new ForbiddenError("instance admin required");
    }
    const subject = locked.find((row) => row.id === target.id);
    if (!subject) throw new NotFoundError("user not found");
    return write(tx, subject);
  });
}

export async function setAccountInstanceAdmin(
  ctx: AppContext,
  actor: UserRow,
  target: UserRow,
  admin: boolean,
): Promise<AdminUser> {
  if (target.kind !== "human") {
    throw new ValidationFailedError(
      `"${target.login}" is an agent; instance admin is only for people`,
    );
  }
  if (!admin && target.id === actor.id) {
    throw new ConflictError(
      "you cannot revoke your own instance admin; another instance admin can",
    );
  }
  const result = await asLiveAdmin(ctx, actor, target, async (tx, row) => {
    try {
      return await applyInstanceAdmin(tx, row, admin);
    } catch (error) {
      if (
        error instanceof UserAdminError &&
        error.code === "account_disabled"
      ) {
        throw new ConflictError(
          `"${row.login}" is deactivated; reactivate the account before making it an instance admin`,
        );
      }
      throw error;
    }
  });
  // Streams opened by acting as somebody else's agent were held open by
  // instance admin alone; re-check them now rather than at the next beat.
  if (result.changed && !admin) ctx.bus.publishCredentials(target.id);
  return adminUserOf(ctx, result.user);
}

/**
 * A person: signed out everywhere, and they and their agents stop
 * authenticating until re-enabled — their tokens and agents are left as they
 * are, so re-enabling brings them back. An agent: the existing disable,
 * which revokes its tokens for good.
 */
export async function disableAccount(
  ctx: AppContext,
  actor: UserRow,
  target: UserRow,
): Promise<AdminUser> {
  if (target.id === actor.id) {
    throw new ConflictError("you cannot disable your own account");
  }
  if (target.kind !== "human") {
    // Already disabled: its tokens were revoked then, and a second disable
    // would only move the date.
    if (!target.disabledAt) await disableAgent(ctx, actor, target.id);
    return adminUserOf(ctx, target);
  }
  await asLiveAdmin(ctx, actor, target, async (tx, row) => {
    if (!row.disabledAt) {
      await tx
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, row.id));
    }
    await tx.delete(sessions).where(eq(sessions.userId, row.id));
  });
  const agents = await ctx.router
    .system()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.ownerId, target.id));
  ctx.bus.publishCredentials(target.id);
  for (const agent of agents) ctx.bus.publishCredentials(agent.id);
  return adminUserOf(ctx, target);
}

/** A person signs in again (their sessions are gone); an agent needs a fresh
 *  token, as after any agent disable. */
export async function enableAccount(
  ctx: AppContext,
  actor: UserRow,
  target: UserRow,
): Promise<AdminUser> {
  if (target.disabledAt) {
    if (target.kind === "human") {
      await ctx.router
        .system()
        .update(users)
        .set({ disabledAt: null })
        .where(eq(users.id, target.id));
    } else {
      await enableAgent(ctx, actor, target.id);
    }
  }
  return adminUserOf(ctx, target);
}

/** The checks both sign-in routes share, in the order the API states them. */
function assertSignInTarget(
  ctx: AppContext,
  target: UserRow,
  provider: string,
): void {
  const mode = ctx.config.auth.mode;
  if (mode === "single") {
    throw new DomainError(
      400,
      "wrong_auth_mode",
      `sign-ins are bound in oidc and forward modes, but the server runs "${mode}"`,
    );
  }
  if (target.kind !== "human") {
    throw new ValidationFailedError(
      `"${target.login}" is an agent; agents sign in with tokens`,
    );
  }
  if (provider === "single") {
    throw new ValidationFailedError(
      "the single-mode sign-in is not managed here",
    );
  }
}

/**
 * Binds `subject`, replacing whatever this account had under the provider.
 * Never moves it off another account: that is `bind-subject --force` on the
 * shell, or removing it on the holder's page first.
 */
export async function bindAccountIdentity(
  ctx: AppContext,
  target: UserRow,
  provider: string,
  subject: string,
): Promise<AdminUser> {
  assertSignInTarget(ctx, target, provider);
  const configured = configuredProviderIds(ctx.config);
  if (!configured.includes(provider)) {
    throw new ValidationFailedError(
      `"${provider}" is not a provider this server is configured for (${configured.join(", ")})`,
    );
  }
  const db = ctx.router.system();
  try {
    await bindIdentity(db, {
      login: target.login,
      provider,
      subject,
      replace: true,
      move: false,
    });
  } catch (error) {
    if (error instanceof UserAdminError && error.code === "identity_held") {
      throw new IdentityTakenError(
        provider,
        subject,
        error.details.holder ?? "",
      );
    }
    // A first sign-in that created the subject between bindIdentity's check
    // and its insert.
    if (uniqueViolation(error) === IDENTITY_PK) {
      const holder = await db
        .select({ login: users.login })
        .from(userIdentities)
        .innerJoin(users, eq(userIdentities.userId, users.id))
        .where(
          and(
            eq(userIdentities.provider, provider),
            eq(userIdentities.subject, subject),
          ),
        );
      const login = holder[0]?.login;
      if (login !== undefined && login !== target.login) {
        throw new IdentityTakenError(provider, subject, login);
      }
    }
    throw error;
  }
  return adminUserOf(ctx, target);
}

/**
 * Removes the account's sign-in under one provider, including one left under
 * a provider since taken out of the config. Only the caller's own last way
 * in is protected: another account's is the admin's to remove.
 */
export async function unbindAccountIdentity(
  ctx: AppContext,
  actor: UserRow,
  target: UserRow,
  provider: string,
): Promise<AdminUser> {
  assertSignInTarget(ctx, target, provider);
  const db = ctx.router.system();
  const missing = () =>
    new NotFoundError(`"${target.login}" has no ${provider} sign-in`);
  if (target.id === actor.id) {
    try {
      await unlinkOwnIdentity(db, {
        userId: target.id,
        provider,
        configured: configuredProviderIds(ctx.config),
      });
    } catch (error) {
      if (error instanceof NotFoundError) throw missing();
      throw error;
    }
  } else {
    const { removed } = await unbindIdentity(db, {
      login: target.login,
      provider,
    });
    if (removed === null) throw missing();
  }
  return adminUserOf(ctx, target);
}
