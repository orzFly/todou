import type {
  AgentContext,
  ChangeEvent,
  Issue,
  IssueCounts,
  IssueCountsQuery,
  IssueCreateInput,
  IssueListQuery,
  IssueMetadataEntry,
  IssueMove,
  IssueUpdateInput,
  Label,
  MemberRole,
  MetadataNamespaceSelector,
  OpenedPayload,
  Status,
  UserRef,
} from "@todou/shared";
import { can, cardScoped, minRoleOf, sortLabels } from "@todou/shared";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  issueAssignees,
  issueEvents,
  issueLabels,
  issues,
  labels,
  projectMeta,
  statuses,
} from "../db/project-schema.ts";
import { projectMembers } from "../db/system-schema.ts";
import {
  ConflictError,
  ForbiddenError,
  IssueMovedError,
  IssueMovingError,
  NotFoundError,
  ValidationFailedError,
} from "../errors.ts";
import {
  type ProjectRow,
  projectForRead,
  requireCapability,
  routeInfoOf,
} from "./access.ts";
import {
  attachLooseDrafts,
  commitDraftAttachments,
  prepareLooseDrafts,
} from "./attachments.ts";
import {
  announceBlockChanges,
  type BlockSets,
  blockedNumbersIn,
  blockSetsOf,
  blocksForIssues,
  evaluateBlockerStatus,
  markBlockerDeleted,
} from "./blocks.ts";
import { previewOf } from "./body-preview.ts";
import {
  loadReferenceInputs,
  type VisibleProjects,
  visibleProjects,
} from "./cross-references.ts";
import {
  decodeListCursor as decodeCursor,
  encodeListCursor as encodeCursor,
  type ListCursor,
} from "./cursor.ts";
import { signedImages } from "./external-image/read.ts";
import { toLabel } from "./labels.ts";
import { metadataEntriesByIssue, metadataRowsFor } from "./metadata.ts";
import { loadMuteContext } from "./mutes.ts";
import {
  remindCandidateOf,
  remindedReasons,
  unblockedIssues,
  unreadIssueState,
} from "./reads.ts";
import {
  recordCrossReferences,
  recordIssueMentions,
  recordLocalReferences,
  resolveContent,
} from "./resolve-pass.ts";
import { recordRevision } from "./revisions.ts";
import { toStatus, toStatuses } from "./statuses.ts";
import { microIso } from "./timeline.ts";
import {
  assertIssueReadable,
  assertIssueWritable,
  cardInScope,
  live,
  seesTrashed,
} from "./trash.ts";
import { getProjectUserRefs, getUserRefs } from "./users.ts";

type IssueRow = typeof issues.$inferSelect;
export type StatusRow = typeof statuses.$inferSelect;

/** Run `fn` at most once, and only if somebody asks for its answer. */
function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= fn());
}

/**
 * Which timeline event a status move records, and its payload. Shared by
 * PATCH issue and the slash commands (T-161) so a `/close` and a status
 * dropdown land the same event.
 */
export function statusEventOf(
  from: StatusRow | undefined,
  to: StatusRow,
): {
  type: (typeof issueEvents.$inferInsert)["type"];
  payload: Record<string, unknown>;
} {
  return {
    type:
      from?.category !== "closed" && to.category === "closed"
        ? "closed"
        : from?.category === "closed" && to.category === "open"
          ? "reopened"
          : "status_changed",
    payload: {
      from: from ? { id: from.id, name: from.name } : null,
      to: { id: to.id, name: to.name },
    },
  };
}

export type IssueBundle = {
  row: IssueRow;
  status: Status;
  labels: Label[];
  assignees: UserRef[];
  author: UserRef;
  deletedBy: UserRef | null;
  /** Arrivals in this card's history, oldest first (T-231). */
  moves: IssueMove[];
  /** Both directions of this card's block edges (T-377). */
  blocks: BlockSets;
  /**
   * Present only when the request named namespaces with `?metadata=`
   * (T-282). Undefined means nobody asked; an empty array means somebody
   * asked and this card holds nothing under those namespaces.
   */
  metadata?: IssueMetadataEntry[];
};

/**
 * The two rules on an issue's title (T-785), checked against the card as it
 * would stand after the write. `settingTitle` is false for an edit that leaves
 * the title alone, so an untitled card from before `require_title` went on
 * stays editable.
 */
async function assertTitleRules(
  db: Pick<Db, "select">,
  projectId: number,
  title: string,
  body: string,
  settingTitle: boolean,
): Promise<void> {
  if (title === "" && body.trim() === "") {
    throw new ValidationFailedError("an issue needs a title or a body");
  }
  if (!settingTitle || title !== "") return;
  const meta = await db
    .select({ requireTitle: projectMeta.requireTitle })
    .from(projectMeta)
    .where(eq(projectMeta.projectId, projectId));
  if (meta[0]?.requireTitle) {
    throw new ValidationFailedError("this project requires a title");
  }
}

export function toIssue(bundle: IssueBundle): Issue {
  return {
    id: bundle.row.id,
    number: bundle.row.number,
    title: bundle.row.title,
    body_preview: previewOf(bundle.row.title, bundle.row.body),
    body: bundle.row.body,
    status: bundle.status,
    author: bundle.author,
    assignees: bundle.assignees,
    labels: bundle.labels,
    created_at: bundle.row.createdAt.toISOString(),
    updated_at: bundle.row.updatedAt.toISOString(),
    body_edited_at: bundle.row.bodyEditedAt?.toISOString() ?? null,
    open_questions: bundle.row.openQuestions,
    spec_version: bundle.row.specVersion,
    spec_review_status: bundle.row.specReviewStatus,
    spec_unresolved_comments: bundle.row.specUnresolvedComments,
    // Per-viewer fields; only the list reads override them (T-46, T-77,
    // T-935, T-1001).
    unread: false,
    unread_comments: 0,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    muted: null,
    deleted_at: bundle.row.deletedAt?.toISOString() ?? null,
    deleted_by: bundle.deletedBy,
    moves: bundle.moves,
    blocked_by: bundle.blocks.blocked_by,
    blocks: bundle.blocks.blocks,
    // Written only when it was asked for: the key's absence is the answer
    // "nobody asked", which `[]` would erase.
    ...(bundle.metadata === undefined ? {} : { metadata: bundle.metadata }),
  };
}

