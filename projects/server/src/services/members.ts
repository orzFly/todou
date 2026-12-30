import type {
  CapabilityId,
  Member,
  MemberAddInput,
  MemberRole,
} from "@todou/shared";
import { MEMBER_ROLES, roleCovers } from "@todou/shared";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  projectInvites,
  projectInviteUses,
  projectMembers,
  projects,
  users,
} from "../db/system-schema.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors.ts";
import { type ProjectRow, requireCapability } from "./access.ts";
import { canSeeUser, getProjectUserRefs } from "./users.ts";

/**
 * Checked before `ensureAdminSurvives` so a sole admin hears the wall that
 * stays once the project gains a second admin. Instance admins are not exempt:
 * one exempt identity would leave no invariant at all.
 *
 * It reads the target only, never the collateral set, so removing a human does
 * take the caller's own machines with them (T-340) — a machine's membership
 * hangs off its owner's, and following it is not the self-service identity
 * edit this forbids. Nor is an instance admin's own row going up with an
 * agent whose role it does not cover (`raiseOwner`): it gives them nothing
 * they lack.
 */
const SELF_MEMBERSHIP =
  "you cannot change your own membership — ask another admin";

const NO_ADMIN_LEFT = "this would leave the project with no admin at all";

/** One membership row to write. A null role means delete it. */
type Effect = {
  userId: number;
  role: MemberRole | null;
  kind: "human" | "machine";
  /**
   * The row the request actually named, which is created when it is missing.
   * Everything else here is collateral — dragged in because the owner's role
   * moved — and those rows are only ever updated in place. Upserting them
   * would resurrect a membership somebody removed while this write was
   * waiting: `onConflictDoUpdate` on a missing row inserts rather than doing
   * nothing.
   *
   * Also the only row that drags others along, which is what stops a
   * collateral clamp from recursing into a second round of collateral.
   */
  target?: true;
  /** Only for machines: whose ceiling this row answers to. */
  ownerId?: number | null;
  /** On a named machine: its owner asked, as an instance admin (`raiseOwner`). */
  raisesOwner?: true;
  /** An owner's row written by `raiseOwner`, created when it is missing. */
  raised?: true;
};

/** The target of a membership write, as far as picking the rules goes. */
type Target = { row: UserRow | null; capability: CapabilityId };

export async function listMembers(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
): Promise<Member[]> {
  const { project } = await requireCapability(ctx, actor, slug, "member.list");
  const system = ctx.router.system();
  const rows = await system
    .select()
    .from(projectMembers)
    .where(eq(projectMembers.projectId, project.id))
    // Keep join order through profile/role edits; simultaneous joins use the
    // user id, which is unique within the project, to make the order total.
    .orderBy(asc(projectMembers.createdAt), asc(projectMembers.userId));
  const refs = await getProjectUserRefs(system, rows);
  const ceilings = await rolesHere(
    system,
    project.id,
    rows
      .map((r) => refs(project.id, r.userId).owner?.id)
      .filter((id): id is number => id !== undefined),
  );
  return rows.map((row) => {
    const user = refs(project.id, row.userId);
    return {
      user,
      role: row.role,
      created_at: row.createdAt.toISOString(),
      owner_role:
        user.owner === null ? null : (ceilings.get(user.owner.id) ?? null),
    };
  });
}

/**
 * The role each of these users' membership rows gives them here, batched:
 * resolving it per row would be an N+1 on a list that always renders in full.
 *
 * Rows alone, unlike `projectRoleOf`. An instance admin is admin everywhere
 * for as long as they are one, and a role measured against that would outlast
 * it: revoking instance admin writes no membership.
 */
async function rolesHere(
  db: Db,
  projectId: number,
  userIds: number[],
): Promise<Map<number, MemberRole>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ userId: projectMembers.userId, role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        inArray(projectMembers.userId, unique),
      ),
    );
  return new Map(rows.map((row) => [row.userId, row.role]));
}

/** The membership rows of every machine this human owns in this project. */
async function ownedMachinesIn(
  system: Db,
  projectId: number,
  ownerUserId: number,
): Promise<{ userId: number; role: MemberRole }[]> {
  return system
    .select({ userId: projectMembers.userId, role: projectMembers.role })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(users.kind, "machine"),
        eq(users.ownerId, ownerUserId),
      ),
    );
}

