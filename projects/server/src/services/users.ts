import type { Me, PublicUser, UserProjects, UserRef } from "@todou/shared";
import { cardScoped, ROLE_RANK } from "@todou/shared";
import { and, count, eq, inArray, type SQL } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { projectMembers, projects, users } from "../db/system-schema.ts";
import { NotFoundError } from "../errors.ts";
import { accessibleProjectRows } from "./access.ts";
import { toProjectBrief } from "./projects.ts";

type OwnerRef = { id: number; login: string } | null;

function avatarUrlOf(row: UserRow): string | null {
  if (!row.avatarKey) return null;
  // Each upload gets a fresh storage key, so its tail works as a cache
  // buster: the URL changes exactly when the image does.
  const version = row.avatarKey.split("/").pop()?.slice(0, 8) ?? "0";
  return `/api/users/${row.id}/avatar?v=${version}`;
}

export function toUserRef(row: UserRow, owner: OwnerRef): UserRef {
  return {
    id: row.id,
    login: row.login,
    display_name: row.displayName,
    kind: row.kind,
    avatar_url: avatarUrlOf(row),
    owner,
  };
}

export function toMe(row: UserRow, owner: OwnerRef): Me {
  return {
    ...toUserRef(row, owner),
    email: row.email,
    is_instance_admin: row.isInstanceAdmin,
    created_at: row.createdAt.toISOString(),
  };
}

/**
 * The row every new agent starts as — whether an owner creates it or an
 * act-as request creates it on first use (T-693). Lets a unique-violation on
 * the login propagate: each caller decides what a lost race means.
 */
export async function insertAgent(
  db: Db,
  ownerId: number,
  login: string,
  displayName: string,
): Promise<UserRow> {
  const inserted = await db
    .insert(users)
    .values({ kind: "machine", login, displayName, ownerId })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("agent insert returned no row");
  return row;
}

export async function ownerRefOf(db: Db, row: UserRow): Promise<OwnerRef> {
  if (row.ownerId === null) return null;
  const rows = await db
    .select({ id: users.id, login: users.login })
    .from(users)
    .where(eq(users.id, row.ownerId));
  return rows[0] ?? null;
}

/**
 * The account `{ref}` names, by id when all digits and by login otherwise
 * (T-373), or 404. Says nothing about who may look: callers that answer to
 * anyone but an instance admin go through `resolveVisibleUser`.
 */
export async function findUserByRef(db: Db, ref: string): Promise<UserRow> {
  const numeric = /^\d{1,15}$/.test(ref);
  const rows = await db
    .select()
    .from(users)
    .where(numeric ? eq(users.id, Number(ref)) : eq(users.login, ref));
  const row = rows[0];
  if (row === undefined) throw new NotFoundError("user not found");
  return row;
}

/**
 * Whether `actor` may see `row`'s login, name and avatar: they share a
 * project, or it is the caller themself, an agent of theirs, or anybody at
 * all for an instance admin.
 */
export async function canSeeUser(
  ctx: AppContext,
  actor: UserRow,
  row: UserRow,
): Promise<boolean> {
  // Widening to the owner exposes nothing: `GET /agents` already returns a
  // superset of this row's fields. The `kind` guard holds that true —
  // `owner_id` is bound to machine accounts by `createAgent`, not by schema.
  const ownAgent = row.kind === "machine" && row.ownerId === actor.id;
  if (row.id === actor.id || actor.isInstanceAdmin || ownAgent) return true;
  const system = ctx.router.system();
  // "Shares at least one project": two membership reads, no join needed —
  // the caller's set is small and the question is only whether the two
  // sets intersect at all.
  // A card-scoped seat (T-788) does not count: that caller cannot list the
  // project's members, so sharing it must not let them look one up.
  const mine = (
    await system
      .select({
        projectId: projectMembers.projectId,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .where(eq(projectMembers.userId, actor.id))
  )
    .filter((m) => !cardScoped(m.role))
    .map((m) => m.projectId);
  if (mine.length === 0) return false;
  const shared = await system
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.userId, row.id),
        inArray(projectMembers.projectId, mine),
      ),
    )
    .limit(1);
  return shared.length > 0;
}

