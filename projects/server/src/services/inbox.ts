import {
  type CapabilityId,
  can,
  INBOX_REASONS,
  type InboxItem,
  type InboxPage,
  type InboxQuery,
  type InboxRowState,
  isInboxFor,
  type MemberRole,
  type MePrefs,
  type MuteReason,
  waitsOnReader,
} from "@todou/shared";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  max,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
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
  specVersions,
  statuses,
} from "../db/project-schema.ts";
import {
  type AccessibleProjectRow,
  accessibleProjectRows,
  requireCapabilities,
  routeInfoOf,
} from "./access.ts";
import { cardKey, freeOfBlockers, freeOfBlockersKeys } from "./blocks.ts";
import {
  crossRefVisibleCondition,
  type VisibleProjects,
  visibleProjects,
} from "./cross-references.ts";
import { bundleIssues, type IssueBundle, toIssue } from "./issues.ts";
import { loadIssueMutes, loadMuteContext, loadMutedProjects } from "./mutes.ts";
import { readPrefs } from "./prefs.ts";
import { toProjectBrief } from "./projects.ts";
import {
  ensureFrontiers,
  frontierJoin,
  remindCandidateOf,
  remindedReasons,
  strongEventCounts,
  unreadIssueState,
} from "./reads.ts";
import { currentRefPrefixes } from "./references.ts";
import { live } from "./trash.ts";

type GroupSlice = {
  items: InboxItem[];
  counts: Map<string, number>;
  /** By project too: what those rows have unread, all together. */
  comments: Map<string, number>;
  /** The same by reason, of the projects `limit` trimmed (T-1177). */
  byReason: Map<string, Record<string, number>>;
  /** This database's clock as it was read. */
  asOf?: string;
};

/**
 * What the keep-check already decided about a row, held while the group waits
 * to learn its newest foreign event — `last_activity_at` needs that, and the
 * trimmed path only fetches it for rows that got this far.
 */
type KeptState = {
  isUnread: boolean;
  unreadComments: number;
  pendingSpecReview: boolean;
  openQuestions: number;
  specReminded: boolean;
  questionsReminded: boolean;
  specCreatedAt: Date | undefined;
  mentionsYou: boolean;
  mentionLatest: Date | undefined;
  unblocked: boolean;
};

/**
 * Whether one issue belongs in one user's inbox, given the facts about it.
 * Pure and exported because two paths need the same answer from different
 * fetches (T-273): the list below reads its facts in bulk, the per-event
 * judgement on the SSE path reads one card's. A second copy of these rules
 * would drift, and drift here reads as "someone wrote to you and the badge
 * stayed dark".
 *
 * `pendingSpecReview` and `openQuestions` come back out because callers
 * report them: they are what the row says the issue is waiting for.
 *
 * Both are work for whoever may do it. A reader whose role cannot answer or
 * cannot review is not who the card waits for, and nothing they could do
 * would ever clear it (T-1094), so for them the reason does not exist.
 *
 * Two things retire those two reasons. Closing the card retires both for
 * good (T-111). A status that reminds once retires each after the reader has
 * read past it (T-1001): `specReminded` and `questionsReminded` say so, and
 * then the reason no longer holds the row, nor exempts it from the
 * `show_weak_unread` filter. Unlike the close, the reasons still come back
 * out, because the row stays to say what the card waits for whenever
 * something else keeps it.
 */