/**
 * Which gate this write answers to, decided by **who is being written**, not
 * by what the caller is (T-340): a machine that holds admin here edits
 * memberships exactly as a human admin does.
 *
 * A target that does not exist takes the admin gate. Falling back to the
 * reader one would turn a bad id into a membership-shaped probe any reader
 * could run.
 */
async function targetOf(
  system: Db,
  actor: UserRow,
  userId: number,
  own: CapabilityId,
  other: CapabilityId,
): Promise<Target> {
  const rows = await system.select().from(users).where(eq(users.id, userId));
  const row = rows[0] ?? null;
  const isOwnAgent =
    row !== null && row.kind === "machine" && row.ownerId === actor.id;
  return { row, capability: isOwnAgent ? own : other };
}

export async function setMember(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  userId: number,
  role: MemberRole,
): Promise<void> {
  const system = ctx.router.system();
  const target = await targetOf(
    system,
    actor,
    userId,
    "member.set_own_agent",
    "member.set",
  );
  // The project gate runs before anything is said about the target, so a
  // non-member never learns which user ids exist.
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    target.capability,
  );
  // Ids are handed out in order and anybody may open a project of their own,
  // so adding whoever an id names would let its admin walk the instance's
  // accounts. The caller sees every member here, so a role change passes.
  if (target.row === null || !(await canSeeUser(ctx, actor, target.row))) {
    throw new NotFoundError("user not found");
  }
  if (userId === actor.id) throw new ForbiddenError(SELF_MEMBERSHIP);

  await writeMembership(
    ctx,
    project,
    await plan(ctx, actor, project, target.row, role),
  );
}

export async function removeMember(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  userId: number,
): Promise<void> {
  const system = ctx.router.system();
  const target = await targetOf(
    system,
    actor,
    userId,
    "member.remove_own_agent",
    "member.remove",
  );
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    target.capability,
  );
  // One answer for no such account and for one that is not in here.
  if (target.row === null) throw new NotFoundError("member not found");
  if (userId === actor.id) throw new ForbiddenError(SELF_MEMBERSHIP);

  const held = await system
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, project.id),
        eq(projectMembers.userId, userId),
      ),
    );
  // Asked before anything is deleted, not read off the delete's own count: a
  // human with no row of their own may still own machines that have one, and
  // answering 404 after taking those out would be a refusal that wrote.
  if (held.length === 0) throw new NotFoundError("member not found");

  // A machine's membership is held up by its owner's: with the owner gone
  // there is no ceiling left to judge it against, so the rows go together
  // rather than leaving orphans nobody asked for. Which machines those are is
  // settled under the lock — see `expandCollateral`.
  await writeMembership(ctx, project, [
    { userId, role: null, kind: target.row.kind, target: true },
  ]);
}

/**
 * Add by login (T-340), the only way in for somebody the caller cannot see
 * yet: PUT needs a numeric id they have no way to look up. There is no
 * by-login lookup anywhere else in the product, and this deliberately does
 * not become one.
 */
export async function addMemberByLogin(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: MemberAddInput,
): Promise<Member> {
  // `member.set` first, before the login is so much as read: an admin-only
  // gate ahead of the lookup is the whole reason this endpoint may answer
  // "does this login exist" at all.
  const { project } = await requireCapability(ctx, actor, slug, "member.set");
  const system = ctx.router.system();
  const rows = await system
    .select()
    .from(users)
    .where(eq(users.login, input.login));
  const row = rows[0];
  // Flat, and never a near-miss suggestion: spelling hints would turn one
  // admin's guess into a directory read.
  if (!row) throw new NotFoundError("no such user");
  if (row.id === actor.id) throw new ForbiddenError(SELF_MEMBERSHIP);

  const existing = await system
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, project.id),
        eq(projectMembers.userId, row.id),
      ),
    );
  // Deliberately not PUT's upsert: the verb here is "add", and quietly
  // rewriting an existing role would let one slip demote somebody with
  // nothing on screen to say so. Changing a role is what PUT is for.
  if (existing.length > 0) throw new ConflictError("already a member");

  await writeMembership(
    ctx,
    project,
    await plan(ctx, actor, project, row, input.role),
  );

  const [refs, written, ceilings] = await Promise.all([
    getProjectUserRefs(system, [{ projectId: project.id, userId: row.id }]),
    system
      .select({ createdAt: projectMembers.createdAt })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, project.id),
          eq(projectMembers.userId, row.id),
        ),
      ),
    rolesHere(system, project.id, row.ownerId === null ? [] : [row.ownerId]),
  ]);
  return {
    user: refs(project.id, row.id),
    role: input.role,
    created_at: (written[0]?.createdAt ?? new Date()).toISOString(),
    owner_role:
      row.ownerId === null ? null : (ceilings.get(row.ownerId) ?? null),
  };
}

