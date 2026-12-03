import {
  type MyProjectCreation,
  ProjectCreationSettings,
  type UserProjectLimit,
} from "@todou/shared";
import { count, eq, or } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { Db } from "../db/driver.ts";
import {
  projects,
  systemSettings,
  userProjectLimits,
  users,
} from "../db/system-schema.ts";
import {
  ProjectCreationRestrictedError,
  ProjectLimitReachedError,
} from "../errors.ts";

const SETTING = "project_creation";

/** How every deployment behaved before the setting existed (T-660). */
const DEFAULT_SETTINGS: ProjectCreationSettings = {
  who: "everyone",
  per_user_limit: null,
};

/**
 * Read on every creation rather than cached, so a change made through one
 * process holds in every other at once. A stored value that fails the schema
 * can only come from a hand edit of the database; it fails the request rather
 * than being read as some default, which would be a guess about what was meant.
 */
export async function readProjectCreationSettings(
  db: Db,
): Promise<ProjectCreationSettings> {
  const rows = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, SETTING));
  const row = rows[0];
  if (row === undefined) return DEFAULT_SETTINGS;
  const parsed = ProjectCreationSettings.safeParse(row.value);
  if (!parsed.success) {
    throw new Error(
      `system_settings.${SETTING} does not match its schema; overwrite it with PUT /api/admin/project-creation`,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

export async function writeProjectCreationSettings(
  db: Db,
  value: ProjectCreationSettings,
): Promise<ProjectCreationSettings> {
  await db
    .insert(systemSettings)
    .values({ key: SETTING, value })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value } });
  return value;
}

async function overrideOf(
  db: Db,
  userId: number,
): Promise<{ projectLimit: number | null } | undefined> {
  const rows = await db
    .select({ projectLimit: userProjectLimits.projectLimit })
    .from(userProjectLimits)
    .where(eq(userProjectLimits.userId, userId));
  return rows[0];
}

export async function readUserProjectLimit(
  db: Db,
  userId: number,
): Promise<UserProjectLimit> {
  const row = await overrideOf(db, userId);
  return { override: row === undefined ? null : { limit: row.projectLimit } };
}

export async function writeUserProjectLimit(
  db: Db,
  userId: number,
  value: UserProjectLimit,
): Promise<UserProjectLimit> {
  if (value.override === null) {
    await db
      .delete(userProjectLimits)
      .where(eq(userProjectLimits.userId, userId));
    return value;
  }
  const projectLimit = value.override.limit;
  await db
    .insert(userProjectLimits)
    .values({ userId, projectLimit })
    .onConflictDoUpdate({
      target: userProjectLimits.userId,
      set: { projectLimit },
    });
  return value;
}

/**
 * The account a creation is judged against: an agent's owner, or the caller.
 * Every rule follows the owner, or running several agents would multiply a
 * person's limit. An agent with no owner answers for itself.
 */
export async function accountableOf(db: Db, actor: UserRow): Promise<UserRow> {
  if (actor.kind !== "machine" || actor.ownerId === null) return actor;
  const rows = await db.select().from(users).where(eq(users.id, actor.ownerId));
  const owner = rows[0];
  if (owner === undefined) {
    throw new Error(`agent ${actor.login} names an owner that does not exist`);
  }
  return owner;
}

/**
 * Projects counted against `userId`: those recorded as created by them or by
 * any of their agents. Deleting a project deletes its row, so the count
 * falls without anything else having to happen.
 */
export async function countProjectsOf(db: Db, userId: number): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(projects)
    .innerJoin(users, eq(users.id, projects.createdBy))
    .where(or(eq(users.id, userId), eq(users.ownerId, userId)));
  return rows[0]?.n ?? 0;
}

const ALLOWED: MyProjectCreation = {
  allowed: true,
  reason: null,
  limit: null,
  used: null,
};

async function evaluate(
  db: Db,
  actor: UserRow,
  opts: { lock: boolean },
): Promise<{ verdict: MyProjectCreation; accountable: UserRow }> {
  const accountable = await accountableOf(db, actor);
  // First, so an instance admin never waits on the lock below, and never
  // reads a setting a hand edit may have broken.
  if (accountable.isInstanceAdmin) return { verdict: ALLOWED, accountable };
  const settings = await readProjectCreationSettings(db);
  // Before the override is read: "instance admins only" is not something an
  // override can open for one person.
  if (settings.who === "admins") {
    return {
      verdict: {
        allowed: false,
        reason: "admins_only",
        limit: null,
        used: null,
      },
      accountable,
    };
  }
  const override = await overrideOf(db, accountable.id);
  const limit =
    override === undefined ? settings.per_user_limit : override.projectLimit;
  if (limit === null) return { verdict: ALLOWED, accountable };
  if (opts.lock) {
    // Concurrent creations by one person queue here, and each counts after
    // the one before it has committed, so none can take the count past the
    // limit. NO KEY UPDATE rather than UPDATE: the stronger lock conflicts
    // with the KEY SHARE a foreign key check takes, and would stall every
    // write that merely references this account — a comment, a membership —
    // for as long as this transaction runs.
    await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, accountable.id))
      .for("no key update");
  }
  const used = await countProjectsOf(db, accountable.id);
  return {
    verdict: {
      allowed: used < limit,
      reason: used < limit ? null : "limit_reached",
      limit,
      used,
    },
    accountable,
  };
}

/**
 * Whether `actor` may create a project now, and why not (T-660). The same
 * judgement `assertMayCreateProject` makes; `lock` only belongs inside the
 * transaction that goes on to insert the project.
 */
export async function evaluateProjectCreation(
  db: Db,
  actor: UserRow,
  opts: { lock: boolean },
): Promise<MyProjectCreation> {
  return (await evaluate(db, actor, opts)).verdict;
}

/**
 * Throws unless `actor` may create a project. Must run inside the system
 * database transaction that then inserts the registry row, ahead of anything
 * said about the slug: someone who may not create a project must not learn
 * through this route which slugs are taken.
 */
export async function assertMayCreateProject(
  db: Db,
  actor: UserRow,
): Promise<void> {
  const { verdict, accountable } = await evaluate(db, actor, { lock: true });
  if (verdict.allowed) return;
  if (verdict.reason === "admins_only") {
    throw new ProjectCreationRestrictedError();
  }
  throw new ProjectLimitReachedError(
    verdict.limit ?? 0,
    verdict.used ?? 0,
    accountable.id === actor.id ? undefined : accountable.login,
  );
}