/**
 * The account `{ref}` names, by id when all digits and by login otherwise
 * (T-373), or 404 — both for an account that does not exist and for one the
 * caller may not see, so the ref cannot be used to probe whether a login is
 * real.
 *
 * Every `/users/{ref}/*` route resolves through here, so a subject the
 * reader cannot see never reaches a handler that would go on to list
 * something about them.
 */
export async function resolveVisibleUser(
  ctx: AppContext,
  actor: UserRow,
  ref: string,
): Promise<UserRow> {
  const row = await findUserByRef(ctx.router.system(), ref);
  // Same 404 for "cannot see" as for "does not exist": the endpoint must
  // not be usable to probe whether a login is real.
  if (!(await canSeeUser(ctx, actor, row))) {
    throw new NotFoundError("user not found");
  }
  return row;
}

/** One account's public identity, by id or by login (T-373). */
export async function getPublicUser(
  ctx: AppContext,
  actor: UserRow,
  ref: string,
): Promise<PublicUser> {
  const row = await resolveVisibleUser(ctx, actor, ref);
  const owner = await ownerRefOf(ctx.router.system(), row);
  return {
    ...toUserRef(row, owner),
    created_at: row.createdAt.toISOString(),
    project_count: await countUserProjects(ctx, actor, row),
  };
}

/**
 * The subject's seats in projects the viewer can read. The list and its count
 * both ask through here: the count goes out with the account itself, where a
 * wider answer would tell of projects the list keeps from the viewer.
 */
async function readableSeats(
  ctx: AppContext,
  viewer: UserRow,
  subject: UserRow,
): Promise<SQL | undefined> {
  const readable = await accessibleProjectRows(ctx, viewer);
  return and(
    eq(projectMembers.userId, subject.id),
    inArray(
      projectMembers.projectId,
      readable.map((p) => p.id),
    ),
  );
}

/** How many items `listUserProjects` returns. */
async function countUserProjects(
  ctx: AppContext,
  viewer: UserRow,
  subject: UserRow,
): Promise<number> {
  const [row] = await ctx.router
    .system()
    .select({ n: count() })
    .from(projectMembers)
    .where(await readableSeats(ctx, viewer, subject));
  return row?.n ?? 0;
}

/**
 * The projects the subject holds a seat in, narrowed to the ones the
 * **caller** can read (T-374). The subject's own readable set never enters
 * this, so the page cannot report that they work somewhere the caller has
 * no access to.
 *
 * Membership rows only. An instance admin is admin everywhere without
 * holding a row (`projectRoleOf`'s rule) and so reads as a member of
 * nothing here: this answers "where does this person hold a seat", and
 * widening it to every project on the deployment would bury the handful
 * they actually work in.
 */