/**
 * A person entering by an invite link (T-674). `check` decides whether they
 * may and records that they did; see `writeMembership` for when it runs.
 */
export async function joinAsMember(
  ctx: AppContext,
  project: ProjectRow,
  userId: number,
  role: MemberRole,
  check: (tx: Db) => Promise<void>,
): Promise<void> {
  await writeMembership(
    ctx,
    project,
    [{ userId, role, kind: "human", target: true }],
    check,
  );
}

/**
 * The row the request named, and a refusal when the request itself is out of
 * bounds. Refuses rather than adjusting — a role quietly replaced by another
 * is the hardest kind of API behaviour to account for afterwards, and the web
 * page only ever offers legal ones, so this is a guard rail for concurrent
 * edits and direct API calls rather than a normal path.
 *
 * Only the named row: what a role change drags along with it is worked out
 * under the lock, by `expandCollateral`, because a set enumerated out here
 * is a set that can go stale before it is written.
 *
 * This ceiling check is therefore not where the invariant lands — that is
 * `ensureCeilingsHold`. It is here to produce the error a caller can act on,
 * naming the owner and the exact ceiling, which the under-lock pass has no
 * cheap way to phrase.
 */
async function plan(
  ctx: AppContext,
  actor: UserRow,
  project: ProjectRow,
  target: UserRow,
  role: MemberRole,
): Promise<Effect[]> {
  const system = ctx.router.system();
  if (target.kind !== "machine") {
    return [{ userId: target.id, role, kind: "human", target: true }];
  }

  const owner =
    target.ownerId === null ? null : await userById(system, target.ownerId);
  if (owner === null) {
    throw new ConflictError(
      "this machine has no owner, so it has no ceiling here — it can only be removed",
    );
  }
  const named: Effect = {
    userId: target.id,
    role,
    kind: "machine",
    ownerId: owner.id,
    target: true,
  };
  if (owner.id === actor.id && actor.isInstanceAdmin) {
    return [{ ...named, raisesOwner: true }];
  }
  const ceiling = (await rolesHere(system, project.id, [owner.id])).get(
    owner.id,
  );
  if (ceiling === undefined) {
    // An account that can be seen shows its owner with it.
    const visible =
      (await canSeeUser(ctx, actor, target)) ||
      (await canSeeUser(ctx, actor, owner));
    throw new ConflictError(
      `the owner of this machine${visible ? `, @${owner.login},` : ""} is not a member of this project — add them first`,
    );
  }
  if (!roleCovers(ceiling, role)) {
    throw new ConflictError(beyondOwner(`@${owner.login}`, ceiling, role));
  }
  return [named];
}

/** Names both roles, because their order does not explain every refusal. */
const beyondOwner = (owner: string, held: MemberRole, role: MemberRole) =>
  `${owner} is ${held} in this project, and ${role} allows what ${held} does not — a machine can do no more than its owner`;

/** The lowest role that covers each of these; none where one is unknown. */
const lowestCovering = (roles: MemberRole[]): MemberRole | undefined =>
  MEMBER_ROLES.findLast((candidate) =>
    roles.every((role) => roleCovers(candidate, role)),
  );

