import {
  MACRO_LIST_MAX,
  type Macro,
  type MacroKind,
  type MacroOrderInput,
  type MyMacroCreateInput,
  type MyMacroUpdateInput,
  type ProjectMacroCreateInput,
  type ProjectMacroUpdateInput,
} from "@todou/shared";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import { macros, projects } from "../db/system-schema.ts";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationFailedError,
} from "../errors.ts";
import { requireCapability } from "./access.ts";

type MacroRow = typeof macros.$inferSelect;
type ProjectRef = { id: number; slug: string; name: string };

const MACRO_NOT_FOUND = "macro not found";

// Macros are stored and never run here (T-1002): the client hands a macro's
// text to the path a typed draft takes, and its commands are judged against
// the card it is pressed on. So nothing below publishes a change event — a
// macro changes no card — and the lists are refetched on focus instead.

function toMacro(row: MacroRow, project: ProjectRef | null): Macro {
  return {
    id: row.id,
    kind: row.kind,
    project,
    personal: row.userId !== null,
    name: row.name,
    title: row.title,
    body: row.body,
    position: row.position,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * The project each row names, from the registry and with no read check: a
 * personal macro for a project its owner can no longer read still lists in
 * the account's settings under that name, and reaches no menu, since a menu
 * only offers the macros of the project it is in.
 */
async function withProjects(
  ctx: AppContext,
  rows: readonly MacroRow[],
): Promise<Macro[]> {
  const ids = [
    ...new Set(
      rows.flatMap((row) => (row.projectId === null ? [] : [row.projectId])),
    ),
  ];
  const found =
    ids.length === 0
      ? []
      : await ctx.router
          .system()
          .select({ id: projects.id, slug: projects.slug, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, ids));
  const byId = new Map(found.map((p) => [p.id, p]));
  return rows.map((row) =>
    toMacro(
      row,
      row.projectId === null ? null : (byId.get(row.projectId) ?? null),
    ),
  );
}

/** An empty title is no title. */
function storedTitle(title: string | null | undefined): string | null {
  return title === undefined || title === null || title === "" ? null : title;
}

function assertTitleFits(kind: MacroKind, title: string | null): void {
  if (kind === "comment" && title !== null) {
    throw new ValidationFailedError("a comment macro has no title");
  }
}

/** The rows one person's list of one kind is made of. */
function mineOf(actor: UserRow, kind: MacroKind): SQL {
  return and(eq(macros.userId, actor.id), eq(macros.kind, kind)) as SQL;
}

/** The rows one project's shared list of one kind is made of. */
function sharedOf(projectId: number, kind: MacroKind): SQL {
  return and(
    eq(macros.projectId, projectId),
    isNull(macros.userId),
    eq(macros.kind, kind),
  ) as SQL;
}

/**
 * Where a new macro goes: after the last of its list. A full list is a 409,
 * as the request was fine and the list is what has to change first.
 */
async function nextPosition(ctx: AppContext, list: SQL): Promise<number> {
  const [row] = await ctx.router
    .system()
    .select({
      count: sql<number>`count(*)::int`,
      last: sql<number | null>`max(${macros.position})`,
    })
    .from(macros)
    .where(list);
  if ((row?.count ?? 0) >= MACRO_LIST_MAX) {
    throw new ConflictError(
      `a list holds at most ${MACRO_LIST_MAX} macros — delete one first`,
    );
  }
  return row?.last === null || row?.last === undefined ? 0 : row.last + 1;
}

/**
 * A personal macro may be kept for one project only if its owner can read
 * that project; one they cannot is a bad request rather than a 404, because
 * what is missing is a value in the body, not the macro being addressed.
 */
async function readableProject(
  ctx: AppContext,
  actor: UserRow,
  projectId: number,
): Promise<ProjectRef> {
  const [row] = await ctx.router
    .system()
    .select({ id: projects.id, slug: projects.slug, name: projects.name })
    .from(projects)
    .where(eq(projects.id, projectId));
  const unreadable = new ValidationFailedError(
    `project_id ${projectId} is not a project you can read`,
  );
  if (!row) throw unreadable;
  try {
    await requireCapability(ctx, actor, row.slug, "project.read");
  } catch (error) {
    if (error instanceof DomainError) throw unreadable;
    throw error;
  }
  return row;
}

async function orderList(
  ctx: AppContext,
  list: SQL,
  ids: readonly number[],
): Promise<MacroRow[]> {
  return ctx.router.system().transaction(async (tx) => {
    const rows = await tx.select().from(macros).where(list);
    const known = new Set(rows.map((row) => row.id));
    const supplied = new Set(ids);
    if (
      supplied.size !== ids.length ||
      supplied.size !== known.size ||
      ids.some((id) => !known.has(id))
    ) {
      throw new ValidationFailedError(
        "ids must name every macro of the list, each once",
      );
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered: MacroRow[] = [];
    for (const [position, id] of ids.entries()) {
      const row = byId.get(id) as MacroRow;
      if (row.position !== position) {
        await tx.update(macros).set({ position }).where(eq(macros.id, id));
      }
      ordered.push({ ...row, position });
    }
    return ordered;
  });
}

// — a person's own —

export async function listMyMacros(
  ctx: AppContext,
  actor: UserRow,
): Promise<Macro[]> {
  const rows = await ctx.router
    .system()
    .select()
    .from(macros)
    .where(eq(macros.userId, actor.id))
    .orderBy(asc(macros.kind), asc(macros.position), asc(macros.id));
  return withProjects(ctx, rows);
}

async function myMacro(
  ctx: AppContext,
  actor: UserRow,
  id: number,
): Promise<MacroRow> {
  const [row] = await ctx.router
    .system()
    .select()
    .from(macros)
    .where(and(eq(macros.id, id), eq(macros.userId, actor.id)));
  if (!row) throw new NotFoundError(MACRO_NOT_FOUND);
  return row;
}

export async function createMyMacro(
  ctx: AppContext,
  actor: UserRow,
  input: MyMacroCreateInput,
): Promise<Macro> {
  const title = storedTitle(input.title);
  assertTitleFits(input.kind, title);
  const project =
    input.project_id === null
      ? null
      : await readableProject(ctx, actor, input.project_id);
  const position = await nextPosition(ctx, mineOf(actor, input.kind));
  const [row] = await ctx.router
    .system()
    .insert(macros)
    .values({
      userId: actor.id,
      projectId: project?.id ?? null,
      kind: input.kind,
      name: input.name,
      title,
      body: input.body,
      position,
    })
    .returning();
  if (!row) throw new Error("macro insert returned no row");
  return toMacro(row, project);
}

export async function updateMyMacro(
  ctx: AppContext,
  actor: UserRow,
  id: number,
  input: MyMacroUpdateInput,
): Promise<Macro> {
  const row = await myMacro(ctx, actor, id);
  const title =
    input.title === undefined ? row.title : storedTitle(input.title);
  assertTitleFits(row.kind, title);
  // Moving a macro between projects leaves its place in the list alone: the
  // list is the person's, across every project.
  const projectId =
    input.project_id === undefined
      ? row.projectId
      : input.project_id === null
        ? null
        : (await readableProject(ctx, actor, input.project_id)).id;
  const [updated] = await ctx.router
    .system()
    .update(macros)
    .set({
      projectId,
      name: input.name ?? row.name,
      title,
      body: input.body ?? row.body,
      updatedAt: new Date(),
    })
    .where(and(eq(macros.id, id), eq(macros.userId, actor.id)))
    .returning();
  if (!updated) throw new NotFoundError(MACRO_NOT_FOUND);
  return (await withProjects(ctx, [updated]))[0] as Macro;
}

export async function deleteMyMacro(
  ctx: AppContext,
  actor: UserRow,
  id: number,
): Promise<void> {
  const deleted = await ctx.router
    .system()
    .delete(macros)
    .where(and(eq(macros.id, id), eq(macros.userId, actor.id)))
    .returning({ id: macros.id });
  if (deleted.length === 0) throw new NotFoundError(MACRO_NOT_FOUND);
}

export async function orderMyMacros(
  ctx: AppContext,
  actor: UserRow,
  input: MacroOrderInput,
): Promise<Macro[]> {
  const rows = await orderList(ctx, mineOf(actor, input.kind), input.ids);
  return withProjects(ctx, rows);
}

// — a project's shared ones —

export async function listProjectMacros(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
): Promise<Macro[]> {
  const { project } = await requireCapability(ctx, actor, slug, "macro.list");
  const rows = await ctx.router
    .system()
    .select()
    .from(macros)
    .where(and(eq(macros.projectId, project.id), isNull(macros.userId)))
    .orderBy(asc(macros.kind), asc(macros.position), asc(macros.id));
  const ref = { id: project.id, slug: project.slug, name: project.name };
  return rows.map((row) => toMacro(row, ref));
}

async function sharedMacro(
  ctx: AppContext,
  projectId: number,
  id: number,
): Promise<MacroRow> {
  const [row] = await ctx.router
    .system()
    .select()
    .from(macros)
    .where(
      and(
        eq(macros.id, id),
        eq(macros.projectId, projectId),
        isNull(macros.userId),
      ),
    );
  if (!row) throw new NotFoundError(MACRO_NOT_FOUND);
  return row;
}

export async function createProjectMacro(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: ProjectMacroCreateInput,
): Promise<Macro> {
  const { project } = await requireCapability(ctx, actor, slug, "macro.manage");
  const title = storedTitle(input.title);
  assertTitleFits(input.kind, title);
  const position = await nextPosition(ctx, sharedOf(project.id, input.kind));
  const [row] = await ctx.router
    .system()
    .insert(macros)
    .values({
      userId: null,
      projectId: project.id,
      kind: input.kind,
      name: input.name,
      title,
      body: input.body,
      position,
    })
    .returning();
  if (!row) throw new Error("macro insert returned no row");
  return toMacro(row, {
    id: project.id,
    slug: project.slug,
    name: project.name,
  });
}

export async function updateProjectMacro(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  id: number,
  input: ProjectMacroUpdateInput,
): Promise<Macro> {
  const { project } = await requireCapability(ctx, actor, slug, "macro.manage");
  const row = await sharedMacro(ctx, project.id, id);
  const title =
    input.title === undefined ? row.title : storedTitle(input.title);
  assertTitleFits(row.kind, title);
  const [updated] = await ctx.router
    .system()
    .update(macros)
    .set({
      name: input.name ?? row.name,
      title,
      body: input.body ?? row.body,
      updatedAt: new Date(),
    })
    .where(eq(macros.id, row.id))
    .returning();
  if (!updated) throw new NotFoundError(MACRO_NOT_FOUND);
  return toMacro(updated, {
    id: project.id,
    slug: project.slug,
    name: project.name,
  });
}

export async function deleteProjectMacro(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  id: number,
): Promise<void> {
  const { project } = await requireCapability(ctx, actor, slug, "macro.manage");
  const deleted = await ctx.router
    .system()
    .delete(macros)
    .where(
      and(
        eq(macros.id, id),
        eq(macros.projectId, project.id),
        isNull(macros.userId),
      ),
    )
    .returning({ id: macros.id });
  if (deleted.length === 0) throw new NotFoundError(MACRO_NOT_FOUND);
}

export async function orderProjectMacros(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: MacroOrderInput,
): Promise<Macro[]> {
  const { project } = await requireCapability(ctx, actor, slug, "macro.manage");
  const rows = await orderList(
    ctx,
    sharedOf(project.id, input.kind),
    input.ids,
  );
  const ref = { id: project.id, slug: project.slug, name: project.name };
  return rows.map((row) => toMacro(row, ref));
}
