import { rm } from "node:fs/promises";
import type {
  AdminProject,
  MemberRole,
  Project,
  ProjectBrief,
  ProjectCreateInput,
  ProjectUpdateInput,
} from "@todou/shared";
import { CANONICAL_STATUSES, parseRefLocator } from "@todou/shared";
import { and, asc, count, desc, eq, inArray, like, ne, or } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import { uniqueViolation } from "../auth/provision.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  attachments,
  autolinks,
  comments,
  insightsSettings,
  issueEvents,
  issueMentions,
  issueMetadata,
  issueMutes,
  issueReads,
  issues,
  labels,
  pendingUploads,
  projectMeta,
  readFrontiers,
  refFormats,
  revisions,
  specVersionFiles,
  specVersions,
  statuses,
} from "../db/project-schema.ts";
import {
  projectMembers,
  projects,
  slugHistory,
  users,
} from "../db/system-schema.ts";
import {
  ConflictError,
  SlugReservedError,
  ValidationFailedError,
} from "../errors.ts";
import { type ProjectRow, requireCapability, routeInfoOf } from "./access.ts";
import { announceBlockChanges, reevaluateProjectBlocks } from "./blocks.ts";
import { markPendingMirror } from "./pending-mirror.ts";
import { assertMayCreateProject } from "./project-creation.ts";
import { mirrorRefFormat } from "./reference-directory.ts";
import {
  type BlobReapEntry,
  enlistBlobs,
  reapBlobs,
  UPLOAD_GC_MIN_AGE_HOURS,
} from "./storage-admin.ts";
import { toUserRef } from "./users.ts";

/**
 * Every table holding a project's rows, in the order a deletion empties
 * them: `issues` first so its cascades run, then the rest. The tables the
 * cascade already reached are still named, so that the list can be checked
 * against the schema whole. `revisions` has no key to cascade along at all.
 */
export const PROJECT_OWNED_TABLES = [
  issues,
  comments,
  issueEvents,
  issueMetadata,
  issueReads,
  issueMutes,
  issueMentions,
  revisions,
  specVersions,
  specVersionFiles,
  attachments,
  pendingUploads,
  labels,
  autolinks,
  refFormats,
  readFrontiers,
  insightsSettings,
  statuses,
  projectMeta,
] as const;

/**
 * The icon's URL, or null. Minted with the project's **id** although the
 * route also answers to a slug: a slug can be renamed away, and stored links
 * have been id-anchored since T-266. Accept broadly, write narrowly.
 */
export function projectIconUrlOf(row: ProjectRow): string | null {
  if (!row.iconKey) return null;
  // A fresh key per upload, so the tail cache-busts: the URL changes exactly
  // when the image does.
  const version = row.iconKey.split("/").pop()?.slice(0, 8) ?? "0";
  return `/api/projects/${row.id}/icon?v=${version}`;
}

/** Enough of a project to name it, link to it, and draw it. */
export function toProjectBrief(row: ProjectRow): ProjectBrief {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    icon_url: projectIconUrlOf(row),
  };
}

export function toProject(row: ProjectRow, viewerRole?: MemberRole): Project {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    created_at: row.createdAt.toISOString(),
    icon_url: projectIconUrlOf(row),
    ...(viewerRole === undefined ? {} : { viewer_role: viewerRole }),
  };
}

/**
 * The one refusal a slug held by someone else gets, whether it is held now,
 * held by a project we only route to, or lost to a concurrent write. Every
 * path shares it because any difference between them tells a caller which
 * slugs a private project uses and used (T-662).
 */
function slugTakenError(slug: string): ConflictError {
  return new ConflictError(`slug "${slug}" is already taken`);
}

/**
 * The three states a target slug can be in, as one check shared by creation
 * and rename: held by someone else (409), held by nobody but still routing
 * to a previous holder (409 unless reclaimed), or free. "Free" includes a
 * slug this very project used to hold, so renaming A→B→A needs no ceremony.
 *
 * Only someone who can read the previous holder learns that the slug is
 * reserved rather than taken: everyone else gets the plain "taken" refusal,
 * so the slug's history stays as private as the project it points to.
 */