/**
 * The owner's own row, where the agent they are placing needs it created or
 * raised. An instance admin works in any project without being a member of
 * it, so they alone can place an agent beyond what their row gives. This
 * write brings the row up to the lowest role that covers both the agent's and
 * the one they held. It takes nothing from the owner, and leaves their other
 * agents here covered.
 *
 * Whether they are still an instance admin is read under a lock held to the
 * end of the transaction. Otherwise this could write a row for somebody whose
 * instance admin was revoked while the write waited for the project.
 */
async function raiseOwner(
  tx: Db,
  projectId: number,
  effects: Effect[],
): Promise<Effect[]> {
  const raised: Effect[] = [];
  for (const { raisesOwner, ownerId, role } of effects) {
    if (raisesOwner !== true || ownerId == null || role === null) continue;
    const held = (await rolesHere(tx, projectId, [ownerId])).get(ownerId);
    if (held !== undefined && roleCovers(held, role)) continue;
    const covering = lowestCovering(held === undefined ? [role] : [role, held]);
    const [owner] = await tx
      .select({ isInstanceAdmin: users.isInstanceAdmin })
      .from(users)
      .where(eq(users.id, ownerId))
      .for("share");
    // Left to `ensureCeilingsHold`, which refuses as it would for anybody.
    if (!owner?.isInstanceAdmin || covering === undefined) continue;
    raised.push({
      userId: ownerId,
      role: covering,
      kind: "human",
      raised: true,
    });
  }
  return raised;
}

/**
 * What the named row drags along with it, read under the lock rather than
 * carried in from planning.
 *
 * Enumerating it earlier leaves a hole that has nothing to do with the rows
 * it names and everything to do with the ones it does not: a machine the
 * owner's new role covers is not collateral, so it is absent from the set —
 * and a concurrent write can raise it beyond that role while this one waits
 * for the lock. `ensureCeilingsHold` only judges rows the set contains, so
 * the machine ends up beyond its owner with nothing left to correct it.
 * Re-reading here is the same move as re-reading the ceiling, applied to the
 * other half of the question.
 *
 * It also picks up a machine that joined while this write waited, which an
 * owner's removal then takes with it as it should.
 */
async function expandCollateral(
  tx: Db,
  projectId: number,
  effects: Effect[],
): Promise<Effect[]> {
  const settled = [...effects];
  const present = new Set(effects.map((e) => e.userId));

  for (const effect of effects) {
    if (effect.kind !== "human" || effect.target !== true) continue;
    const machines = await ownedMachinesIn(tx, projectId, effect.userId);

    if (effect.role === null) {
      for (const machine of machines) {
        if (present.has(machine.userId)) continue;
        settled.push({
          userId: machine.userId,
          role: null,
          kind: "machine",
          ownerId: effect.userId,
        });
        present.add(machine.userId);
      }
      continue;
    }

    // Only machines the owner's new role does not cover move, and they get
    // that role. The rest stay where they are: the invariant is a ceiling,
    // and lifting it grants nothing by itself — carrying them up would hand
    // out authority nobody asked for. A reader does not cover guest, so an
    // owner who becomes a reader makes their guest agents readers, whichever
    // side they came from.
    for (const machine of machines) {
      if (present.has(machine.userId)) continue;
      if (roleCovers(effect.role, machine.role)) continue;
      settled.push({
        userId: machine.userId,
        role: effect.role,
        kind: "machine",
        ownerId: effect.userId,
      });
      present.add(machine.userId);
    }
  }
  return settled;
}

async function userById(system: Db, id: number): Promise<UserRow | null> {
  const rows = await system.select().from(users).where(eq(users.id, id));
  return rows[0] ?? null;
}