/**
 * A card whose body goes out with it, and so with the addresses of the
 * outside images in it (T-1021). A list drops the body, and takes `toIssue`.
 */
export async function toIssueWithBody(
  ctx: AppContext,
  bundle: IssueBundle,
): Promise<Issue> {
  const issue = toIssue(bundle);
  return { ...issue, ...(await signedImages(ctx, issue.body)) };
}

/**
 * The card's ownership boundaries, read straight off its `moved_in` events
 * (T-231) — the copy carries them along, so no column has to.
 *
 * Intervals the viewer may not attribute keep their `at` and lose their
 * project: the boundary is still real, only its owner is withheld, and a
 * client renders that stretch's local references as plain text.
 */
async function movesOf(
  db: Db,
  projectIds: number[],
  ids: number[],
  visible: () => Promise<VisibleProjects>,
): Promise<Map<number, IssueMove[]>> {
  const byIssue = new Map<number, IssueMove[]>();
  if (ids.length === 0) return byIssue;
  const rows = await db
    .select({
      issueId: issueEvents.issueId,
      payload: issueEvents.payload,
      createdAt: issueEvents.createdAt,
    })
    .from(issueEvents)
    .where(
      and(
        inArray(issueEvents.projectId, projectIds),
        eq(issueEvents.type, "moved_in"),
        inArray(issueEvents.issueId, ids),
      ),
    )
    .orderBy(asc(issueEvents.createdAt), asc(issueEvents.id));
  // Cards that never moved are the norm; only a hit pays for the lookup.
  if (rows.length === 0) return byIssue;
  const seen = (await visible()).ids;

  for (const row of rows) {
    const payload = row.payload as {
      from_project_id?: number | null;
      from_project?: string | null;
      from_number?: number | null;
    };
    const from = payload.from_project_id ?? null;
    const known = from !== null && seen.has(from);
    const list = byIssue.get(row.issueId) ?? [];
    list.push({
      at: row.createdAt.toISOString(),
      from_project_id: known ? from : null,
      from_project: known ? (payload.from_project ?? null) : null,
      from_number: known ? (payload.from_number ?? null) : null,
    });
    byIssue.set(row.issueId, list);
  }
  return byIssue;
}

/**
 * The issue by number, trash and all. Every caller gates the row it gets
 * back (see trash.ts) — loading first is what lets the gate tell "deleted"
 * apart from "never existed".
 */
export async function loadIssueRow(
  db: Db,
  projectId: number,
  number: number,
): Promise<IssueRow> {
  const rows = await db
    .select()
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.number, number)));
  const row = rows[0];
  if (!row) throw new NotFoundError("issue not found");
  return row;
}

/**
 * Bulk-assemble DTO parts for a set of issue rows (2 project-db queries).
 *
 * `projectIds` is a set so the inbox can bundle every project sharing one
 * database in a single pass (T-278). Single-project callers pass
 * `[project.id]`; ids are unique per database, so merging the status and
 * move lookups across projects cannot cross wires.
 */
export async function bundleIssues(
  ctx: AppContext,
  db: Db,
  projectIds: number[],
  rows: IssueRow[],
  /** Whose view this is; decides which move sources may be named. */
  actor: UserRow,
  /**
   * `metadata` names the namespaces to fetch alongside the page (T-282).
   * One extra query for the whole page, whatever its size — which is the
   * point of doing it here rather than per card: under PGlite a project's
   * queries share one handle, so the number of queries is the only thing
   * worth saving.
   */
  opts?: { metadata?: MetadataNamespaceSelector },
): Promise<IssueBundle[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const statusRows = await db
    .select()
    .from(statuses)
    .where(inArray(statuses.projectId, projectIds));
  const statusById = new Map(toStatuses(statusRows).map((s) => [s.id, s]));

  const labelRows = await db
    .select({ issueId: issueLabels.issueId, label: labels })
    .from(issueLabels)
    .innerJoin(labels, eq(issueLabels.labelId, labels.id))
    .where(inArray(issueLabels.issueId, ids));
  const assigneeRows = await db
    .select()
    .from(issueAssignees)
    .where(inArray(issueAssignees.issueId, ids));

  const metadataRows =
    opts?.metadata === undefined
      ? undefined
      : await metadataRowsFor(db, ids, opts.metadata);

  const projectOf = new Map(rows.map((r) => [r.id, r.projectId]));
  const onCard = (issueId: number, userId: number) => ({
    projectId: projectOf.get(issueId) as number,
    userId,
  });
  const refs = await getProjectUserRefs(ctx.router.system(), [
    ...rows.map((r) => onCard(r.id, r.authorId)),
    ...rows.flatMap((r) =>
      r.deletedBy === null ? [] : [onCard(r.id, r.deletedBy)],
    ),
    ...assigneeRows.map((a) => onCard(a.issueId, a.userId)),
    // Resolved in the same lookup rather than a second one, which is what
    // keeps `?metadata=` to exactly one extra query for a whole page.
    ...(metadataRows?.map((m) => onCard(m.issueId, m.updatedBy)) ?? []),
  ]);
  // One answer for both the moves and the block edges, and fetched only if
  // one of them turns out to need it: a page of cards that never moved and
  // nobody waits for pays nothing for the visibility walk.
  const visible = once(() => visibleProjects(ctx, actor));
  const moves = await movesOf(db, projectIds, ids, visible);
  const blocks = await blocksForIssues(
    ctx,
    projectIds,
    rows.map((r) => r.number),
    visible,
  );
  const metadata =
    metadataRows === undefined
      ? undefined
      : metadataEntriesByIssue(rows, metadataRows, refs);

  return rows.map((row) => {
    const status = statusById.get(row.statusId);
    if (!status) throw new Error(`issue ${row.id} has unknown status`);
    return {
      row,
      status,
      labels: sortLabels(
        labelRows
          .filter((l) => l.issueId === row.id)
          .map((l) => toLabel(l.label)),
      ),
      assignees: assigneeRows
        .filter((a) => a.issueId === row.id)
        .map((a) => refs(row.projectId, a.userId)),
      author: refs(row.projectId, row.authorId),
      deletedBy:
        row.deletedBy === null ? null : refs(row.projectId, row.deletedBy),
      moves: moves.get(row.id) ?? [],
      // Keyed by the pair, not by the number: a group of projects sharing one
      // database can hold the same number in two of them.
      blocks: blockSetsOf(blocks, row.projectId, row.number),
      ...(metadata === undefined
        ? {}
        : { metadata: metadata.get(row.id) ?? [] }),
    };
  });
}