async function checkSlugAvailable(
  system: Db,
  actor: UserRow,
  slug: string,
  forProjectId: number | null,
  reclaim: boolean,
): Promise<void> {
  const current = await system
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.slug, slug));
  const holder = current[0];
  if (holder !== undefined) {
    if (holder.id === forProjectId) return;
    throw slugTakenError(slug);
  }
  if (reclaim) return;
  const previous = await system
    .select({ projectId: slugHistory.projectId })
    .from(slugHistory)
    .where(eq(slugHistory.slug, slug))
    .orderBy(desc(slugHistory.effectiveFrom), desc(slugHistory.id))
    .limit(1);
  const last = previous[0];
  if (last === undefined || last.projectId === forProjectId) return;
  if (await canSeeProject(system, actor, last.projectId)) {
    throw new SlugReservedError(slug);
  }
  throw slugTakenError(slug);
}

/**
 * The membership test `rolesByProject` makes, on the handle the caller is
 * already using: inside the colocated create that is a transaction, and a
 * second handle beside it would wait on it.
 */
async function canSeeProject(
  system: Db,
  actor: UserRow,
  projectId: number,
): Promise<boolean> {
  if (actor.isInstanceAdmin) return true;
  const rows = await system
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, actor.id),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Everything a new project owns beyond its registry row, split by tier: the
 * system database holds the slug history and the memberships, the project's
 * own database the rest. Taking both handles as parameters is what lets a
 * colocated create pass the same transaction twice.
 */
async function seedProject(
  system: Db,
  db: Db,
  row: ProjectRow,
  input: ProjectCreateInput,
  actor: UserRow,
): Promise<void> {
  // Anchored at createdAt for the same reason the ref format is: the
  // history has to cover every instant this project could hold content.
  await system.insert(slugHistory).values({
    projectId: row.id,
    slug: row.slug,
    effectiveFrom: row.createdAt,
  });
  const seeded = await db
    .insert(statuses)
    .values(
      CANONICAL_STATUSES.map((s, i) => ({
        projectId: row.id,
        name: s.name,
        category: s.category,
        color: s.color,
        position: i,
        isDefault: s.is_default ?? false,
      })),
    )
    .returning({ id: statuses.id, name: statuses.name });
  const clearName = CANONICAL_STATUSES.find((s) => s.block_clear)?.name;
  await db
    .insert(projectMeta)
    .values({
      projectId: row.id,
      blockClearStatusId: seeded.find((s) => s.name === clearName)?.id ?? null,
    })
    .onConflictDoNothing();
  // Anchored at the registry row's own createdAt, not now(): the history
  // then covers every instant the project could already hold content.
  if (input.ref_prefix != null) {
    await db.insert(refFormats).values({
      projectId: row.id,
      prefix: input.ref_prefix,
      effectiveFrom: row.createdAt,
    });
  }
  // A machine creating a project brings its owner in as admin alongside it
  // (T-340). Creation is the one path that writes a membership row without
  // going through the ceiling checks, so without this a machine holding a
  // PAT could make itself an admin of a project its owner has no role in —
  // the invariant broken at the moment of birth. Writing the owner's row
  // instead of refusing the create keeps every existing caller working, and
  // leaves the project with a human admin rather than a lone machine whose
  // role nobody is left able to change.
  //
  // No guard on the actor's kind, deliberately: a machine has always been
  // able to create projects here, and taking that away belongs to a card
  // that can go and look at who would break.
  await system.insert(projectMembers).values(
    actor.kind === "machine" && actor.ownerId !== null
      ? [
          { projectId: row.id, userId: actor.id, role: "admin" as const },
          {
            projectId: row.id,
            userId: actor.ownerId,
            role: "admin" as const,
          },
        ]
      : [{ projectId: row.id, userId: actor.id, role: "admin" as const }],
  );
  if (input.ref_prefix != null) {
    await mirrorRefFormat(system, row.id, {
      prefix: input.ref_prefix,
      effectiveFrom: row.createdAt,
    });
  }
}

/**
 * The registry insert, with the unique index's verdict translated: the
 * availability check races anyone creating the same slug concurrently, so a
 * lost race has to surface as a 409 rather than a 500.
 */
async function insertRegistryRow(
  system: Db,
  actor: UserRow,
  input: ProjectCreateInput,
): Promise<ProjectRow> {
  const inserted = await system
    .insert(projects)
    .values({
      slug: input.slug,
      name: input.name,
      description: input.description,
      createdBy: actor.id,
    })
    .returning()
    .catch((cause: unknown) => {
      if (uniqueViolation(cause) === null) throw cause;
      throw slugTakenError(input.slug);
    });
  const row = inserted[0];
  if (!row) throw new Error("project insert returned no row");
  return row;
}