export function inboxKeepCheck(input: {
  isClosed: boolean;
  isUnread: boolean;
  unreadComments: number;
  /** Author of the current spec version, when it is still unreviewed. */
  specAuthorId: number | null;
  openQuestions: number;
  /** The pending spec has already reminded this reader (T-1001). */
  specReminded: boolean;
  /** Every open question has already reminded this reader (T-1001). */
  questionsReminded: boolean;
  userId: number;
  /** What the reader is in the card's project. */
  role: MemberRole;
  showWeakUnread: boolean;
  /** Why the mute gate holds this card quiet, when it does (T-372). */
  silenced: MuteReason | null;
  /** The reader was @-mentioned past their threshold (T-373). */
  mentionsYou: boolean;
  /**
   * Unread events that are not weak news (T-377). `block_cleared` is the
   * only member: it says the work may start now, and the reader most likely
   * to have turned `show_weak_unread` off is exactly the one who wanted it.
   * Same precedent as T-151 counting a card somebody else opened as the
   * first unread comment — an event, kept because of what it says.
   *
   * Weaker than a mention, and deliberately: this exempts a card from the
   * `show_weak_unread` filter alone, while a mention outranks the mute as
   * well. A muted card whose blocker clears stays quiet — the mute is the
   * reader saying they do not want this card's news, and a clearing is news
   * about the card; being named is news about them.
   *
   * Callers pass 0 while another blocker still holds the card (T-935): one
   * clearing out of two says nothing can start yet, so it is weak news like
   * any other event until the last one goes.
   */
  strongEvents: number;
}): { keep: boolean; pendingSpecReview: boolean; openQuestions: number } {
  // Closing an issue retires both pending reasons (T-111), so a closed
  // issue only survives on unread activity of its own — a new foreign
  // comment (or, with the weak toggle on, a foreign event). The flag goes
  // false with it: telling the reader to review a spec on a closed issue
  // is the staleness T-111 is about. A mention survives the close: being
  // named is news about you, not work waiting on the card.
  const pendingSpecReview =
    !input.isClosed &&
    can(input.role, "spec.review") &&
    input.specAuthorId !== null &&
    input.specAuthorId !== input.userId;
  const openQuestions =
    input.isClosed || !can(input.role, "question.answer")
      ? 0
      : input.openQuestions;
  const result = { pendingSpecReview, openQuestions };
  const specWaits = pendingSpecReview && !input.specReminded;
  const questionsWait = openQuestions > 0 && !input.questionsReminded;

  // A mention outranks every gate below (T-373): not the mute's business
  // ("this one they named me in" is exactly the exception a mute carves),
  // not `show_weak_unread`'s (it is stronger than a comment, not weaker),
  // and not T-111's (which retires pending work, not delivered news).
  if (input.mentionsYou) return { keep: true, ...result };

  // The mute gate goes next and answers nothing but the verdict: the
  // reasons above still come back out, because the callers report them
  // (T-372's unread stays truthful under a mute; so do these).
  if (input.silenced !== null) return { keep: false, ...result };

  // Candidates are a slight superset (e.g. an unreviewed spec the caller
  // pushed themself); only issues with a live reason stay.
  if (!input.isUnread && !specWaits && !questionsWait) {
    return { keep: false, ...result };
  }
  // Weak unread is event-only news, which `show_weak_unread` is allowed to
  // hide (T-77). A card someone else just opened never lands here: its top
  // post counts as the first unread comment (T-151).
  if (
    !input.showWeakUnread &&
    input.isUnread &&
    input.unreadComments === 0 &&
    input.strongEvents === 0 &&
    !specWaits &&
    !questionsWait
  ) {
    return { keep: false, ...result };
  }
  return { keep: true, ...result };
}

/**
 * One pass over the projects that share a database (T-278). Every query below
 * spans the whole group, because `project_id = $1` is the only thing that was
 * per-project about them — the rest are keyed by issue id, and issue ids are
 * unique within a database, which is exactly what a group is. Eight projects
 * in one database therefore cost the same fifteen queries as one.
 *
 * `includeEventScan` is separate from `showWeakUnread` on purpose: the first
 * decides whether discovery runs the event scan, the second is a judgement
 * rule. They are not the same question, and the test that pins the trimming
 * needs to vary one without touching the other. `includeEventScan: true` with
 * `showWeakUnread: false` is a safe combination — a wider candidate set,
 * unchanged judgement — which is why pinning the trimming takes no back door
 * into production code.
 *
 * Exported for that test alone; the route reaches it through `getInbox`.
 */
