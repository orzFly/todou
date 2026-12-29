import {
  type BulkReadInput,
  type InboxReason,
  type IssuesUnread,
  type IssuesUnreadQuery,
  isInboxFor,
  type MemberRole,
} from "@todou/shared";
import {
  and,
  eq,
  exists,
  inArray,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { microIso } from "../db/micro-iso.ts";
import {
  comments,
  issueEvents,
  issueMentions,
  issueReads,
  issues,
  readFrontiers,
} from "../db/project-schema.ts";
import {
  type ProjectRow,
  requireCapabilities,
  requireCapability,
  routeInfoOf,
} from "./access.ts";
import { visibleProjects } from "./cross-references.ts";
import { groupInbox } from "./inbox.ts";
import { issueFilterConditions } from "./issues.ts";
import { loadMuteContext, loadMutedProjects } from "./mutes.ts";
import { readPrefs } from "./prefs.ts";
import {
  encodeUndo,
  ensureFrontier,
  frontierJoin,
  unreadIssueState,
} from "./reads.ts";

/**
 * What a group of cards has unread, and reading all of it (T-1140): a status
 * group of the list, a column of the board. A page of the group holds only
 * some of its cards, so both are the server's to say, and both take the cards
 * from the one function: what the number counts is what a click clears.
 *
 * Not in `reads.ts`: the filters are `issues.ts`'s, which imports it.
 */

type Matching = NonNullable<BulkReadInput["matching"]>;

type UnreadCard = {
  id: number;
  statusId: number;
  comments: number;
  muted: boolean;
};

/**
 * Whether anything on a card is later than its reader's position: a few more
 * cards than are unread, which `unreadIssueState` then says. Asked card by
 * card, each by its own index: most of a status has been read, and that reads
 * through all that every card it is given has ever had said on it.
 */
function hasNews(db: Db, userId: number) {
  const later = (at: PgColumn) =>
    sql`${at} > coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt})`;
  return or(
    later(issues.createdAt),
    exists(
      db
        .select({ one: sql`1` })
        .from(comments)
        .where(
          and(
            eq(comments.issueId, issues.id),
            ne(comments.authorId, userId),
            later(comments.createdAt),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(issueEvents)
        .where(
          and(
            eq(issueEvents.issueId, issues.id),
            ne(issueEvents.actorId, userId),
            later(issueEvents.createdAt),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(issueMentions)
        .where(
          and(
            eq(issueMentions.issueId, issues.id),
            eq(issueMentions.userId, userId),
            later(issueMentions.createdAt),
          ),
        ),
    ),
  );
}

async function unreadMatching(
  ctx: AppContext,
  db: Db,
  actor: UserRow,
  { project, role }: { project: ProjectRow; role: MemberRole },
  { numbers, ...query }: Omit<Matching, "inbox">,
  {
    before,
    among,
  }: {
    /** Only the cards whose reader stands before this. */
    before?: SQL;
    /** Only of these, by id. */
    among?: readonly number[];
  } = {},
): Promise<{ cards: UnreadCard[]; asOf: string | undefined }> {
  const conditions = await issueFilterConditions(db, project.id, query, {
    actor,
    role,
  });
  if (conditions === null) return { cards: [], asOf: undefined };
  if (numbers !== undefined) conditions.push(inArray(issues.number, numbers));
  if (among !== undefined) conditions.push(inArray(issues.id, [...among]));
  if (before !== undefined) {
    conditions.push(
      sql`coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt}) < ${before}`,
    );
  }
  await ensureFrontier(db, project.id, actor.id);
  const rows = await db
    .select({
      id: issues.id,
      statusId: issues.statusId,
      asOf: microIso(sql`now()`),
    })
    .from(issues)
    .innerJoin(readFrontiers, frontierJoin(actor.id, issues.projectId))
    .leftJoin(
      issueReads,
      and(eq(issueReads.issueId, issues.id), eq(issueReads.userId, actor.id)),
    )
    .where(and(...conditions, hasNews(db, actor.id)));
  const ids = rows.map((row) => row.id);
  const { unread, counts, silenced } = await unreadIssueState(
    db,
    [project.id],
    actor.id,
    ids,
    await visibleProjects(ctx, actor),
    await loadMuteContext(ctx.router.system(), db, actor.id, [project.id], ids),
    new Map(ids.map((id) => [id, project.id])),
  );
  const cards = rows.flatMap(({ id, statusId }) =>
    unread.has(id)
      ? [
          {
            id,
            statusId,
            comments: counts.get(id) ?? 0,
            muted: silenced.has(id),
          },
        ]
      : [],
  );
  return { cards, asOf: rows[0]?.asOf };
}

export async function unreadByStatus(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  query: IssuesUnreadQuery,
): Promise<IssuesUnread> {
  const access = await requireCapability(ctx, actor, slug, "issue.count");
  const db = await ctx.router.forProject(routeInfoOf(access.project));
  const by_status: IssuesUnread["by_status"] = {};
  const { cards, asOf } = await unreadMatching(ctx, db, actor, access, query);
  for (const card of cards) {
    const key = String(card.statusId);
    const total = by_status[key] ?? { issues: 0, comments: 0, muted: true };
    by_status[key] = {
      issues: total.issues + 1,
      comments: total.comments + card.comments,
      muted: total.muted && card.muted,
    };
  }
  return { by_status, as_of: asOf };
}

/**
 * The cards of one project in its reader's inbox for this reason, past what a
 * page of the inbox holds: the whole of it is worked out, by the one rule that
 * decides what is in it (T-1177).
 */
async function inInboxFor(
  ctx: AppContext,
  db: Db,
  actor: UserRow,
  slug: string,
  reason: InboxReason,
): Promise<number[]> {
  const projects = await requireCapabilities(ctx, actor, [slug], "inbox.read");
  const system = ctx.router.system();
  const { show_weak_unread: weak } = await readPrefs(system, actor.id);
  const { items } = await groupInbox(
    ctx,
    db,
    projects,
    actor,
    Number.POSITIVE_INFINITY,
    weak,
    weak,
    await visibleProjects(ctx, actor),
    await loadMutedProjects(
      system,
      actor.id,
      projects.map(({ id }) => id),
    ),
  );
  return items.filter((item) => isInboxFor(item, reason)).map(({ id }) => id);
}

/**
 * Read every card that matches, to now or to `upTo`. Returns what
 * `POST /me/read/undo` takes, as a sweep of the whole project does: the undo
 * puts back those of the cards that still stand where this put them.
 *
 * A card read here for the first time has no position to go back to. What it
 * was judged against until now was the project's frontier, so that is what is
 * kept as its previous one.
 */
export async function markMatchingRead(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  { inbox: reason, ...matching }: Matching,
  upTo?: string,
): Promise<string> {
  const access = await requireCapability(ctx, actor, slug, "issue.mark_read");
  const { project } = access;
  const db = await ctx.router.forProject(routeInfoOf(project));
  // As in `bulkMarkRead`, a string and not a Date, which has no microseconds.
  const to = upTo === undefined ? sql`now()` : sql`${upTo}::timestamptz`;
  // Not those that stand past it already, by the frontier where they have no
  // position: a first one of their own, set before it, would take them back.
  const { cards } = await unreadMatching(ctx, db, actor, access, matching, {
    before: to,
    among:
      reason === undefined
        ? undefined
        : await inInboxFor(ctx, db, actor, slug, reason),
  });
  if (cards.length === 0) return encodeUndo([]);
  // Ascending, for the reason `markIssuesRead` gives.
  const ids = cards.map((card) => card.id).sort((a, b) => a - b);
  const moved = await db
    .insert(issueReads)
    .values(
      ids.map((issueId) => ({
        projectId: project.id,
        issueId,
        userId: actor.id,
        lastSeenAt: to,
        previousSeenAt: sql`(${db
          .select({ at: readFrontiers.frontierAt })
          .from(readFrontiers)
          .where(
            and(
              eq(readFrontiers.projectId, project.id),
              eq(readFrontiers.userId, actor.id),
            ),
          )})`,
      })),
    )
    .onConflictDoUpdate({
      target: [issueReads.issueId, issueReads.userId],
      set: {
        previousSeenAt: sql`${issueReads.lastSeenAt}`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
      setWhere: lt(issueReads.lastSeenAt, sql`excluded.last_seen_at`),
    })
    .returning({
      id: issueReads.issueId,
      at: microIso(issueReads.lastSeenAt),
    });
  const at = moved[0]?.at;
  return encodeUndo(
    at === undefined ? [] : [[project.id, at, moved.map(({ id }) => id)]],
  );
}