export async function listUserProjects(
  ctx: AppContext,
  viewer: UserRow,
  subject: UserRow,
): Promise<UserProjects> {
  const rows = await ctx.router
    .system()
    .select({
      role: projectMembers.role,
      createdAt: projectMembers.createdAt,
      project: projects,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(await readableSeats(ctx, viewer, subject));
  return {
    items: rows
      .map((r) => ({
        project: toProjectBrief(r.project),
        role: r.role,
        created_at: r.createdAt.toISOString(),
      }))
      // Role rank descending, then slug — the order `listAgentMemberships`
      // produces, so the codebase keeps one answer for how a membership
      // list is sorted.
      .sort(
        (a, b) =>
          ROLE_RANK[b.role] - ROLE_RANK[a.role] ||
          a.project.slug.localeCompare(b.project.slug),
      ),
  };
}

/**
 * Whoever wrote a line whose author this reader may not be told (T-1055).
 * Shaped like any account, because a client older than `hidden` reads the
 * name off it: the login is one no account can hold, the id one none reaches.
 */
export const hiddenUserRef: UserRef = {
  id: Number.MAX_SAFE_INTEGER,
  login: "(hidden)",
  display_name: "Someone",
  kind: "human",
  avatar_url: null,
  owner: null,
  hidden: true,
};

const ghostRef = (id: number): UserRef => ({
  id,
  login: "ghost",
  display_name: "Deleted user",
  kind: "human",
  avatar_url: null,
  owner: null,
});

async function ownersOf(
  db: Db,
  rows: UserRow[],
): Promise<(row: UserRow) => OwnerRef> {
  const ownerIds = [
    ...new Set(
      rows.map((r) => r.ownerId).filter((v): v is number => v !== null),
    ),
  ];
  const owners = new Map<number, { id: number; login: string }>();
  if (ownerIds.length > 0) {
    for (const o of await db
      .select({ id: users.id, login: users.login })
      .from(users)
      .where(inArray(users.id, ownerIds))) {
      owners.set(o.id, o);
    }
  }
  return (row) =>
    row.ownerId === null ? null : (owners.get(row.ownerId) ?? null);
}

/**
 * Batch-resolve user references. Unknown ids become ghost refs so deleted
 * accounts never break historical data. Anything read inside a project goes
 * through `getProjectUserRefs` instead, which also says who is a guest there.
 */
export async function getUserRefs(
  db: Db,
  ids: number[],
): Promise<Map<number, UserRef>> {
  const unique = [...new Set(ids)];
  const result = new Map<number, UserRef>();
  if (unique.length === 0) return result;

  const rows = await db.select().from(users).where(inArray(users.id, unique));
  const ownerOf = await ownersOf(db, rows);
  for (const row of rows) result.set(row.id, toUserRef(row, ownerOf(row)));
  for (const id of unique) {
    if (!result.has(id)) result.set(id, ghostRef(id));
  }
  return result;
}

export type ProjectUser = { projectId: number; userId: number };
export type ProjectUserRefs = (projectId: number, userId: number) => UserRef;

/**
 * `getUserRefs` for what a project shows: `guest` is set on an account that
 * is a guest there right now, whatever it was when it wrote the text (T-1024).
 *
 * Keyed by the pair because one page can span projects — the cross-project
 * activity, the inbox — and an account can be a guest in one of them only.
 * The seats join the accounts' own query, so this costs no more statements
 * than `getUserRefs` does.
 */
export async function getProjectUserRefs(
  db: Db,
  pairs: ProjectUser[],
): Promise<ProjectUserRefs> {
  if (pairs.length === 0) return (_projectId, userId) => ghostRef(userId);
  const rows = await db
    .select({ user: users, guestIn: projectMembers.projectId })
    .from(users)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.userId, users.id),
        eq(projectMembers.role, "guest"),
        inArray(projectMembers.projectId, [
          ...new Set(pairs.map((p) => p.projectId)),
        ]),
      ),
    )
    .where(inArray(users.id, [...new Set(pairs.map((p) => p.userId))]));

  // One row per seat the join found, so an account can come back repeated.
  const byId = new Map(rows.map((r) => [r.user.id, r.user]));
  const guestIn = new Map<number, Set<number>>();
  for (const { user, guestIn: projectId } of rows) {
    if (projectId === null) continue;
    const seats = guestIn.get(user.id) ?? new Set();
    guestIn.set(user.id, seats.add(projectId));
  }
  const ownerOf = await ownersOf(db, [...byId.values()]);

  return (projectId, userId) => {
    const row = byId.get(userId);
    if (row === undefined) return ghostRef(userId);
    const ref = toUserRef(row, ownerOf(row));
    return guestIn.get(userId)?.has(projectId) ? { ...ref, guest: true } : ref;
  };
}