async function validateStatusId(
  db: Db,
  projectId: number,
  statusId: number,
): Promise<Status> {
  const rows = await db
    .select()
    .from(statuses)
    .where(and(eq(statuses.id, statusId), eq(statuses.projectId, projectId)));
  const row = rows[0];
  if (!row) throw new ValidationFailedError("unknown status_id");
  return toStatus(row);
}

async function validateLabelIds(
  db: Db,
  projectId: number,
  ids: number[],
): Promise<Array<typeof labels.$inferSelect>> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(labels)
    .where(and(eq(labels.projectId, projectId), inArray(labels.id, ids)));
  if (rows.length !== new Set(ids).size) {
    throw new ValidationFailedError("unknown label_ids");
  }
  return rows;
}

async function validateAssigneeIds(
  ctx: AppContext,
  projectId: number,
  ids: number[],
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await ctx.router
    .system()
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        inArray(projectMembers.userId, ids),
      ),
    );
  if (rows.length !== new Set(ids).size) {
    throw new ValidationFailedError("assignees must be project members");
  }
}

/**
 * Status, assignees and labels belong to `issue.triage`, but no route is only
 * about them: they ride along on the create and the update, both of which a
 * reporter may otherwise call. So the capability is enforced per field, at
 * both endpoints, rather than at either one's door.
 */
const mayTriage = (role: MemberRole): boolean => can(role, "issue.triage");

/**
 * Refused rather than quietly dropped: a 201 carrying a status the caller
 * did not ask for reads as success, and neither `todou issue create --status
 * Done` nor a form has any way to notice it did not take.
 *
 * An empty array is not a request. `label_ids` and `assignee_ids` default to
 * `[]` in the schema, so treating presence as intent — the rule `PATCH` can
 * use, where the same fields are optional — would refuse every issue a
 * reporter ever opened.
 */
function assertMaySetTriageFields(
  input: IssueCreateInput,
  role: MemberRole,
): void {
  if (mayTriage(role)) return;
  const asked =
    input.status_id !== undefined ||
    input.label_ids.length > 0 ||
    input.assignee_ids.length > 0;
  if (!asked) return;
  throw new ForbiddenError(
    `requires ${minRoleOf("issue.triage")} role (issue.triage): a reporter ` +
      "may open an issue but not set its status, labels or assignees",
  );
}