export async function createProject(
  ctx: AppContext,
  actor: UserRow,
  input: ProjectCreateInput,
): Promise<Project> {
  const system = ctx.router.system();

  if (ctx.router.newProjectSharesSystemDatabase()) {
    // No `provision` call: for a project resolving to the system database it
    // makes the same comparison and returns without a statement, and calling
    // it from inside the transaction would take a second handle.
    const created = await system.transaction(async (tx) => {
      await assertMayCreateProject(tx, actor);
      await checkSlugAvailable(
        tx,
        actor,
        input.slug,
        null,
        input.reclaim ?? false,
      );
      const row = await insertRegistryRow(tx, actor, input);
      // The transaction is only sound while both tiers are this one
      // database; a route that says otherwise means rolling the whole
      // create back beats writing project rows into the system tier.
      if (!ctx.router.sharesSystemDatabase(routeInfoOf(row))) {
        throw new Error("project routed out of the system database mid-create");
      }
      await seedProject(tx, tx, row, input, actor);
      return row;
    });
    // After the commit: a subscriber that reacts by reading the project has
    // to find it there.
    ctx.bus.publish(created.id, {
      entity: "project",
      id: created.id,
      action: "created",
    });
    return toProject(created);
  }

  // One short transaction, so the limit's lock is held from the count to the
  // insert it vouches for and released before the database is provisioned,
  // which takes seconds.
  const row = await system.transaction(async (tx) => {
    await assertMayCreateProject(tx, actor);
    await checkSlugAvailable(
      tx,
      actor,
      input.slug,
      null,
      input.reclaim ?? false,
    );
    // The check above races anyone creating the same slug concurrently; the
    // unique index is what actually decides, so translate its verdict rather
    // than letting a lost race surface as a 500.
    return insertRegistryRow(tx, actor, input);
  });

  try {
    const db = await ctx.router.provision(routeInfoOf(row));
    // Before the authoritative write, and only when there is a prefix to
    // mirror at all (T-511). Inside this try on purpose: a mark that fails
    // must still reach the compensating delete below, or the failed create
    // leaves a registry row with no database behind it. It adds no catch of
    // its own — a failure here is a 5xx, same as any other step.
    if (input.ref_prefix != null) await markPendingMirror(ctx, row);
    await seedProject(system, db, row, input, actor);
  } catch (cause) {
    // Cross-database creation cannot be one transaction; compensate by
    // removing the registry row so the failed project is unroutable.
    await system.delete(projects).where(eq(projects.id, row.id));
    throw cause;
  }

  ctx.bus.publish(row.id, {
    entity: "project",
    id: row.id,
    action: "created",
  });
  return toProject(row);
}

/**
 * Retired slugs that still route to this project, oldest first. A slug this
 * project gave up and somebody else has since taken is not listed: it no
 * longer comes here, so offering it as an alias would be a lie.
 */
export async function formerSlugsOf(
  system: Db,
  project: ProjectRow,
): Promise<string[]> {
  const mine = await system
    .select({ slug: slugHistory.slug, at: slugHistory.effectiveFrom })
    .from(slugHistory)
    .where(eq(slugHistory.projectId, project.id))
    .orderBy(asc(slugHistory.effectiveFrom), asc(slugHistory.id));
  const heldAt = new Map<string, Date>();
  for (const row of mine) {
    if (row.slug !== project.slug) heldAt.set(row.slug, row.at);
  }
  if (heldAt.size === 0) return [];
  const candidates = [...heldAt.keys()];
  const latest = await system
    .select({
      slug: slugHistory.slug,
      projectId: slugHistory.projectId,
    })
    .from(slugHistory)
    .where(inArray(slugHistory.slug, candidates))
    .orderBy(desc(slugHistory.effectiveFrom), desc(slugHistory.id));
  const holderOf = new Map<string, number>();
  for (const row of latest) {
    if (!holderOf.has(row.slug)) holderOf.set(row.slug, row.projectId);
  }
  return candidates
    .filter((slug) => holderOf.get(slug) === project.id)
    .sort(
      (a, b) =>
        (heldAt.get(a) as Date).getTime() - (heldAt.get(b) as Date).getTime(),
    );
}