/**
 * Checked whole, then written whole: the check is worth nothing per row, and
 * worth nothing outside the transaction that acts on it either.
 *
 * The `for update` on the project row is what makes the count the check reads
 * still true when the writes land. Without it two requests each see the same
 * two admins, each conclude one of them may go, and between them they take
 * the last one — the exact failure this card exists to prevent, and not a
 * theoretical one where agents write memberships. Membership writes are the
 * only thing that takes this lock, and they are short.
 *
 * Everything the outcome depends on is settled here, under the lock: which
 * rows come along with the named one, whether any machine would end up beyond
 * its owner, and whether an admin is left. What arrives from outside is only
 * the row the caller asked for.
 *
 * That split is the point. Each of those three read before the lock leaves a
 * different hole, and the one that is easiest to miss is the set itself — a
 * machine that was legal when the set was built is simply absent from it, so
 * a later check has nothing to judge.
 *
 * Deadlock-free by order: the project's row first, and only then rows in
 * `users` — the share lock `raiseOwner` takes on the owner, and the key-share
 * locks foreign keys take on whoever becomes a member or, when a removal
 * takes the project's creator away, its new creator (`reassignCreator`).
 * Other transactions do hold a `users` row against those: changing or
 * disabling an account as an instance admin and unlinking a sign-in take it
 * `for update`, and creating a project takes it `for no key update`. None of
 * them goes on to wait for the row of a project that already exists. A new
 * lock site has to keep that order.
 *
 * `check` is a caller's own condition on the write. It runs under the lock and
 * in the same transaction, ahead of every change: what it throws leaves
 * nothing written, and what it reads stays true until the write has landed.
 */
async function writeMembership(
  ctx: AppContext,
  project: ProjectRow,
  effects: Effect[],
  check?: (tx: Db) => Promise<void>,
): Promise<void> {
  const system = ctx.router.system();
  let settled = effects;
  await system.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, project.id))
      .for("update");
    await check?.(tx);
    settled = [
      ...(await raiseOwner(tx, project.id, effects)),
      ...(await expandCollateral(tx, project.id, effects)),
    ];
    await ensureAdminSurvives(tx, project.id, settled);
    await ensureCeilingsHold(tx, project.id, settled);
    for (const effect of settled) {
      if (effect.role === null) {
        await tx
          .delete(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, project.id),
              eq(projectMembers.userId, effect.userId),
            ),
          );
        if (effect.kind === "human") {
          await closeInvitesTo(tx, project.id, effect.userId);
        }
        continue;
      }
      if (effect.target !== true && effect.raised !== true) {
        // Collateral is updated, never upserted. The row was there when
        // `expandCollateral` read it a few statements ago, and it can still be
        // gone by the time this runs: deleting a child row takes no lock on
        // the parent, so another transaction is free to remove it inside that
        // window. Upserting would then recreate it — undoing somebody's
        // removal in the name of lowering a role.
        //
        // **No test covers this line on its own.** The window is too narrow to
        // open from outside the app, so the criterion that used to guard it
        // only fails when the collateral set is *also* enumerated before the
        // lock; under the current shape, changing this back to an upsert keeps
        // every test green. Do not read that as the branch being unreachable —
        // it is reachable and unguarded, which is the more dangerous of the
        // two. See plan.md 3.4b.
        await tx
          .update(projectMembers)
          .set({ role: effect.role })
          .where(
            and(
              eq(projectMembers.projectId, project.id),
              eq(projectMembers.userId, effect.userId),
            ),
          );
        continue;
      }
      await tx
        .insert(projectMembers)
        .values({
          projectId: project.id,
          userId: effect.userId,
          role: effect.role,
        })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role: effect.role },
        });
    }
    await reassignCreator(
      tx,
      project.id,
      settled.filter((e) => e.role === null).map((e) => e.userId),
    );
  });
  // One event per affected row rather than one for the target: a client that
  // consumes them row by row would otherwise never hear about the collateral.
  for (const effect of settled) {
    ctx.bus.publish(project.id, {
      entity: "member",
      id: effect.userId,
      action: effect.role === null ? "deleted" : "updated",
    });
  }
}

/**
 * No way back in by a link that is there now (T-674): whoever holds one would
 * undo the removal with a click. Every link that may still work gets the row,
 * one whose maker has just lost their role included, since it works again once
 * they have it back. A row that says when they joined is left as it is, and
 * keeps them out as well.
 */
