import type { AdminProject } from "@todou/shared";
import { asc, count, inArray } from "drizzle-orm";
import type { AppContext } from "../bootstrap.ts";
import { projectMembers, projects, users } from "../db/system-schema.ts";
import { toProjectBrief } from "./projects.ts";
import { toUserRef } from "./users.ts";

/**
 * Every project, for Administration → Projects (T-909): whom each counts
 * against and how many members it has. Four queries whatever the number of
 * projects — the projects, member counts, their creators, and the creators'
 * owners.
 */
export async function listAdminProjects(
  ctx: AppContext,
): Promise<AdminProject[]> {
  const system = ctx.router.system();
  const rows = await system.select().from(projects).orderBy(asc(projects.id));
  const counts = await system
    .select({ projectId: projectMembers.projectId, n: count() })
    .from(projectMembers)
    .groupBy(projectMembers.projectId);
  const countById = new Map(counts.map((c) => [c.projectId, Number(c.n)]));
  const creatorIds = [
    ...new Set(
      rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
    ),
  ];
  const creators =
    creatorIds.length === 0
      ? []
      : await system.select().from(users).where(inArray(users.id, creatorIds));
  const ownerIds = [
    ...new Set(
      creators.flatMap((c) => (c.ownerId === null ? [] : [c.ownerId])),
    ),
  ];
  const owners =
    ownerIds.length === 0
      ? []
      : await system
          .select({ id: users.id, login: users.login })
          .from(users)
          .where(inArray(users.id, ownerIds));
  const ownerById = new Map(owners.map((o) => [o.id, o]));
  const creatorById = new Map(
    creators.map((c) => [
      c.id,
      toUserRef(
        c,
        c.ownerId === null ? null : (ownerById.get(c.ownerId) ?? null),
      ),
    ]),
  );
  return rows.map((row) => ({
    ...toProjectBrief(row),
    created_at: row.createdAt.toISOString(),
    created_by:
      row.createdBy === null ? null : (creatorById.get(row.createdBy) ?? null),
    member_count: countById.get(row.id) ?? 0,
  }));
}