export async function listProjects(
  ctx: AppContext,
  user: UserRow,
): Promise<Project[]> {
  const system = ctx.router.system();
  const memberships = await system
    .select({ projectId: projectMembers.projectId, role: projectMembers.role })
    .from(projectMembers)
    .where(eq(projectMembers.userId, user.id));
  // An instance admin is an admin everywhere without a membership row, so
  // every project is theirs to list; `viewer_is_member` (T-909) tells the
  // ones they joined apart, for the surfaces that list only those.
  if (user.isInstanceAdmin) {
    const joined = new Set(memberships.map((m) => m.projectId));
    return (await system.select().from(projects)).map((row) => ({
      ...toProject(row, "admin"),
      viewer_is_member: joined.has(row.id),
    }));
  }
  const ids = memberships.map((m) => m.projectId);
  if (ids.length === 0) return [];
  const roleById = new Map(memberships.map((m) => [m.projectId, m.role]));
  const rows = await system
    .select()
    .from(projects)
    .where(inArray(projects.id, ids));
  return rows.map((row) => ({
    ...toProject(row, roleById.get(row.id)),
    viewer_is_member: true,
  }));
}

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

/**
 * `todou#` autolinks — and `todou/`, `todou/#`, `todou/T-` — claim the
 * same tokens as the slug `todou`, and the
 * qualified form wins — so a rename into a slug some project already
 * autolinks would silently kill that rule. The mirror check lives in
 * reference-config.ts, which refuses the autolink when the slug exists
 * first. Rules live in each project's own database, and failing to read one
 * costs different amounts: a query that errors forfeits only that database's
 * verdict, while a database that will not open at all forfeits the whole
 * pass. Either way the worst case is one autolink rule going quietly
 * inactive until the shadowing slug is renamed away again, which is why the
 * check is allowed to give up — it is a guard rail, not a security boundary.
 * It asks every project in the registry rather than the ones the caller can
 * see, because an autolink in a project they cannot read is shadowed just
 * the same.
 */
async function assertNoAutolinkShadow(
  ctx: AppContext,
  newSlug: string,
): Promise<void> {
  const rows = await ctx.router.system().select().from(projects);
  const verdicts = await ctx.router
    .perDatabase(rows, routeInfoOf, async (db, group) => {
      try {
        const hits = await db
          .select({ prefix: autolinks.prefix })
          .from(autolinks)
          .where(
            and(
              or(
                inArray(autolinks.prefix, [
                  `${newSlug}#`,
                  `${newSlug}/`,
                  `${newSlug}/#`,
                ]),
                // A slug is `[a-z0-9-]` only, so nothing in it needs
                // escaping. The LIKE is wider than the shape — `todou/x-`
                // matches too — and the grammar below narrows it.
                like(autolinks.prefix, `${newSlug}/%-`),
              ),
              // Narrowing to the group's own projects is not redundant with
              // asking their database: `deleteProject` leaves autolinks
              // behind, and an orphan row must not block somebody else's
              // rename. It is also what keeps the index in play —
              // `autolinks_project_prefix_idx` leads on project_id.
              inArray(
                autolinks.projectId,
                group.map((row) => row.id),
              ),
            ),
          );
        const shadowed = hits.find((hit) => {
          const locator = parseRefLocator(`${hit.prefix}1`);
          return locator?.kind === "qualified" && locator.slug === newSlug;
        });
        return shadowed?.prefix ?? null;
      } catch (cause) {
        // With the default configuration a postgres project database that
        // cannot be reached does not fail in `openDb` — the pool is lazy —
        // so this is where it surfaces. Not unconditional: `auto_migrate` on
        // (router.ts `shouldAutoMigrate`) makes it throw before the callback
        // runs, and then the outer catch is what sees it.
        console.error(
          `autolink shadow check skipped for ${group.map((row) => row.slug).join(", ")}`,
          cause,
        );
        return null;
      }
    })
    .catch((cause: unknown) => {
      console.error(
        "autolink shadow check skipped: a project database would not open",
        cause,
      );
      return [];
    });
  // Outside both catches. Thrown from the callback it would be swallowed by
  // the one above; thrown inside the `.catch` chain it would be reported as
  // an unopenable database. Either way a real shadow would answer 200.
  const prefix = verdicts.find((hit): hit is string => hit !== null);
  if (prefix !== undefined) {
    throw new ValidationFailedError(
      `slug "${newSlug}" would shadow the autolink prefix "${prefix}" ` +
        "configured in this deployment — remove that autolink first",
    );
  }
}