export async function groupInbox(
  ctx: AppContext,
  db: Db,
  projects: AccessibleProjectRow[],
  actor: UserRow,
  limit: number,
  showWeakUnread: boolean,
  includeEventScan: boolean,
  visible: VisibleProjects,
  /** Read once by `getInbox` and handed to every group (T-372). */
  mutedProjects: Set<number>,
): Promise<GroupSlice> {
  const userId = actor.id;
  const projectIds = projects.map((p) => p.id);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  // Before anything reads a threshold: the scans below take the frontier from
  // a join, and a project without a row there loses every one of its issues.
  await ensureFrontiers(db, projectIds, userId);

  // Candidate discovery mirrors unreadIssueState's thresholds — including
  // the asymmetry where a per-issue position older than the frontier keeps
  // counting comments (but not events) after it. unreadIssueState remains
  // the authority below; a stray candidate just falls out at the keep-check.
  const commentCand = await db
    .select({
      issueId: comments.issueId,
      latest: max(comments.createdAt),
      asOf: microIso(sql`now()`),
    })
    .from(comments)
    .leftJoin(
      issueReads,
      and(
        eq(issueReads.issueId, comments.issueId),
        eq(issueReads.userId, userId),
      ),
    )
    .leftJoin(readFrontiers, frontierJoin(userId, comments.projectId))
    .where(
      and(
        inArray(comments.projectId, projectIds),
        ne(comments.authorId, userId),
        sql`${comments.createdAt} > coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt})`,
      ),
    )
    .groupBy(comments.issueId);

  // Cards opened by someone else, on the comment threshold rather than the
  // event one: the top post counts as a comment (T-151), so the asymmetry
  // above applies to it too. `opened` reaches the event scan as well, but
  // only above the frontier floor — which would drop exactly the cards a
  // stale per-issue position is meant to keep.
  const issueCand = await db
    .select({ issueId: issues.id })
    .from(issues)
    .leftJoin(
      issueReads,
      and(eq(issueReads.issueId, issues.id), eq(issueReads.userId, userId)),
    )
    .leftJoin(readFrontiers, frontierJoin(userId, issues.projectId))
    .where(
      and(
        inArray(issues.projectId, projectIds),
        ne(issues.authorId, userId),
        sql`${issues.createdAt} > coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt})`,
      ),
    );

  // Both event scans come off this builder, differing in nothing but the id
  // restriction: the wide one discovers candidates, the narrow one only dates
  // the rows that survived the keep-check. Two spellings of this predicate is
  // how the trimmed path would start reporting timestamps the full path does
  // not, and nothing would say so.
  const eventScan = (onlyIssues?: number[]) =>
    db
      .select({
        issueId: issueEvents.issueId,
        latest: max(issueEvents.createdAt),
      })
      .from(issueEvents)
      .leftJoin(
        issueReads,
        and(
          eq(issueReads.issueId, issueEvents.issueId),
          eq(issueReads.userId, userId),
        ),
      )
      .leftJoin(readFrontiers, frontierJoin(userId, issueEvents.projectId))
      .where(
        and(
          inArray(issueEvents.projectId, projectIds),
          ne(issueEvents.actorId, userId),
          gt(issueEvents.createdAt, readFrontiers.frontierAt),
          sql`${issueEvents.createdAt} > coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt})`,
          crossRefVisibleCondition(
            visible.slugs,
            visible.ids,
            visible.cardScoped,
          ),
          onlyIssues === undefined
            ? undefined
            : inArray(issueEvents.issueId, onlyIssues),
        ),
      )
      .groupBy(issueEvents.issueId);

  const eventCand = includeEventScan ? await eventScan() : [];
  const strongCand = await strongEventCounts(db, projectIds, userId);

  // Closed issues are excluded here and neutralized again at the keep-check
  // below: once an issue is closed its unreviewed spec and unanswered
  // questions have lost their timeliness (T-111). Only a genuinely new
  // comment may still pull one in, and that arrives via commentCand.
  //
  // Asked only of the projects where the reader could do something about it
  // (T-1094). The keep-check drops the rest anyway, but only after bundling
  // every waiting card of the project, on every read of the inbox.
  const holding = (cap: CapabilityId) =>
    projects.filter((p) => can(p.viewerRole, cap)).map((p) => p.id);
  const pendingRows = await db
    .select({ id: issues.id })
    .from(issues)
    .innerJoin(statuses, eq(issues.statusId, statuses.id))
    .where(
      and(
        inArray(issues.projectId, projectIds),
        ne(statuses.category, "closed"),
        or(
          and(
            inArray(issues.projectId, holding("question.answer")),
            gt(issues.openQuestions, 0),
          ),
          and(
            inArray(issues.projectId, holding("spec.review")),
            eq(issues.specReviewStatus, "unreviewed"),
            isNotNull(issues.specVersion),
          ),
        ),
      ),
    );

  // The mention scan runs unconditionally (T-373): it is not an event scan,
  // so the derivation below — "with weak unread hidden, the event scan can
  // be skipped" — is untouched, but its candidate set now has a fourth
  // source. A card whose only news is a mention arrives here, or not at
  // all; same threshold as every scan above, same `ne` on the actor.
  const mentionCand = await db
    .select({
      issueId: issueMentions.issueId,
      latest: max(issueMentions.createdAt),
    })
    .from(issueMentions)
    .leftJoin(
      issueReads,
      and(
        eq(issueReads.issueId, issueMentions.issueId),
        eq(issueReads.userId, userId),
      ),
    )
    .leftJoin(readFrontiers, frontierJoin(userId, issueMentions.projectId))
    .where(
      and(
        inArray(issueMentions.projectId, projectIds),
        eq(issueMentions.userId, userId),
        ne(issueMentions.actorId, userId),
        sql`${issueMentions.createdAt} > coalesce(${issueReads.lastSeenAt}, ${readFrontiers.frontierAt})`,
      ),
    )
    .groupBy(issueMentions.issueId);

  const candidateIds = new Set<number>([
    ...commentCand.map((r) => r.issueId),
    ...issueCand.map((r) => r.issueId),
    ...eventCand.map((r) => r.issueId),
    ...strongCand.keys(),
    ...pendingRows.map((r) => r.id),
    ...mentionCand.map((r) => r.issueId),
  ]);
  if (candidateIds.size === 0) {
    return {
      items: [],
      counts: new Map(),
      comments: new Map(),
      byReason: new Map(),
    };
  }
  const ids = [...candidateIds];

  // The one choke point for the trash (T-145): candidates arrive from four
  // separate scans, but every item the inbox emits is built from these rows,
  // so filtering here is what makes "deleted → out of everyone's inbox"
  // hold no matter which scan turned the card up.
  //
  // The same choke point for a card-scoped project (T-788): a mention on
  // somebody else's card there must not surface the card.
  const scoped = projects.filter((p) => p.cardScoped).map((p) => p.id);
  const found = await db
    .select({ row: issues, asOf: microIso(sql`now()`) })
    .from(issues)
    .where(
      and(
        inArray(issues.id, ids),
        live,
        scoped.length === 0
          ? undefined
          : or(
              notInArray(issues.projectId, scoped),
              eq(issues.authorId, userId),
            ),
      ),
    );
  const rows = found.map(({ row }) => row);
  const bundles = await bundleIssues(ctx, db, projectIds, rows, actor);
  // The project half arrived from getInbox (one system-db read for all
  // groups); only the per-issue rows are this group's to fetch.
  const mutes = await loadIssueMutes(db, userId, ids, mutedProjects);
  const { unread, counts, silenced } = await unreadIssueState(
    db,
    projectIds,
    userId,
    ids,
    visible,
    mutes,
    // The rows just read carry their own project ids.
    new Map(rows.map((r) => [r.id, r.projectId])),
  );
  const reminded = await remindedReasons(
    db,
    userId,
    bundles.map(remindCandidateOf),
  );
  // Current version's author, for the "waiting for MY review" exclusion —
  // issues.spec_version is the denormalized current number (T-23).
  const specAuthors = new Map<number, { authorId: number; createdAt: Date }>();
  const unreviewedIds = rows
    .filter(
      (r) => r.specReviewStatus === "unreviewed" && r.specVersion !== null,
    )
    .map((r) => r.id);
  if (unreviewedIds.length > 0) {
    const versionRows = await db
      .select({
        issueId: specVersions.issueId,
        authorId: specVersions.authorId,
        createdAt: specVersions.createdAt,
      })
      .from(specVersions)
      .innerJoin(issues, eq(specVersions.issueId, issues.id))
      .where(
        and(
          inArray(specVersions.issueId, unreviewedIds),
          eq(specVersions.number, issues.specVersion),
        ),
      );
    for (const v of versionRows) specAuthors.set(v.issueId, v);
  }

  // Newest question comment per issue — an approximation used only for
  // ordering (an answered-then-reasked issue sorts slightly off, never
  // in or out of the inbox).
  const questionIds = rows.filter((r) => r.openQuestions > 0).map((r) => r.id);
  const questionTimes = new Map<number, Date>();
  if (questionIds.length > 0) {
    const qRows = await db
      .select({ issueId: comments.issueId, latest: max(comments.createdAt) })
      .from(comments)
      .where(
        and(
          inArray(comments.issueId, questionIds),
          sql`${comments.component}->>'type' = 'questions'`,
        ),
      )
      .groupBy(comments.issueId);
    for (const q of qRows) {
      if (q.latest !== null) questionTimes.set(q.issueId, q.latest);
    }
  }

  const commentLatest = new Map(
    commentCand.flatMap((r) => (r.latest ? [[r.issueId, r.latest]] : [])),
  );
  const mentionLatest = new Map(
    mentionCand.flatMap((r) => (r.latest ? [[r.issueId, r.latest]] : [])),
  );
  // unreadIssueState re-derived the mention set under its own threshold;
  // this is the same question for the whole group, so reuse the scan.
  const mentionsYou = new Set(mentionCand.map((r) => r.issueId));

  const kept: {
    bundle: IssueBundle;
    project: AccessibleProjectRow;
    state: KeptState;
  }[] = [];
  for (const bundle of bundles) {
    const row = bundle.row;
    const project = projectById.get(row.projectId);
    if (!project) throw new Error(`issue ${row.id} is outside the inbox group`);
    const isUnread = unread.has(row.id);
    const specAuthor = specAuthors.get(row.id);
    const unreadComments = counts.get(row.id) ?? 0;
    // A clearing only counts once nothing else holds the card (T-935).
    const strongEvents = freeOfBlockers(bundle.blocks.blocked_by)
      ? (strongCand.get(row.id) ?? 0)
      : 0;
    const { keep, pendingSpecReview, openQuestions } = inboxKeepCheck({
      isClosed: bundle.status.category === "closed",
      isUnread,
      unreadComments,
      specAuthorId: specAuthor?.authorId ?? null,
      openQuestions: row.openQuestions,
      specReminded: reminded.spec.has(row.id),
      questionsReminded: reminded.questions.has(row.id),
      userId,
      role: project.viewerRole,
      showWeakUnread,
      silenced: silenced.get(row.id) ?? null,
      mentionsYou: mentionsYou.has(row.id),
      strongEvents,
    });
    if (!keep) continue;
    kept.push({
      bundle,
      project,
      state: {
        isUnread,
        unreadComments,
        pendingSpecReview,
        openQuestions,
        specReminded: reminded.spec.has(row.id),
        questionsReminded: reminded.questions.has(row.id),
        specCreatedAt: specAuthor?.createdAt,
        mentionsYou: mentionsYou.has(row.id),
        mentionLatest: mentionLatest.get(row.id),
        unblocked: strongEvents > 0,
      },
    });
  }

  // When discovery skipped the event scan, `last_activity_at` still needs the
  // newest foreign event — it just needs it for the handful of rows that
  // stayed, not for every card in the group.
  const eventRows = includeEventScan
    ? eventCand
    : kept.length === 0
      ? []
      : await eventScan(kept.map((k) => k.bundle.row.id));
  const eventLatest = new Map(
    eventRows.flatMap((r) => (r.latest ? [[r.issueId, r.latest]] : [])),
  );

  // From the project's own database rather than its mirror in the system one:
  // the answer the project's reference settings will give.
  const prefixes =
    kept.length === 0
      ? new Map<number, string | null>()
      : await currentRefPrefixes(db, projectIds);

  // `limit` is per project, so the group's rows split back apart before
  // they are sorted and sliced. Count each project's full kept slice first:
  // one sort over the group would let a busy project eat a quiet one's rows.
  const slices = new Map<number, { item: InboxItem; at: Date }[]>();
  for (const { bundle, project, state } of kept) {
    const row = bundle.row;
    const at = [
      commentLatest.get(row.id),
      eventLatest.get(row.id),
      state.mentionsYou ? state.mentionLatest : undefined,
      // A reason that has already reminded does not date the row (T-1001).
      state.pendingSpecReview && !state.specReminded
        ? state.specCreatedAt
        : undefined,
      state.openQuestions > 0 && !state.questionsReminded
        ? questionTimes.get(row.id)
        : undefined,
    ]
      .filter((d): d is Date => d !== undefined)
      .reduce((a, b) => (a > b ? a : b), row.updatedAt);

    const { body: _body, ...listItem } = toIssue(bundle);
    const slice = slices.get(row.projectId) ?? [];
    slice.push({
      at,
      item: {
        ...listItem,
        unread: state.isUnread,
        unread_comments: state.unreadComments,
        project: {
          ...toProjectBrief(project),
          viewer_role: project.viewerRole,
          ref_prefix: prefixes.get(project.id) ?? null,
        },
        last_activity_at: at.toISOString(),
        pending_spec_review: state.pendingSpecReview,
        mentions_you: state.mentionsYou,
        unblocked: state.unblocked,
        spec_review_reminded: state.specReminded,
        questions_reminded: state.questionsReminded,
      },
    });
    slices.set(row.projectId, slice);
  }

  const items: InboxItem[] = [];
  const projectCounts = new Map<string, number>();
  const projectComments = new Map<string, number>();
  const byReason: GroupSlice["byReason"] = new Map();
  for (const [projectId, slice] of slices) {
    const project = projectById.get(projectId);
    if (!project) {
      throw new Error(`project ${projectId} is outside the inbox group`);
    }
    projectCounts.set(project.slug, slice.length);
    const unreadComments = slice.reduce(
      (sum, { item }) => sum + item.unread_comments,
      0,
    );
    if (unreadComments > 0) projectComments.set(project.slug, unreadComments);
    slice.sort((a, b) => b.at.getTime() - a.at.getTime());
    // What waits on the reader is sent however old it is: left out, nothing
    // on the page would say that somebody is waiting (T-1193). The newest of
    // the rest have the room that is left.
    let room = limit - slice.filter(({ item }) => waitsOnReader(item)).length;
    const sent = slice.filter(({ item }) => waitsOnReader(item) || room-- > 0);
    items.push(...sent.map((s) => s.item));
    if (sent.length < slice.length) {
      byReason.set(
        project.slug,
        Object.fromEntries(
          INBOX_REASONS.map((reason) => [
            reason,
            slice.reduce(
              (sum, { item }) =>
                isInboxFor(item, reason) ? sum + item.unread_comments : sum,
              0,
            ),
          ]),
        ),
      );
    }
  }
  return {
    items,
    counts: projectCounts,
    comments: projectComments,
    byReason,
    // The first scan's, where it found any: a comment that arrives after it is
    // past this, though a later scan may have turned its card up.
    asOf: commentCand[0]?.asOf ?? found[0]?.asOf,
  };
}