export async function createIssue(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: IssueCreateInput,
  agentContext: AgentContext | null = null,
): Promise<Issue> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "issue.create",
  );
  // Before the id validations below, so a reporter is told about the role
  // rather than about a label id they were never allowed to send.
  assertMaySetTriageFields(input, role);
  const db = await ctx.router.forProject(routeInfoOf(project));

  const labelRows = await validateLabelIds(db, project.id, input.label_ids);
  await validateAssigneeIds(ctx, project.id, input.assignee_ids);
  const assigneeRefs = await getUserRefs(
    ctx.router.system(),
    input.assignee_ids,
  );

  let status: { id: number; name: string };
  if (input.status_id === undefined) {
    // The project's default status wins; without one, first by position.
    const first = await db
      .select({ id: statuses.id, name: statuses.name })
      .from(statuses)
      .where(eq(statuses.projectId, project.id))
      .orderBy(
        desc(statuses.isDefault),
        asc(statuses.position),
        asc(statuses.id),
      )
      .limit(1);
    const found = first[0];
    if (found === undefined) {
      throw new ValidationFailedError("project has no statuses");
    }
    status = found;
  } else {
    status = await validateStatusId(db, project.id, input.status_id);
  }
  const statusId = status.id;
  const labelById = new Map(labelRows.map((l) => [l.id, l]));
  // What the card was born with (T-605). Setting these at creation writes no
  // status_changed, label_added or assigned, so without them a stream reader
  // assumes the card arrived in the default status, bare.
  const openedPayload: OpenedPayload = {
    status: { id: status.id, name: status.name },
    labels: sortLabels(
      [...new Set(input.label_ids)].flatMap((id) => {
        const label = labelById.get(id);
        return label
          ? [{ id: label.id, name: label.name, color: label.color }]
          : [];
      }),
    ),
    assignees: [...new Set(input.assignee_ids)].map((id) => ({
      id,
      login: assigneeRefs.get(id)?.login ?? "ghost",
    })),
  };

  const events: ChangeEvent[] = [];
  const refInputs = await loadReferenceInputs(ctx, db, project.id);
  const resolved = await resolveContent({
    ctx,
    db,
    project,
    actor,
    inputs: refInputs,
    text: input.body,
    self: null,
    replaces: null,
  });
  const title = input.title.trim();
  const row = await db.transaction(async (tx) => {
    // Before the number bump, so a refused create burns no number.
    await assertTitleRules(tx, project.id, title, input.body, true);
    const meta = await tx
      .update(projectMeta)
      .set({ nextIssueNumber: sql`${projectMeta.nextIssueNumber} + 1` })
      .where(eq(projectMeta.projectId, project.id))
      .returning({ next: projectMeta.nextIssueNumber });
    const next = meta[0]?.next;
    if (next === undefined) throw new Error("project_meta row missing");
    const number = next - 1;

    // The new-issue page uploads its files before the card exists, so the
    // body is written once and the card never shows as edited.
    const loose = await prepareLooseDrafts(
      tx,
      project,
      actor.id,
      resolved.storedText,
    );
    const inserted = await tx
      .insert(issues)
      .values({
        projectId: project.id,
        number,
        title,
        body: loose.text,
        statusId,
        authorId: actor.id,
      })
      .returning();
    const issue = inserted[0];
    if (!issue) throw new Error("issue insert returned no row");
    await attachLooseDrafts(tx, loose.drafts, issue.id);

    if (input.assignee_ids.length > 0) {
      await tx
        .insert(issueAssignees)
        .values(
          input.assignee_ids.map((userId) => ({ issueId: issue.id, userId })),
        );
    }
    if (input.label_ids.length > 0) {
      await tx
        .insert(issueLabels)
        .values(
          input.label_ids.map((labelId) => ({ issueId: issue.id, labelId })),
        );
    }
    const opened = await tx
      .insert(issueEvents)
      .values({
        projectId: project.id,
        issueId: issue.id,
        actorId: actor.id,
        type: "opened",
        payload: openedPayload,
        agentContext,
      })
      .returning({ id: issueEvents.id });

    events.push({
      entity: "issue",
      id: issue.id,
      action: "created",
      issue_number: number,
      // A brand-new card: every set is exactly what the caller passed, so
      // all three travel and no reader has to guess at an omission (T-279).
      list_row: {
        kind: "fields",
        status_id: statusId,
        label_ids: input.label_ids,
        assignee_ids: input.assignee_ids,
      },
    });
    const openedId = opened[0]?.id;
    if (openedId !== undefined) {
      events.push({
        entity: "timeline",
        id: openedId,
        action: "created",
        issue_number: number,
      });
    }

    const refs = await recordLocalReferences(
      tx,
      project,
      actor.id,
      { issueNumber: number },
      resolved.local,
      agentContext,
    );
    await recordIssueMentions(
      tx,
      {
        project,
        actorId: actor.id,
        issueId: issue.id,
        commentId: null,
      },
      resolved.mentions,
    );
    events.push(
      ...(await commitDraftAttachments(
        tx,
        project,
        actor.id,
        [loose.text],
        agentContext,
      )),
    );
    events.push(...refs);
    return issue;
  });

  for (const e of events) ctx.bus.publish(project.id, e);
  await recordCrossReferences(
    ctx,
    actor,
    project,
    { issueNumber: row.number },
    resolved.cross,
    agentContext,
  );
  const bundles = await bundleIssues(ctx, db, [project.id], [row], actor);
  const bundle = bundles[0];
  if (!bundle) throw new Error("bundle missing");
  return toIssueWithBody(ctx, bundle);
}

export async function getIssue(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  number: number,
  opts?: { metadata?: MetadataNamespaceSelector },
): Promise<Issue> {
  // A card link is the kind of address that gets written down, so who may
  // follow it is decided by where the card is now (T-242), not by the
  // project the URL names.
  const { project, role } = await projectForRead(ctx, actor, slug);
  const db = await ctx.router.forProject(routeInfoOf(project));
  const row = await loadIssueRow(db, project.id, number);
  assertIssueReadable(row, actor, role);
  const bundle = (
    await bundleIssues(ctx, db, [project.id], [row], actor, opts)
  )[0];
  if (!bundle) throw new Error("bundle missing");
  return toIssueWithBody(ctx, bundle);
}

/**
 * The half-open window `[from, hi)` one list cursor calls "equal", and the
 * id it ties on. `v` comes in two precisions: microsecond text from current
 * servers, milliseconds from cursors minted before the T-69 fix. A
 * millisecond `v` cannot order rows inside its own millisecond, so its
 * window is the whole `[v, v+1ms)` and the id tie-break decides; a
 * microsecond `v` spans a single `timestamptz` tick. `hi` is the exclusive
 * upper bound either way, the same end convention as
 * timeline.ts#cursorBounds.
 *
 * Both bounds are already-cast SQL rather than bare strings: `updated_at` is
 * a date-mode column, so drizzle would call `.toISOString()` on a bound
 * value, and routing through a `Date` would truncate the microseconds
 * test/issue-list-cursor.test.ts exists to protect.
 */
export function listCursorBounds(cur: ListCursor): {
  from: SQL;
  hi: SQL;
  id: number;
} {
  const v = String(cur.v);
  if (Number.isNaN(Date.parse(v))) {
    throw new ValidationFailedError("malformed cursor");
  }
  const exact = /\.\d{4,}/.test(v);
  return {
    from: sql`${v}::timestamptz`,
    hi: exact
      ? sql`${v}::timestamptz + interval '1 microsecond'`
      : sql`${new Date(Date.parse(v) + 1).toISOString()}::timestamptz`,
    id: cur.i,
  };
}

/**
 * Cursor predicate for the date sorts — the single-table version of the rule
 * in timeline.ts#beyondBounds.
 *
 * Branchless on the cursor's precision on purpose: user-issues.ts drives the
 * same predicate off a VALUES table where one row's cursor may be a
 * microsecond one and the next row's a legacy millisecond one, and a shared
 * SQL predicate cannot branch per row. Every precision difference is
 * absorbed into `hi` instead, which each row computes for itself.
 */
