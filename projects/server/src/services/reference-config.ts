import type {
  Autolink,
  AutolinkCreateInput,
  ReferenceConfig,
  RefFormatSetInput,
} from "@todou/shared";
import { parseRefLocator, refToken } from "@todou/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { autolinks, refFormats } from "../db/project-schema.ts";
import { projects, slugHistory } from "../db/system-schema.ts";
import { NotFoundError, ValidationFailedError } from "../errors.ts";
import {
  type ProjectRow,
  projectRoleOf,
  requireCapability,
  routeInfoOf,
} from "./access.ts";
import { markPendingMirror } from "./pending-mirror.ts";
import { mirrorRefFormat } from "./reference-directory.ts";

/** GitHub's autolink rule: no prefix may be a prefix of another. */
function overlaps(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * `todou#` as an autolink prefix would claim exactly the tokens the
 * cross-project qualified form owns, and lose — qualified refs outrank
 * autolinks. Refused at configuration time rather than left to render as
 * a rule that silently never fires. Any prefix that becomes a qualified
 * form once a number follows it collides — `todou/`, `todou/#` and
 * `todou/T-` as much as `todou#` — so the grammar itself decides, and a
 * spelling it grows later is covered without a second list here.
 *
 * Retired slugs shadow just as hard, because they still resolve (T-156).
 */
async function shadowedProject(
  ctx: AppContext,
  prefix: string,
): Promise<{ slug: string; holder: ProjectRow } | null> {
  const locator = parseRefLocator(`${prefix}1`);
  if (locator?.kind !== "qualified") return null;
  const slug = locator.slug;
  const system = ctx.router.system();
  const rows = await system
    .select()
    .from(projects)
    .where(eq(projects.slug, slug));
  if (rows[0] !== undefined) return { slug, holder: rows[0] };
  const historic = await system
    .select({ project: projects })
    .from(slugHistory)
    .innerJoin(projects, eq(projects.id, slugHistory.projectId))
    .where(eq(slugHistory.slug, slug))
    .orderBy(desc(slugHistory.effectiveFrom), desc(slugHistory.id))
    .limit(1);
  const last = historic[0]?.project;
  return last === undefined ? null : { slug, holder: last };
}

async function loadConfig(db: Db, projectId: number): Promise<ReferenceConfig> {
  const history = await db
    .select()
    .from(refFormats)
    .where(eq(refFormats.projectId, projectId))
    .orderBy(asc(refFormats.effectiveFrom), asc(refFormats.id));
  const links = await db
    .select()
    .from(autolinks)
    .where(eq(autolinks.projectId, projectId))
    .orderBy(asc(autolinks.id));
  return {
    format: {
      prefix: history.at(-1)?.prefix ?? null,
      history: history.map((row) => ({
        prefix: row.prefix,
        effective_from: row.effectiveFrom.toISOString(),
      })),
    },
    autolinks: links.map(toAutolink),
  };
}

function toAutolink(row: typeof autolinks.$inferSelect): Autolink {
  return { id: row.id, prefix: row.prefix, url_template: row.urlTemplate };
}

export async function getReferenceConfig(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
): Promise<ReferenceConfig> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "reference.read",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  return loadConfig(db, project.id);
}

export async function setReferenceFormat(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: RefFormatSetInput,
): Promise<ReferenceConfig> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "reference.manage",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const config = await loadConfig(db, project.id);
  // Same format again: no history row, or every no-op PUT would move the
  // cutoff boundary for content written since the real switch.
  if (input.prefix === config.format.prefix) return config;
  const token = refToken(input.prefix);
  const clash = config.autolinks.find((a) => overlaps(a.prefix, token));
  if (clash) {
    throw new ValidationFailedError(
      `internal format token "${token}" overlaps autolink prefix "${clash.prefix}"`,
    );
  }
  const insertPair = async (history: Db, mirror: Db): Promise<void> => {
    const inserted = await history
      .insert(refFormats)
      .values({ projectId: project.id, prefix: input.prefix })
      .returning({
        prefix: refFormats.prefix,
        effectiveFrom: refFormats.effectiveFrom,
      });
    const row = inserted[0];
    if (row) await mirrorRefFormat(mirror, project.id, row);
  };
  if (ctx.router.sharesSystemDatabase(routeInfoOf(project))) {
    // One database, so the mirror is just another table in it and both rows
    // commit together. `tx` for both handles on purpose: a second handle
    // taken inside the callback waits on the transaction's own mutex and
    // never returns (see the warning on insertCommentInTx).
    await db.transaction((tx) => insertPair(tx, tx));
  } else {
    // Two databases, no shared transaction: the project's own history is
    // authoritative and lands first. A mirror failure is reported so the
    // admin can retry, and startup housekeeping re-copies it regardless —
    // and since T-511 reporting without rolling back is defensible rather
    // than merely survivable, because the window now has a name, a bound,
    // and a drainer that checks it within the hour.
    //
    // Marked before the authoritative write, and outside any transaction
    // callback: `markPendingMirror` takes the system handle, which inside an
    // open PGlite transaction waits on that transaction's own mutex forever.
    // The colocated branch above needs none of this — both rows commit
    // together, so there is no window to record.
    await markPendingMirror(ctx, project);
    await ctx.testHooks?.beforeMirrorStep?.("history");
    await insertPair(db, ctx.router.system());
  }
  return loadConfig(db, project.id);
}

export async function createAutolink(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: AutolinkCreateInput,
): Promise<Autolink> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "reference.manage",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const config = await loadConfig(db, project.id);
  // Only the CURRENT internal token is protected — overlapping a
  // historical one is the whole point of handing "#" to an external
  // tracker after switching to a prefixed format.
  const token = refToken(config.format.prefix);
  if (overlaps(input.prefix, token)) {
    throw new ValidationFailedError(
      `autolink prefix "${input.prefix}" overlaps internal format token "${token}"`,
    );
  }
  const clash = config.autolinks.find((a) => overlaps(a.prefix, input.prefix));
  if (clash) {
    throw new ValidationFailedError(
      `autolink prefix "${input.prefix}" overlaps existing autolink prefix "${clash.prefix}"`,
    );
  }
  const shadowed = await shadowedProject(ctx, input.prefix);
  if (shadowed !== null) {
    // The holder by its current name for whoever can go and look at it. To
    // anyone else the slug is taken and no more is said, in the same words
    // whether it is held now or only routes, as `slugTakenError` does (T-662).
    const readable =
      (await projectRoleOf(ctx, shadowed.holder, actor)) !== null;
    throw new ValidationFailedError(
      `autolink prefix "${input.prefix}" is the cross-project reference form ` +
        (readable
          ? `for project "${shadowed.holder.slug}"`
          : `for slug "${shadowed.slug}", which is already taken`) +
        " — see docs/external-trackers.md",
    );
  }
  const inserted = await db
    .insert(autolinks)
    .values({
      projectId: project.id,
      prefix: input.prefix,
      urlTemplate: input.url_template,
    })
    .returning();
  return toAutolink(inserted[0] as typeof autolinks.$inferSelect);
}

export async function deleteAutolink(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  autolinkId: number,
): Promise<void> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "reference.manage",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const deleted = await db
    .delete(autolinks)
    .where(
      and(eq(autolinks.projectId, project.id), eq(autolinks.id, autolinkId)),
    )
    .returning({ id: autolinks.id });
  if (deleted.length === 0) throw new NotFoundError("autolink not found");
}