/**
 * The same question as `projectInbox`, asked about one issue: which row does
 * it occupy in this user's inbox right now (T-275)? `null` when it occupies
 * none. Same rules via `inboxKeepCheck`, different fetch — the list scans a
 * project, this reads one card, so the SSE path can tell a receiver what a
 * change did to their inbox without the list's cost.
 *
 * The return type used to be a boolean (T-273). Clients now compare the row
 * against the one they have cached, so the answer has to be the row itself:
 * a change that touches an issue already in the inbox without moving any of
 * these fields needs no refetch, and a boolean cannot say that.
 *
 * `prefs` and `visible` come from the caller because the SSE loop holds a
 * connection-lifetime copy of the visible set; `prefs` it re-reads per
 * judgement, since changing a preference emits no change event to
 * invalidate on.
 */
export async function inboxRowState(
  systemDb: Db,
  db: Db,
  /** With the role the reader holds there (T-1094), as the list's rows have. */
  project: AccessibleProjectRow,
  actor: UserRow,
  issueNumber: number,
  prefs: MePrefs,
  visible: VisibleProjects,
): Promise<InboxRowState | null> {
  const rows = await db
    .select({
      id: issues.id,
      openQuestions: issues.openQuestions,
      specReviewStatus: issues.specReviewStatus,
      specVersion: issues.specVersion,
      updatedAt: issues.updatedAt,
      category: statuses.category,
      remindOnce: statuses.remindOnce,
    })
    .from(issues)
    .innerJoin(statuses, eq(issues.statusId, statuses.id))
    .where(
      and(
        eq(issues.projectId, project.id),
        eq(issues.number, issueNumber),
        // Same choke point as the list's (T-145): a deleted issue is in
        // nobody's inbox, whichever way the caller arrived at it.
        live,
      ),
    );
  const row = rows[0];
  if (!row) return null;

  const mutes = await loadMuteContext(
    systemDb,
    db,
    actor.id,
    [project.id],
    [row.id],
  );
  const { unread, counts, silenced, mentioned } = await unreadIssueState(
    db,
    [project.id],
    actor.id,
    [row.id],
    visible,
    mutes,
    new Map([[row.id, project.id]]),
  );
  const reminded = await remindedReasons(db, actor.id, [
    {
      id: row.id,
      remindsOnce: row.remindOnce && row.category === "open",
      specPending:
        row.specReviewStatus === "unreviewed" && row.specVersion !== null,
      openQuestions: row.openQuestions,
    },
  ]);

  let specAuthorId: number | null = null;
  if (row.specReviewStatus === "unreviewed" && row.specVersion !== null) {
    const versionRows = await db
      .select({ authorId: specVersions.authorId })
      .from(specVersions)
      .where(
        and(
          eq(specVersions.issueId, row.id),
          eq(specVersions.number, row.specVersion),
        ),
      );
    specAuthorId = versionRows[0]?.authorId ?? null;
  }

  const counted =
    (await strongEventCounts(db, [project.id], actor.id, [row.id])).get(
      row.id,
    ) ?? 0;
  // The list reads the edges off its bundles; this path only pays for them
  // when there is a clearing to judge (T-935).
  const strong =
    counted > 0 &&
    (
      await freeOfBlockersKeys(systemDb, [
        { projectId: project.id, number: issueNumber },
      ])
    ).has(cardKey(project.id, issueNumber))
      ? counted
      : 0;
  const { keep, pendingSpecReview } = inboxKeepCheck({
    isClosed: row.category === "closed",
    isUnread: unread.has(row.id),
    unreadComments: counts.get(row.id) ?? 0,
    specAuthorId,
    openQuestions: row.openQuestions,
    specReminded: reminded.spec.has(row.id),
    questionsReminded: reminded.questions.has(row.id),
    userId: actor.id,
    role: project.viewerRole,
    showWeakUnread: prefs.show_weak_unread,
    silenced: silenced.get(row.id) ?? null,
    mentionsYou: mentioned.has(row.id),
    strongEvents: strong,
  });
  if (!keep) return null;

  return {
    updated_at: row.updatedAt.toISOString(),
    unread: unread.has(row.id),
    unread_comments: counts.get(row.id) ?? 0,
    // The two counters come from different places, which is what the
    // InboxItem the client has cached also does: `pending_spec_review` is
    // the keep-check's value, `open_questions` is the raw column, because
    // the list builds it through `toIssue` from `bundle.row.openQuestions`
    // (services/issues.ts). They differ on a closed issue that still holds
    // unanswered questions, and for a reader who may not answer them; a
    // fingerprint that used the keep-check's zero there would never match
    // the cached row.
    pending_spec_review: pendingSpecReview,
    open_questions: row.openQuestions,
    mentions_you: mentioned.has(row.id),
    unblocked: strong > 0,
    spec_review_reminded: reminded.spec.has(row.id),
    questions_reminded: reminded.questions.has(row.id),
  };
}