export function timeAdvance(
  sortColumn: AnyPgColumn,
  cur: ListCursor,
  ascending: boolean,
): SQL | undefined {
  const { from, hi, id } = listCursorBounds(cur);
  const strict = ascending ? gte(sortColumn, hi) : lt(sortColumn, from);
  const equal = and(gte(sortColumn, from), lt(sortColumn, hi));
  const tie = and(equal, (ascending ? gt : lt)(issues.id, id));
  return or(strict, tie);
}

/**
 * WHERE clauses for the category-neutral list filters, shared by list,
 * counts and search (T-141 — every search branch joins `issues`, so the
 * same conditions narrow all three domains). Returns null when a filter
 * provably matches nothing.
 *
 * `trash` swaps the default "live cards only" for the trash view: only
 * deleted cards, narrowed to the ones this viewer may see there. An author
 * with no deleted cards gets an empty page rather than an error — the trash
 * is a view, not a privilege one passes or fails.
 *
 * A card-scoped viewer (T-788) is narrowed to its own cards here, in SQL,
 * for the same pagination reason `live` is.
 */
export async function issueFilterConditions(
  db: Db,
  projectId: number,
  query: Omit<IssueCountsQuery, "deleted">,
  viewer: { actor: UserRow; role: MemberRole; trash?: boolean },
): Promise<SQL[] | null> {
  const conditions: SQL[] = [eq(issues.projectId, projectId)];
  conditions.push(viewer.trash ? isNotNull(issues.deletedAt) : live);
  if (
    cardScoped(viewer.role) ||
    (viewer.trash === true && viewer.role !== "admin")
  ) {
    conditions.push(eq(issues.authorId, viewer.actor.id));
  }

  if (query.status !== undefined) {
    conditions.push(inArray(issues.statusId, query.status));
  }
  if (query.label !== undefined) {
    // Any-of semantics for multi-label filters.
    const tagged = await db
      .select({ issueId: issueLabels.issueId })
      .from(issueLabels)
      .where(inArray(issueLabels.labelId, query.label));
    const ids = [...new Set(tagged.map((t) => t.issueId))];
    if (ids.length === 0) return null;
    conditions.push(inArray(issues.id, ids));
  }
  if (query.assignee !== undefined) {
    const assigned = await db
      .select({ issueId: issueAssignees.issueId })
      .from(issueAssignees)
      .where(eq(issueAssignees.userId, query.assignee));
    const ids = assigned.map((a) => a.issueId);
    if (ids.length === 0) return null;
    conditions.push(inArray(issues.id, ids));
  }
  if (query.q !== undefined && query.q !== "") {
    const pattern = `%${query.q.replaceAll(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const textMatch = or(
      ilike(issues.title, pattern),
      ilike(issues.body, pattern),
    );
    if (textMatch) conditions.push(textMatch);
  }
  return conditions;
}

export async function listIssues(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  query: IssueListQuery,
): Promise<{ items: Issue[]; next_cursor: string | null; as_of?: string }> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "issue.list",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));

  // The trash orders by when a card went in, whatever `sort` says: deleting
  // deliberately leaves `updated_at` alone (it is not activity on the card,
  // see the column's own note), so no other column can express "most
  // recently thrown away".
  const sortColumn = query.deleted
    ? issues.deletedAt
    : {
        created: issues.createdAt,
        updated: issues.updatedAt,
        number: issues.number,
      }[query.sort];
  const byNumber = !query.deleted && query.sort === "number";
  const direction = query.order === "asc" ? asc : desc;
  const beyond = query.order === "asc" ? gt : lt;

  const conditions = await issueFilterConditions(db, project.id, query, {
    actor,
    role,
    trash: query.deleted,
  });
  if (conditions === null) return { items: [], next_cursor: null };

  if (query.numbers !== undefined) {
    conditions.push(inArray(issues.number, query.numbers));
  }
  if (query.blocked !== undefined) {
    // The edges are in another database, so this cannot be a join; it is a
    // set that the paginated query then narrows by. Bounded by the project's
    // edge count rather than its card count, which is what makes carrying it
    // in memory reasonable — and keeps every page of the result whole, the
    // way a post-filter over rows would not.
    const blocked = await blockedNumbersIn(ctx, project.id);
    if (query.blocked) {
      if (blocked.length === 0) return { items: [], next_cursor: null };
      conditions.push(inArray(issues.number, blocked));
    } else if (blocked.length > 0) {
      conditions.push(notInArray(issues.number, blocked));
    }
  }
  if (query.category !== undefined) {
    const catStatuses = await db
      .select({ id: statuses.id })
      .from(statuses)
      .where(
        and(
          eq(statuses.projectId, project.id),
          eq(statuses.category, query.category),
        ),
      );
    const ids = catStatuses.map((s) => s.id);
    if (ids.length === 0) return { items: [], next_cursor: null };
    conditions.push(inArray(issues.statusId, ids));
  }
  if (query.cursor !== undefined) {
    const cur = decodeCursor(query.cursor, byNumber);
    const advance = byNumber
      ? or(
          beyond(sortColumn, Number(cur.v)),
          and(eq(sortColumn, Number(cur.v)), beyond(issues.id, cur.i)),
        )
      : timeAdvance(sortColumn, cur, query.order === "asc");
    if (advance) conditions.push(advance);
  }

  const rows = await db
    .select({
      row: issues,
      // Cursors need the sort value at full precision; see ListCursor.
      ts: microIso(byNumber ? issues.createdAt : sortColumn),
      // Before what is unread is read, below: a comment that arrives between
      // the two is on the page and past this, so it takes another read, never
      // the other way round.
      asOf: microIso(sql`now()`),
    })
    .from(issues)
    .where(and(...conditions))
    .orderBy(direction(sortColumn), direction(issues.id))
    .limit(query.limit + 1);

  const page = rows.slice(0, query.limit).map((r) => r.row);
  const last = rows.at(query.limit - 1);
  const next_cursor =
    rows.length > query.limit && last
      ? encodeCursor({
          v: byNumber ? last.row.number : last.ts,
          i: last.row.id,
        })
      : null;

  const bundles = await bundleIssues(ctx, db, [project.id], page, actor, {
    metadata: query.metadata,
  });
  const visible = await visibleProjects(ctx, actor);
  const mutes = await loadMuteContext(
    ctx.router.system(),
    db,
    actor.id,
    [project.id],
    page.map((r) => r.id),
  );
  const { unread, counts, silenced } = await unreadIssueState(
    db,
    [project.id],
    actor.id,
    page.map((r) => r.id),
    visible,
    mutes,
    // One project's page: every row maps to it.
    new Map(page.map((r) => [r.id, project.id])),
  );
  const unblocked = await unblockedIssues(
    db,
    [project.id],
    actor.id,
    bundles,
    unread,
  );
  const reminded = await remindedReasons(
    db,
    actor.id,
    bundles.map(remindCandidateOf),
  );
  return {
    items: bundles.map((b) => ({
      ...toIssue(b),
      unread: unread.has(b.row.id),
      unread_comments: counts.get(b.row.id) ?? 0,
      unblocked: unblocked.has(b.row.id),
      spec_review_reminded: reminded.spec.has(b.row.id),
      questions_reminded: reminded.questions.has(b.row.id),
      muted: silenced.get(b.row.id) ?? null,
    })),
    next_cursor,
    as_of: rows[0]?.asOf,
  };
}

export async function countIssuesByCategory(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  query: IssueCountsQuery,
): Promise<IssueCounts> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "issue.count",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));

  const counts: IssueCounts = { open: 0, closed: 0, by_status: {} };
  const conditions = await issueFilterConditions(db, project.id, query, {
    actor,
    role,
    trash: query.deleted,
  });
  if (conditions === null) return counts;

  const rows = await db
    .select({
      category: statuses.category,
      statusId: issues.statusId,
      count: sql<number>`count(*)`,
    })
    .from(issues)
    .innerJoin(statuses, eq(issues.statusId, statuses.id))
    .where(and(...conditions))
    .groupBy(statuses.category, issues.statusId);
  for (const row of rows) {
    counts[row.category] += Number(row.count);
    counts.by_status[String(row.statusId)] = Number(row.count);
  }
  return counts;
}

/** The fields `issue.update` grants below `issue.triage`, on your own issue. */
const OWN_ISSUE_FIELDS = new Set(["title", "body"]);

/**
 * `PATCH issue` is one gate over five fields, so lowering `issue.update` to
 * reporter would hand out the status column and the label set along with the
 * typo fix.
 *
 * Runs after `assertIssueWritable` so a card the caller may not see stays a
 * 404 rather than becoming a 403 that confirms it exists.
 */
function assertMayEditFields(
  input: IssueUpdateInput,
  before: { authorId: number | null },
  actor: UserRow,
  role: MemberRole,
): void {
  if (mayTriage(role)) return;
  const touched = Object.entries(input)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  const ownEditOnly =
    before.authorId === actor.id &&
    touched.every((field) => OWN_ISSUE_FIELDS.has(field));
  if (ownEditOnly) return;
  throw new ForbiddenError(
    `requires ${minRoleOf("issue.triage")} role (issue.triage): a reporter ` +
      "may only edit the title and body of their own issue",
  );
}

export async function updateIssue(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  number: number,
  input: IssueUpdateInput,
  agentContext: AgentContext | null = null,
): Promise<Issue> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "issue.update",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const before = await loadIssueRow(db, project.id, number);
  assertIssueWritable(before, actor, role);
  assertMayEditFields(input, before, actor, role);
  const title = input.title?.trim();
  if (title !== undefined || input.body !== undefined) {
    await assertTitleRules(
      db,
      project.id,
      title ?? before.title,
      input.body ?? before.body,
      title !== undefined,
    );
  }

  if (input.label_ids !== undefined) {
    await validateLabelIds(db, project.id, input.label_ids);
  }
  if (input.assignee_ids !== undefined) {
    await validateAssigneeIds(ctx, project.id, input.assignee_ids);
  }

  const statusRows = await db
    .select()
    .from(statuses)
    .where(eq(statuses.projectId, project.id));
  const statusById = new Map(statusRows.map((s) => [s.id, s]));
  if (input.status_id !== undefined && !statusById.has(input.status_id)) {
    throw new ValidationFailedError("unknown status_id");
  }

  // Pre-read project-db state and PREFETCH all system-db lookups here: in
  // shared placement both tiers share one PGlite connection, so a system
  // query issued inside the project transaction would deadlock it.
  const currentAssignees = new Set(
    (
      await db
        .select()
        .from(issueAssignees)
        .where(eq(issueAssignees.issueId, before.id))
    ).map((a) => a.userId),
  );
  const desiredAssignees = new Set(input.assignee_ids ?? []);
  const assigneeRefs =
    input.assignee_ids === undefined
      ? new Map()
      : await getUserRefs(ctx.router.system(), [
          ...new Set([...currentAssignees, ...desiredAssignees]),
        ]);

  const refInputs = await loadReferenceInputs(ctx, db, project.id);
  // Every save is read under the project the card is in now, at this instant.
  // A body that moved here carries links, not spellings, so there is nothing
  // left for an origin anchor to disagree about (T-266).
  const rescanned =
    input.body === undefined || input.body === before.body
      ? null
      : await resolveContent({
          ctx,
          db,
          project,
          actor,
          inputs: refInputs,
          text: input.body,
          self: { projectId: project.id, number },
          replaces: before.body,
        });
  // Sending `#12` where `[#12](…)` is already stored resolves to what is
  // there. That is not an edit: recording a revision of identical text and
  // stamping "(edited)" on it would punish a client for writing the token
  // form, which is exactly what clients are told to keep doing.
  const resolved =
    rescanned !== null && rescanned.storedText === before.body
      ? null
      : rescanned;

  const events: ChangeEvent[] = [];
  const pushTimeline = (eventId: number | undefined) => {
    if (eventId !== undefined) {
      events.push({
        entity: "timeline",
        id: eventId,
        action: "created",
        issue_number: number,
      });
    }
  };

  await db.transaction(async (tx) => {
    const addEvent = async (
      type: (typeof issueEvents.$inferInsert)["type"],
      payload: Record<string, unknown>,
    ) => {
      const inserted = await tx
        .insert(issueEvents)
        .values({
          projectId: project.id,
          issueId: before.id,
          actorId: actor.id,
          type,
          payload,
          agentContext,
        })
        .returning({ id: issueEvents.id });
      pushTimeline(inserted[0]?.id);
    };

    if (title !== undefined && title !== before.title) {
      await addEvent("title_changed", {
        from: before.title,
        to: title,
      });
    }

    if (input.status_id !== undefined && input.status_id !== before.statusId) {
      const to = statusById.get(input.status_id);
      if (!to) throw new ValidationFailedError("unknown status_id");
      const { type, payload } = statusEventOf(
        statusById.get(before.statusId),
        to,
      );
      await addEvent(type, payload);
    }

    if (input.assignee_ids !== undefined) {
      const current = currentAssignees;
      const desired = desiredAssignees;
      const refs = assigneeRefs;
      for (const userId of desired) {
        if (!current.has(userId)) {
          await tx
            .insert(issueAssignees)
            .values({ issueId: before.id, userId });
          const ref = refs.get(userId);
          await addEvent("assigned", {
            user: { id: userId, login: ref?.login ?? "ghost" },
          });
        }
      }
      for (const userId of current) {
        if (!desired.has(userId)) {
          await tx
            .delete(issueAssignees)
            .where(
              and(
                eq(issueAssignees.issueId, before.id),
                eq(issueAssignees.userId, userId),
              ),
            );
          const ref = refs.get(userId);
          await addEvent("unassigned", {
            user: { id: userId, login: ref?.login ?? "ghost" },
          });
        }
      }
    }

    if (input.label_ids !== undefined) {
      const currentRows = await tx
        .select({ labelId: issueLabels.labelId, label: labels })
        .from(issueLabels)
        .innerJoin(labels, eq(issueLabels.labelId, labels.id))
        .where(eq(issueLabels.issueId, before.id));
      const current = new Map(currentRows.map((r) => [r.labelId, r.label]));
      const desired = new Set(input.label_ids);
      const allLabels = await tx
        .select()
        .from(labels)
        .where(eq(labels.projectId, project.id));
      const labelById = new Map(allLabels.map((l) => [l.id, l]));

      for (const labelId of desired) {
        if (!current.has(labelId)) {
          await tx.insert(issueLabels).values({ issueId: before.id, labelId });
          const label = labelById.get(labelId);
          await addEvent("label_added", {
            label: label
              ? { id: label.id, name: label.name, color: label.color }
              : { id: labelId },
          });
        }
      }
      for (const [labelId, label] of current) {
        if (!desired.has(labelId)) {
          await tx
            .delete(issueLabels)
            .where(
              and(
                eq(issueLabels.issueId, before.id),
                eq(issueLabels.labelId, labelId),
              ),
            );
          await addEvent("label_removed", {
            label: { id: label.id, name: label.name, color: label.color },
          });
        }
      }
    }

    const patch: Partial<typeof issues.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (title !== undefined) patch.title = title;
    if (resolved !== null) patch.body = resolved.storedText;
    if (input.status_id !== undefined) patch.statusId = input.status_id;
    if (resolved !== null) {
      // History, not timeline: body edits record a revision (the
      // superseded text) and deliberately emit no event.
      await recordRevision(tx, {
        projectId: project.id,
        subjectType: "issue_body",
        subjectId: before.id,
        body: before.body,
        actorId: actor.id,
        agentContext,
      });
      patch.bodyEditedAt = new Date();
    }
    await tx.update(issues).set(patch).where(eq(issues.id, before.id));

    if (resolved !== null) {
      const refs = await recordLocalReferences(
        tx,
        project,
        actor.id,
        { issueNumber: number },
        resolved.local,
        agentContext,
      );
      await recordIssueMentions(
        tx,
        {
          project,
          actorId: actor.id,
          issueId: before.id,
          commentId: null,
        },
        resolved.mentions,
      );
      events.push(
        ...(await commitDraftAttachments(
          tx,
          project,
          actor.id,
          [resolved.storedText],
          agentContext,
        )),
      );
      events.push(...refs);
    }
  });

  // Whether this save could move the row between lists, answered from the
  // sets the caller handed us rather than from a read-back (T-279). A save
  // that names none of the three moved `updated_at` and the badges only —
  // and the sets it does not name are left out, which is what tells a client
  // to keep the value it has.
  const movesMembership =
    input.status_id !== undefined ||
    input.label_ids !== undefined ||
    input.assignee_ids !== undefined;
  events.push({
    entity: "issue",
    id: before.id,
    action: "updated",
    issue_number: number,
    list_row: movesMembership
      ? {
          kind: "fields",
          status_id: input.status_id ?? before.statusId,
          // Left out rather than set to undefined, so a subscriber reading
          // the object off the bus sees the same shape as one reading the
          // JSON off the wire.
          ...(input.label_ids === undefined
            ? {}
            : { label_ids: input.label_ids }),
          ...(input.assignee_ids === undefined
            ? {}
            : { assignee_ids: [...desiredAssignees] }),
        }
      : { kind: "activity" },
  });
  for (const e of events) ctx.bus.publish(project.id, e);
  if (resolved !== null) {
    await recordCrossReferences(
      ctx,
      actor,
      project,
      { issueNumber: number },
      resolved.cross,
      agentContext,
    );
  }
  // After the commit, under the same discipline as the cross-references
  // above: the verdict is decided here, in the blocker's own database, and
  // only its conclusion travels (T-377). A save that did not move the status
  // cannot move any verdict, so it asks nothing.
  if (input.status_id !== undefined && input.status_id !== before.statusId) {
    const changes = await evaluateBlockerStatus(ctx, project, db, [number]);
    await announceBlockChanges(ctx, changes, actor.id, agentContext);
  }

  const after = await loadIssueRow(db, project.id, number);
  const bundle = (await bundleIssues(ctx, db, [project.id], [after], actor))[0];
  if (!bundle) throw new Error("bundle missing");
  return toIssueWithBody(ctx, bundle);
}

/**
 * Delete and restore share everything but the direction, so they share the
 * body too: the same author-or-admin gate, the same "already in that state"
 * 409, the same event-plus-pointer shape.
 *
 * Neither touches `updated_at`. Moving a card in or out of the trash is not
 * activity on the card — the trash sorts by `deleted_at`, and a restored
 * card must come back exactly where it left the list.
 */
async function setTrashed(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  number: number,
  trashed: boolean,
  agentContext: AgentContext | null,
): Promise<{ project: ProjectRow; db: Db; row: IssueRow }> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "issue.trash",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const gate = (row: IssueRow) => {
    // Ahead of the tombstone, as in `assertIssueWritable` (T-788).
    if (!cardInScope(row, actor, role)) {
      throw new NotFoundError("issue not found");
    }
    // A card that moved, or is being copied, belongs to the move (T-666):
    // trashing it here would answer 204 while the copy lives on elsewhere.
    if (row.movedAt !== null) throw new IssueMovedError(row, true, true);
    if (row.movingSince !== null) throw new IssueMovingError();
    // Visibility before permission: to someone who may not see this card in
    // the trash it must look like it was never there.
    if (row.deletedAt !== null && !seesTrashed(row, actor, role)) {
      throw new NotFoundError("issue not found");
    }
    if (role !== "admin" && row.authorId !== actor.id) {
      throw new ForbiddenError(
        "only the author or a project admin may delete or restore an issue",
      );
    }
    if (trashed && row.deletedAt !== null) {
      throw new ConflictError("this issue is already in the trash");
    }
    if (!trashed && row.deletedAt === null) {
      throw new ConflictError("this issue is not in the trash");
    }
  };
  const row = await loadIssueRow(db, project.id, number);
  gate(row);
  await ctx.testHooks?.beforeTrashWrite?.();

  const events: ChangeEvent[] = [];
  const after = await db.transaction(async (tx) => {
    // The gate read a snapshot, so the write carries its state half as a
    // predicate. A colocated move holds this row until it commits, and the
    // freeze is guarded the same way, so of a move and a trash exactly one
    // lands.
    const updated = await tx
      .update(issues)
      .set(
        trashed
          ? { deletedAt: new Date(), deletedBy: actor.id }
          : { deletedAt: null, deletedBy: null },
      )
      .where(
        and(
          eq(issues.id, row.id),
          isNull(issues.movedAt),
          isNull(issues.movingSince),
          trashed ? isNull(issues.deletedAt) : isNotNull(issues.deletedAt),
        ),
      )
      .returning();
    const next = updated[0];
    if (!next) {
      gate(await loadIssueRow(tx, project.id, number));
      throw new Error("trash write matched no row the gate let through");
    }

    const inserted = await tx
      .insert(issueEvents)
      .values({
        projectId: project.id,
        issueId: row.id,
        actorId: actor.id,
        // No payload: actor and timestamp are the whole record. A title in
        // here would survive the deletion it is recording.
        type: trashed ? "deleted" : "restored",
        payload: {},
        agentContext,
      })
      .returning({ id: issueEvents.id });
    const eventId = inserted[0]?.id;
    if (eventId !== undefined) {
      events.push({
        entity: "timeline",
        id: eventId,
        action: "created",
        issue_number: number,
      });
    }
    return next;
  });

  events.push({
    entity: "issue",
    id: row.id,
    action: trashed ? "deleted" : "updated",
    issue_number: number,
    // On the way in, `gone` and nothing else: a reader who cannot see the
    // trash must not learn this card's status and labels from an event about
    // its disappearance (T-279). On the way out, only the status — the
    // labels and assignees never moved.
    list_row: trashed
      ? { kind: "gone" }
      : { kind: "fields", status_id: row.statusId },
  });
  for (const e of events) ctx.bus.publish(project.id, e);
  // The trash suspends the edges this card blocks rather than clearing them
  // (T-377): a card nobody can reach is not one whose work is done, and it
  // may be restored a minute later.
  await markBlockerDeleted(ctx, project, [number], trashed);
  return { project, db, row: after };
}

/** Move an issue to the trash (T-145); reversible via restoreIssue. */
export async function deleteIssue(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  number: number,
  agentContext: AgentContext | null = null,
): Promise<void> {
  await setTrashed(ctx, actor, slug, number, true, agentContext);
}

export async function restoreIssue(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  number: number,
  agentContext: AgentContext | null = null,
): Promise<Issue> {
  const { project, db, row } = await setTrashed(
    ctx,
    actor,
    slug,
    number,
    false,
    agentContext,
  );
  const bundle = (await bundleIssues(ctx, db, [project.id], [row], actor))[0];
  if (!bundle) throw new Error("bundle missing");
  return toIssueWithBody(ctx, bundle);
}