async function closeInvitesTo(
  tx: Db,
  projectId: number,
  userId: number,
): Promise<void> {
  const open = await tx
    .select({ inviteId: projectInvites.id })
    .from(projectInvites)
    .where(
      and(
        eq(projectInvites.projectId, projectId),
        isNull(projectInvites.revokedAt),
        gt(projectInvites.expiresAt, new Date()),
      ),
    );
  if (open.length === 0) return;
  await tx
    .insert(projectInviteUses)
    .values(open.map(({ inviteId }) => ({ inviteId, userId })))
    .onConflictDoNothing();
}

/**
 * A project whose creator has just been removed from it stops counting
 * against their project limit (T-660) and counts against its earliest-joined
 * admin instead, ordered as the 0023 migration orders it; with no admin left
 * it counts against nobody. A changed role leaves it where it was: the
 * creator is still in the project.
 *
 * `removed` holds every account this batch took out, not only the one the
 * request named, so a project an agent created moves on when its owner's
 * removal takes the agent along.
 */
async function reassignCreator(
  tx: Db,
  projectId: number,
  removed: number[],
): Promise<void> {
  if (removed.length === 0) return;
  const earliestAdmin = tx
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.role, "admin"),
      ),
    )
    .orderBy(
      asc(projectMembers.createdAt),
      desc(sql`${users.kind} = 'machine'`),
      asc(projectMembers.userId),
    )
    .limit(1);
  await tx
    .update(projects)
    .set({ createdBy: sql`(${earliestAdmin})` })
    .where(
      and(eq(projects.id, projectId), inArray(projects.createdBy, removed)),
    );
}

/**
 * No machine goes beyond its owner, judged on the rows this transaction holds
 * rather than on the ones planning happened to read. The ceiling is looked up
 * before the lock, so between the two a concurrent write can demote or remove
 * the owner; without this the machine keeps the role the stale ceiling
 * allowed, and nothing later goes back to correct it — the invariant would be
 * broken silently and permanently, which is worse than the refusal.
 *
 * The owner's role after this batch, not before it: demoting a human and
 * clamping their machines is one effect set, and reading the owner's stored
 * row here would judge the machines against the role the owner is leaving.
 */
async function ensureCeilingsHold(
  tx: Db,
  projectId: number,
  effects: Effect[],
): Promise<void> {
  const machines = effects.filter(
    (e): e is Effect & { role: MemberRole } =>
      e.role !== null && e.ownerId !== undefined,
  );
  if (machines.length === 0) return;

  const written = new Map<number, MemberRole>();
  const removed = new Set<number>();
  for (const effect of effects) {
    if (effect.role === null) removed.add(effect.userId);
    else written.set(effect.userId, effect.role);
  }
  const ownerIds = machines
    .map((e) => e.ownerId)
    .filter((id): id is number => id != null);
  const held = await rolesHere(tx, projectId, ownerIds);

  for (const effect of machines) {
    const ownerId = effect.ownerId;
    const ceiling =
      ownerId == null || removed.has(ownerId)
        ? null
        : (written.get(ownerId) ?? held.get(ownerId) ?? null);
    if (ceiling === null) {
      throw new ConflictError(
        "the owner of this machine is not a member of this project — add them first",
      );
    }
    if (!roleCovers(ceiling, effect.role)) {
      throw new ConflictError(beyondOwner("the owner", ceiling, effect.role));
    }
  }
}

/**
 * A project that has an explicit admin keeps one. Judged across the whole
 * effect set rather than the target row, which is what closes the hole the
 * collateral opened (T-340): where a human and their own machine are the only
 * two admins, removing the human passes a per-row check and then takes the
 * machine down with it, leaving nobody.
 *
 * Only membership rows count, as before. An instance admin holds none, so a
 * project whose only admin is one of them already has zero here — it stays
 * writable, because this refuses to go from some to none, not to be none.
 */
async function ensureAdminSurvives(
  system: Db,
  projectId: number,
  effects: Effect[],
): Promise<void> {
  const admins = new Set(
    (
      await system
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.role, "admin"),
          ),
        )
    ).map((row) => row.userId),
  );
  if (admins.size === 0) return;
  for (const effect of effects) {
    if (effect.role === "admin") admins.add(effect.userId);
    else admins.delete(effect.userId);
  }
  if (admins.size === 0) throw new ConflictError(NO_ADMIN_LEFT);
}