/**
 * Cross-project attention aggregation (T-97): flat, sorted by
 * last_activity_at desc — grouping is the client's business. A project db
 * being unreachable fails the whole request; a silently missing project
 * is worse than a loud error.
 *
 * Projects sharing a database are read in one pass, and the groups that remain
 * run concurrently (T-278) — under `placement=shared` that is a single group,
 * so this is the same shape as the loop it replaced.
 */
export async function getInbox(
  ctx: AppContext,
  actor: UserRow,
  query: InboxQuery,
): Promise<InboxPage> {
  let scope: AccessibleProjectRow[];
  if (query.projects === undefined) {
    scope = await accessibleProjectRows(ctx, actor, { cardScoped: "filter" });
  } else {
    scope = await requireCapabilities(ctx, actor, query.projects, "inbox.read");
  }

  const prefs = await readPrefs(ctx.router.system(), actor.id);
  // The full readable set, not `scope`: a request narrowed to two projects
  // still gets to see references from every project its caller can read.
  const visible = await visibleProjects(ctx, actor);

  // Read once here rather than per group: a project mute lives in the
  // system db, and every group needs the same answer (T-372).
  const mutedProjects = await loadMutedProjects(
    ctx.router.system(),
    actor.id,
    scope.map((p) => p.id),
  );

  const slices = await ctx.router.perDatabase(
    scope,
    routeInfoOf,
    (db, group): Promise<GroupSlice> =>
      groupInbox(
        ctx,
        db,
        group,
        actor,
        query.limit,
        prefs.show_weak_unread,
        // With weak unread hidden, the event scan cannot turn up a row that
        // survives: the four surviving reasons — unread comments, a mention,
        // a spec awaiting the reader, open questions — are each found by one
        // of the other scans, and an event-only card falls at the second
        // guard. So the scan runs only when weak unread is on. This is
        // derived from `inboxKeepCheck`, which means a new event-dependent
        // reason silently invalidates it; "trimming discovers the same page"
        // in test/inbox.test.ts is the guard that turns red instead. The
        // mention scan inside `groupInbox` is NOT gated on this flag: it is
        // its own scan, and a mention survives the weak toggle anyway.
        // Reminding once (T-1001) leaves the derivation standing: it only
        // retires the spec and question reasons, never adds one that an
        // event alone could bring.
        prefs.show_weak_unread,
        visible,
        mutedProjects,
      ),
  );

  const items = slices.flatMap((s) => s.items);
  items.sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at));
  const counts = new Map<string, number>(
    slices.flatMap((slice) => [...slice.counts]),
  );
  return {
    items,
    unread_counts: Object.fromEntries(counts),
    unread_comment_counts: Object.fromEntries(
      slices.flatMap((slice) => [...slice.comments]),
    ),
    unread_comments_by_reason: Object.fromEntries(
      slices.flatMap((slice) => [...slice.byReason]),
    ),
    as_of: Object.fromEntries(
      slices.flatMap(({ asOf, counts }) =>
        asOf === undefined
          ? []
          : [...counts.keys()].map((slug) => [slug, asOf]),
      ),
    ),
    truncated: slices.some((slice) => slice.byReason.size > 0),
  };
}