/**
 * A url_template is arbitrary JS (config.ts `compileUrlTemplate`), so
 * whether it reads the slug can only be found out by resolving it both
 * ways. When it does, the project is pinned to the database it is using
 * right now — otherwise the rename would silently reroute it to an empty
 * one. Returns null when there is nothing to pin.
 */
function databaseUrlToPin(
  ctx: AppContext,
  project: ProjectRow,
  newSlug: string,
): string | null {
  if (project.databaseUrl !== null) return null;
  const route = routeInfoOf(project);
  const before = ctx.router.resolveProjectUrl(route);
  const after = ctx.router.resolveProjectUrl({ ...route, slug: newSlug });
  return before === after ? null : before;
}

export async function updateProject(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: ProjectUpdateInput,
): Promise<Project> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "project.update",
  );
  const system = ctx.router.system();
  const rename =
    input.slug !== undefined && input.slug !== project.slug ? input.slug : null;

  let pinnedUrl: string | null = null;
  if (rename !== null) {
    await checkSlugAvailable(
      system,
      actor,
      rename,
      project.id,
      input.reclaim ?? false,
    );
    await assertNoAutolinkShadow(ctx, rename);
    pinnedUrl = databaseUrlToPin(ctx, project, rename);
  }

  // Before the registry write, so a bad status id costs nothing: the column
  // lives in the project's own database and its value names a row there.
  if (input.block_clear_status_id !== undefined) {
    const db = await ctx.router.forProject(routeInfoOf(project));
    if (input.block_clear_status_id !== null) {
      const rows = await db
        .select({ id: statuses.id })
        .from(statuses)
        .where(
          and(
            eq(statuses.id, input.block_clear_status_id),
            eq(statuses.projectId, project.id),
          ),
        );
      if (rows.length === 0) {
        throw new ValidationFailedError("unknown status_id");
      }
    }
    await db
      .update(projectMeta)
      .set({ blockClearStatusId: input.block_clear_status_id })
      .where(eq(projectMeta.projectId, project.id));
    // Moving the line re-decides every edge this project's cards block at
    // once — bounded by the project's edge count, not by its card count.
    const changes = await reevaluateProjectBlocks(ctx, project, db);
    await announceBlockChanges(ctx, changes, actor.id);
  }
  if (input.require_title !== undefined) {
    const db = await ctx.router.forProject(routeInfoOf(project));
    await db
      .update(projectMeta)
      .set({ requireTitle: input.require_title })
      .where(eq(projectMeta.projectId, project.id));
  }

  const registryPatch = {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(rename === null ? {} : { slug: rename }),
    ...(pinnedUrl === null ? {} : { databaseUrl: pinnedUrl }),
  };
  // A PATCH may now name nothing the registry holds — the clear line lives
  // in the project's own database — and an UPDATE with no assignments is a
  // driver error rather than a no-op.
  const updated =
    Object.keys(registryPatch).length === 0
      ? [project]
      : await system.transaction(async (tx) => {
          if (rename !== null) {
            await tx
              .insert(slugHistory)
              .values({ projectId: project.id, slug: rename });
          }
          // The availability check ran outside this transaction, so a
          // concurrent create or rename can still win the unique index.
          return tx
            .update(projects)
            .set(registryPatch)
            .where(eq(projects.id, project.id))
            .returning()
            .catch((cause: unknown) => {
              if (rename === null || uniqueViolation(cause) === null) {
                throw cause;
              }
              throw slugTakenError(rename);
            });
        });
  const row = updated[0];
  if (!row) throw new Error("project update returned no row");
  ctx.bus.publish(row.id, { entity: "project", id: row.id, action: "updated" });
  return {
    ...toProject(row),
    ...(await projectMetaSettingsOf(ctx, row)),
  };
}

/**
 * The project's clear line (T-377) and title rule (T-785). Read on demand
 * rather than carried by `toProject`, which works off the registry row: these
 * live in the project's own database, so a list of projects would pay a query
 * per row — the same reason `former_slugs` is only on the single-project GET.
 */
export async function projectMetaSettingsOf(
  ctx: AppContext,
  project: ProjectRow,
): Promise<{ block_clear_status_id: number | null; require_title: boolean }> {
  const db = await ctx.router.forProject(routeInfoOf(project));
  const rows = await db
    .select({
      id: projectMeta.blockClearStatusId,
      requireTitle: projectMeta.requireTitle,
    })
    .from(projectMeta)
    .where(eq(projectMeta.projectId, project.id));
  return {
    block_clear_status_id: rows[0]?.id ?? null,
    require_title: rows[0]?.requireTitle ?? false,
  };
}

export async function deleteProject(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
): Promise<void> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "project.delete",
  );
  const system = ctx.router.system();
  const url = ctx.router.resolveProjectUrl(routeInfoOf(project));

  // Read every key the project owns while its database is still reachable.
  // A failure here fails the deletion: with neither the keys nor the rows
  // in hand, reporting success would leave all of it behind unrecorded.
  const blobs = await collectBlobs(ctx, project);

  // The list and the registry row go together, so the project never stops
  // routing with keys nobody wrote down. Once it has stopped, the failures
  // below only leave data behind, logged rather than fatal — and the list
  // is what the hourly tick retries from.
  await system.transaction(async (tx) => {
    await enlistBlobs(tx, blobs);
    await tx.delete(projects).where(eq(projects.id, project.id));
  });

  try {
    const others = (
      await system
        .select({
          id: projects.id,
          slug: projects.slug,
          databaseUrl: projects.databaseUrl,
        })
        .from(projects)
        .where(ne(projects.id, project.id))
    ).map((p) => ({ id: p.id, slug: p.slug, database_url: p.databaseUrl }));

    const exclusivePgliteFile =
      url.startsWith("pglite://") &&
      !url.startsWith("pglite://memory") &&
      url !== ctx.router.systemHandle().url &&
      !ctx.router.isUrlShared(url, others);

    if (exclusivePgliteFile) {
      await ctx.router.closeUrl(url);
      await rm(url.slice("pglite://".length), { recursive: true, force: true });
    } else {
      const db = await ctx.router.forProject(routeInfoOf(project));
      await db.transaction(async (tx) => {
        for (const table of PROJECT_OWNED_TABLES) {
          await tx.delete(table).where(eq(table.projectId, project.id));
        }
      });
    }
  } catch (cause) {
    console.error(
      `project ${project.slug} deleted from registry but data cleanup failed`,
      cause,
    );
  }
  try {
    await reapBlobs(ctx.router, ctx.storage, {
      dryRun: false,
      projectId: project.id,
      log: (line) => console.error(`project ${project.slug}: ${line}`),
    });
  } catch (cause) {
    // Every key is listed already; the hourly tick deletes what this missed.
    console.error(
      `project ${project.slug} deleted but its stored files were not, yet`,
      cause,
    );
  }
  ctx.bus.publish(project.id, {
    entity: "project",
    id: project.id,
    action: "deleted",
  });
}

/**
 * The keys of every object a project owns: its attachments (drafts too),
 * every upload key a ticket of its may still write to, and its icon.
 *
 * An upload row's `attachment_key` is not read: while the attachment is
 * still here its key is in the first list, and once its card has moved away
 * it is the target project's.
 */
async function collectBlobs(
  ctx: AppContext,
  project: ProjectRow,
): Promise<BlobReapEntry[]> {
  const db = await ctx.router.forProject(routeInfoOf(project));
  const now = new Date();
  const entries: BlobReapEntry[] = [];
  const attached = await db
    .select({ key: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments.projectId, project.id));
  for (const { key } of attached) {
    entries.push({
      key,
      kind: "attachment",
      projectId: project.id,
      deleteAfter: now,
    });
  }
  const uploads = await db
    .select({
      key: pendingUploads.storageKey,
      expiresAt: pendingUploads.expiresAt,
    })
    .from(pendingUploads)
    .where(eq(pendingUploads.projectId, project.id));
  for (const { key, expiresAt } of uploads) {
    const last = new Date(
      expiresAt.getTime() + UPLOAD_GC_MIN_AGE_HOURS * 3600 * 1000,
    );
    entries.push({
      key,
      kind: "upload",
      projectId: project.id,
      deleteAfter: last > now ? last : now,
    });
  }
  if (project.iconKey) {
    entries.push({
      key: project.iconKey,
      kind: "icon",
      projectId: project.id,
      deleteAfter: now,
    });
  }
  return entries;
}
