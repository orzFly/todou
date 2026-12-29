// Project-tier schema. These tables live either in the system database
// (placement=shared) or in per-project databases (placement=dedicated).
// Every table keeps project_id and every query filters on it, so the same
// schema works in both placements and multiple projects may safely share
// one target database. References to users are LOGICAL ids into the system
// database — no foreign keys are possible across databases.
import type { AgentContext, CommentComponent } from "@todou/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * A trigram GIN index over one searchable text column (T-141).
 *
 * Project search is `ILIKE '%…%'` — substring, which is what a Chinese
 * query means, and what finding `WordDiff` inside `coalescedWordDiff`
 * needs. Postgres cannot use a btree index for a leading-wildcard pattern
 * at all, so without this every search is a sequential scan of the column;
 * with it a pattern of three characters or more (CJK included) plans as a
 * bitmap index scan. Shorter patterns still fall back to a scan — correct,
 * just not fast, see the note on the search service.
 */
const trigramIndex = (name: string, column: AnyPgColumn) =>
  index(name).using("gin", sql`${column} gin_trgm_ops`);

/**
 * One key of an `agent_context`, indexed as an expression (T-262).
 *
 * `harness:`/`session:` searches may carry no free term at all, and such a
 * query has no trigram index to anchor it — it would fall back to reading
 * every comment in the project, on the one connection every request for that
 * project shares. Queries that *do* carry a term never touch these: the
 * trigram index has already narrowed the candidates by then, and the JSON
 * extraction only runs on rows that already matched.
 */
const agentContextIndex = (name: string, column: AnyPgColumn, path: string) =>
  index(name).on(sql`(${column} ->> ${sql.raw(`'${path}'`)})`);

const id = () =>
  bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey();
const projectId = () => bigint("project_id", { mode: "number" }).notNull();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const projectMeta = pgTable("project_meta", {
  projectId: bigint("project_id", { mode: "number" }).primaryKey(),
  nextIssueNumber: bigint("next_issue_number", { mode: "number" })
    .notNull()
    .default(1),
  createdAt: createdAt(),
  // The clear line for block edges (T-377): a blocker at this status or past
  // it stops blocking; NULL falls back to the closed category. Here rather
  // than in the system tier's `projects` because the `statuses` row it names
  // is in this database — deciding whether a card has reached the line is
  // then one local comparison of positions.
  blockClearStatusId: bigint("block_clear_status_id", { mode: "number" }),
  // Read inside the issue transaction that the rule guards (T-785).
  requireTitle: boolean("require_title").notNull().default(false),
  // Which `INSIGHTS_VERSION` the two tables below were last filled in by, for
  // the whole project (T-1226). Behind the code's own, they are not to be read.
  insightsVersion: integer("insights_version").notNull().default(0),
});

export const insightsSettings = pgTable(
  "insights_settings",
  {
    projectId: bigint("project_id", { mode: "number" }).primaryKey(),
    revision: integer("revision").notNull().default(0),
    roles: jsonb("roles").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [
    check("insights_settings_revision_nonnegative", sql`${t.revision} >= 0`),
  ],
);

// Append-only internal reference-format history (T-80). NULL prefix = "#N".
// A history rather than one prefix because a slug-qualified ref may spell a
// prefix the project only used to write (T-214), and the one-off T-266
// rewrite reads legacy text under the format in force when it was written.
export const refFormats = pgTable(
  "ref_formats",
  {
    id: id(),
    projectId: projectId(),
    prefix: text("prefix"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("ref_formats_project_from_idx").on(t.projectId, t.effectiveFrom),
  ],
);

export const autolinks = pgTable(
  "autolinks",
  {
    id: id(),
    projectId: projectId(),
    prefix: text("prefix").notNull(),
    urlTemplate: text("url_template").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("autolinks_project_prefix_idx").on(t.projectId, t.prefix),
  ],
);

export const statuses = pgTable(
  "statuses",
  {
    id: id(),
    projectId: projectId(),
    name: text("name").notNull(),
    category: text("category", { enum: ["open", "closed"] }).notNull(),
    color: text("color").notNull().default("#6b7280"),
    position: integer("position").notNull(),
    // At most one default per project (enforced by updateStatus). When none
    // is set, new issues fall back to the first status by position.
    isDefault: boolean("is_default").notNull().default(false),
    // Specs and questions on a card here remind its reader once (T-1001).
    // Only an open status acts on it; a closed one keeps the value so a
    // category switched back restores it.
    remindOnce: boolean("remind_once").notNull().default(false),
  },
  (t) => [uniqueIndex("statuses_project_name_idx").on(t.projectId, t.name)],
);

export const labels = pgTable(
  "labels",
  {
    id: id(),
    projectId: projectId(),
    name: text("name").notNull(),
    color: text("color").notNull().default("#3b82f6"),
  },
  (t) => [uniqueIndex("labels_project_name_idx").on(t.projectId, t.name)],
);

export const issues = pgTable(
  "issues",
  {
    id: id(),
    projectId: projectId(),
    number: bigint("number", { mode: "number" }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    statusId: bigint("status_id", { mode: "number" })
      .notNull()
      .references(() => statuses.id),
    authorId: bigint("author_id", { mode: "number" }).notNull(),
    createdAt: createdAt(),
    // "Last activity on this card", not "last write to this row" (T-101):
    // comment create, attachment, question answered, spec push and spec
    // review all bump it alongside edits to the issue's own fields.
    // Deliberately left alone by: `referenced` (someone else's card must not
    // reorder this one's owner's list), `spec_comments_resolved` (cleanup,
    // and one review is resolved in several batches), and comment
    // edit/delete (a revision, not new activity).
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    bodyEditedAt: timestamp("body_edited_at", { withTimezone: true }),
    // Denormalized unanswered-question count (T-19). Safe against drift:
    // components are immutable and answer events append-only, so the only
    // writers are comment create (+N), first answer (-N), and the delete
    // of a still-unanswered question comment (-N).
    openQuestions: integer("open_questions").notNull().default(0),
    // Denormalized spec state (T-23), same bounded-writer discipline: push
    // bumps the version and resets the status, a review writes its verdict,
    // resolve/delete of an anchored comment moves the count. NULL version
    // and status = the issue has no spec.
    specVersion: integer("spec_version"),
    specReviewStatus: text("spec_review_status", {
      enum: ["unreviewed", "approved", "changes_requested", "withdrawn"],
    }),
    specUnresolvedComments: integer("spec_unresolved_comments")
      .notNull()
      .default(0),
    // Trash (T-145): NULL = live. The row and everything hanging off it stay
    // put, so restoring is clearing these two columns — and the unique index
    // below, untouched by a delete, is why a restore can never collide.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: bigint("deleted_by", { mode: "number" }),
    // Moving to another project (T-231) is two states, not one, and both are
    // read off this row so the synchronous gates in trash.ts never have to
    // consult the system database: moving_since is the cross-database copy
    // window (reads pass, writes 409), moved_at is the permanent tombstone
    // (reads redirect, writes 409). Where the card went is deliberately NOT
    // here — the address book answers that, and it stays right after a
    // second move.
    movingSince: timestamp("moving_since", { withTimezone: true }),
    movedAt: timestamp("moved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("issues_project_number_idx").on(t.projectId, t.number),
    index("issues_project_status_idx").on(t.projectId, t.statusId),
    index("issues_project_updated_idx").on(t.projectId, t.updatedAt),
    // The order a list comes in unless it is asked for another.
    index("issues_project_created_idx").on(t.projectId, t.createdAt, t.id),
    trigramIndex("issues_title_trgm_idx", t.title),
    trigramIndex("issues_body_trgm_idx", t.body),
  ],
);

export const issueAssignees = pgTable(
  "issue_assignees",
  {
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.userId] })],
);

export const issueLabels = pgTable(
  "issue_labels",
  {
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    labelId: bigint("label_id", { mode: "number" })
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.labelId] })],
);

// Machine-written state hung off an issue (T-282), shaped like k8s
// annotations. No surrogate id: the table is only ever reached through an
// issue, `(issue, namespace, key)` is the entry's name, and an upsert lands
// straight on the primary key — the same choice issue_labels and
// issue_assignees make.
//
// `project_id` is not only the schema-wide rule here: a search condition asks
// "which cards in this project have orch/phase = spec", and that direction
// starts from the project.
//
// The reverse-lookup index deliberately excludes `value`. A value may be 4096
// bytes while a btree entry tops out near 2704, so indexing it would make a
// legal write fail outright. `(project_id, namespace, key)` is selective
// enough; the equality on the value is done back in the heap.
export const issueMetadata = pgTable(
  "issue_metadata",
  {
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    namespace: text("namespace").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    // Where the current value came from, not a version: an overwrite replaces
    // both. Deliberately not a mirror of issues.updated_at — a metadata write
    // never bumps that one.
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: bigint("updated_by", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.namespace, t.key] }),
    index("issue_metadata_project_ns_key_idx").on(
      t.projectId,
      t.namespace,
      t.key,
    ),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    authorId: bigint("author_id", { mode: "number" }).notNull(),
    body: text("body").notNull(),
    // An `action` is a `/me` line (T-575). Fixed at creation like
    // `component`: an edit changes the text, never what the entry is.
    kind: text("kind", { enum: ["comment", "action"] })
      .notNull()
      .default("comment"),
    // Structured slot rendered after the body ({type:"questions",…}, T-19).
    // Immutable once written — updateComment never touches it.
    component: jsonb("component").$type<CommentComponent | null>(),
    // Self-reported client provenance (e.g. Claude Code session/model);
    // never authoritative — authorship stays author_id.
    agentContext: jsonb("agent_context").$type<AgentContext | null>(),
    createdAt: createdAt(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // Spec-comment resolution (T-23). One-way: set once, never cleared —
    // meaningful only for comments whose component is a spec anchor.
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: bigint("resolved_by", { mode: "number" }),
    // Hidden settled discussion (T-281). Same pair as `resolved_*` with one
    // difference: this one clears again, because unhiding is an equal entry
    // and not a repair. Unindexed like `resolved_by`, since no default read
    // filters on it — the batch selector reads one card's comments, which is
    // the issue_id scan it was doing anyway.
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    hiddenBy: bigint("hidden_by", { mode: "number" }),
  },
  (t) => [
    index("comments_issue_created_idx").on(t.issueId, t.createdAt),
    // The activity stream's sort key, `id` included because the cursor
    // compares on it: stopping at `created_at` leaves an incremental sort and
    // puts the resume boundary outside the index. One ascending index serves
    // both directions — `last=1` reads it backwards.
    index("comments_project_created_idx").on(t.projectId, t.createdAt, t.id),
    trigramIndex("comments_body_trgm_idx", t.body),
    agentContextIndex("comments_agent_idx", t.agentContext, "agent"),
    agentContextIndex("comments_session_idx", t.agentContext, "session_id"),
  ],
);

export const issueEvents = pgTable(
  "issue_events",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    actorId: bigint("actor_id", { mode: "number" }).notNull(),
    type: text("type", {
      enum: [
        "opened",
        "closed",
        "reopened",
        "status_changed",
        "title_changed",
        "label_added",
        "label_removed",
        "assigned",
        "unassigned",
        "referenced",
        "cross_referenced",
        "attachment_added",
        "attachment_deleted",
        "question_answered",
        "question_withdrawn",
        "spec_pushed",
        "spec_withdrawn",
        "spec_review",
        "spec_comments_resolved",
        "deleted",
        "restored",
        // The two halves of one move (T-231), paired by payload.move_token:
        // moved_out stays on the source tombstone, moved_in rides along to
        // the destination and is what the ownership intervals are read from.
        "moved_out",
        "moved_in",
        // Block edges (T-377). The first two land on both ends and say which
        // one they are in the payload; the last two only ever reach the
        // blocked end, whose work they are about.
        "block_added",
        "block_removed",
        "block_cleared",
        "block_reblocked",
      ],
    }).notNull(),
    payload: jsonb("payload").notNull().default({}),
    agentContext: jsonb("agent_context").$type<AgentContext | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    index("issue_events_issue_created_idx").on(t.issueId, t.createdAt),
    // Paired with comments_project_created_idx; same reasoning. Not made
    // partial on `live`: that predicate lives on `issues`, which a partial
    // index here cannot reach, and `types=` / `exclude_*` are optional, so a
    // partial index on them would go unused by every request omitting them.
    index("issue_events_project_created_idx").on(
      t.projectId,
      t.createdAt,
      t.id,
    ),
    // For the two that are looked for by themselves in all of a reader's
    // projects: where a card came from (the calendar) and whether it was
    // unblocked (the inbox). They are one event in a hundred, and all the
    // others were gone over to find them (T-1174).
    index("issue_events_rare_idx")
      .on(t.type, t.projectId, t.issueId, t.id)
      .where(sql`${t.type} in ('moved_in', 'block_cleared')`),
    agentContextIndex("issue_events_agent_idx", t.agentContext, "agent"),
    agentContextIndex("issue_events_session_idx", t.agentContext, "session_id"),
  ],
);

// One row per content-changing edit, holding the superseded text (snapshot
// BEFORE the edit). Polymorphic over what it versions — future subjects
// (e.g. spec files) extend the enum without a migration. No FKs by
// consequence: cleanup is the owning service's job.
export const revisions = pgTable(
  "revisions",
  {
    id: id(),
    projectId: projectId(),
    subjectType: text("subject_type", {
      enum: ["issue_body", "comment"],
    }).notNull(),
    subjectId: bigint("subject_id", { mode: "number" }).notNull(),
    body: text("body").notNull(),
    // Who performed the edit that replaced this content.
    actorId: bigint("actor_id", { mode: "number" }).notNull(),
    agentContext: jsonb("agent_context").$type<AgentContext | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    index("revisions_subject_idx").on(
      t.projectId,
      t.subjectType,
      t.subjectId,
      t.id,
    ),
  ],
);

// One row per `spec push` — the version list of an issue's spec (T-23).
// Versions are whole-set snapshots: reading v(N) never replays history.
export const specVersions = pgTable(
  "spec_versions",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    // Per-issue counter (v1, v2, …). Uniqueness doubles as the concurrency
    // backstop: two pushes racing to the same number cannot both land.
    number: integer("number").notNull(),
    authorId: bigint("author_id", { mode: "number" }).notNull(),
    message: text("message"),
    agentContext: jsonb("agent_context").$type<AgentContext | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("spec_versions_issue_number_idx").on(
      t.projectId,
      t.issueId,
      t.number,
    ),
    agentContextIndex("spec_versions_agent_idx", t.agentContext, "agent"),
    agentContextIndex(
      "spec_versions_session_idx",
      t.agentContext,
      "session_id",
    ),
  ],
);

// Full file snapshot per version; a file deleted in v(N) simply has no row
// there. Unchanged bodies repeat across versions — acceptable at markdown
// sizes (≤1MB × ≤64 files), and it keeps "file X at version N" one lookup.
export const specVersionFiles = pgTable(
  "spec_version_files",
  {
    id: id(),
    projectId: projectId(),
    versionId: bigint("version_id", { mode: "number" })
      .notNull()
      .references(() => specVersions.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    body: text("body").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [
    uniqueIndex("spec_version_files_version_path_idx").on(t.versionId, t.path),
    trigramIndex("spec_version_files_body_trgm_idx", t.body),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    projectId: projectId(),
    // Null only for a draft the new-issue page uploaded before its card
    // existed; `createIssue` attaches it to the card whose body links it.
    issueId: bigint("issue_id", { mode: "number" }).references(
      () => issues.id,
      { onDelete: "cascade" },
    ),
    uploaderId: bigint("uploader_id", { mode: "number" }).notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull(),
    // Uploaded from an editor whose text has not been sent yet (T-568): only
    // the uploader sees it, and nothing announces it until a text that links
    // it is written. One left behind is reaped by `reapDraftAttachments`.
    draft: boolean("draft").notNull().default(false),
    /** What a browser draws the image at; null when it is not known. */
    width: integer("width"),
    height: integer("height"),
    // Also true of a file that turned out to have no size to read, so that
    // `backfillDimensions` does not read it again at every start.
    measured: boolean("measured").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("attachments_storage_key_idx").on(t.storageKey),
    index("attachments_issue_idx").on(t.issueId),
    index("attachments_draft_created_idx")
      .on(t.createdAt)
      .where(sql`${t.draft}`),
    index("attachments_unmeasured_idx").on(t.id).where(sql`NOT ${t.measured}`),
    // Folded, not verbatim: two names differing only in case land on the same
    // file when downloaded into one directory (T-269). NFC folding happens at
    // the upload entrance instead, in `sanitizeFilename`.
    uniqueIndex("attachments_issue_filename_idx").on(
      t.issueId,
      sql`lower(${t.filename})`,
    ),
    check(
      "attachments_card_or_draft",
      sql`${t.issueId} IS NOT NULL OR ${t.draft}`,
    ),
    check(
      "attachments_dimensions_paired",
      sql`(${t.width} IS NULL) = (${t.height} IS NULL)`,
    ),
  ],
);

// Direct-upload bookkeeping (T-3): a row is written when a presigned PUT is
// issued and marked completed when the attachment row lands. Rows are the
// ONLY inventory of maybe-orphaned objects — gc walks this table instead of
// listing the bucket, which is what keeps gc O(pending), not O(bucket).
export const pendingUploads = pgTable(
  "pending_uploads",
  {
    id: id(),
    projectId: projectId(),
    // Null under the same rule as `attachments.issue_id`.
    issueId: bigint("issue_id", { mode: "number" }).references(
      () => issues.id,
      { onDelete: "cascade" },
    ),
    uploaderId: bigint("uploader_id", { mode: "number" }).notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
    sha256: text("sha256"),
    /** Where the presigned PUT writes; never an attachment's key (T-653). */
    storageKey: text("storage_key").notNull(),
    /**
     * The attachment's own key, a copy `complete` made of `storageKey`. The
     * ticket stays valid long after complete, so the attachment must not live
     * where it writes. Null on rows completed before T-653, whose attachment
     * took `storageKey` itself.
     */
    attachmentKey: text("attachment_key"),
    /** Carried onto the attachment `complete` creates. */
    draft: boolean("draft").notNull().default(false),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("pending_uploads_storage_key_idx").on(t.storageKey),
    index("pending_uploads_expires_idx").on(t.expiresAt),
    check(
      "pending_uploads_card_or_draft",
      sql`${t.issueId} IS NOT NULL OR ${t.draft}`,
    ),
  ],
);

// Per-user read positions (T-46). Unread is computed at read time from these
// plus the activity tables — deliberately NOT denormalized onto issues: the
// flag is per-viewer and comments are deletable, so live computation stays
// correct with no counter discipline (contrast open_questions above).
// `previous_seen_at` is the position the latest Mark all read pushed away,
// kept only for that sweep's undo (T-814).
export const issueReads = pgTable(
  "issue_reads",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    previousSeenAt: timestamp("previous_seen_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("issue_reads_issue_user_idx").on(t.issueId, t.userId)],
);

// A user's unread epoch in a project, created lazily on their first unread
// computation: anything older is treated as read, so enabling the feature
// (or joining a project) never lights up history — same bootstrap semantics
// as the CLI's local state (T-35). `previous_frontier_at` is the frontier the
// latest Mark all read pushed away, kept only for that sweep's undo (T-814).
export const readFrontiers = pgTable(
  "read_frontiers",
  {
    id: id(),
    projectId: projectId(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    frontierAt: timestamp("frontier_at", { withTimezone: true }).notNull(),
    previousFrontierAt: timestamp("previous_frontier_at", {
      withTimezone: true,
    }),
  },
  (t) => [
    uniqueIndex("read_frontiers_project_user_idx").on(t.projectId, t.userId),
  ],
);

// Per-user mutes (T-372): the read-side gate's stored setting. A mute is the
// reader's own relation to this card in this project — never denormalized,
// never announced on the timeline, and not carried across a move (see
// ISSUE_CHILD_TABLES). `muted_at` is the boundary `until_activity` compares
// against; re-muting pushes it forward.
export const issueMutes = pgTable(
  "issue_mutes",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    mode: text("mode", { enum: ["forever", "until_activity"] }).notNull(),
    mutedAt: timestamp("muted_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("issue_mutes_issue_user_idx").on(t.issueId, t.userId)],
);

// Who was @-mentioned where, and by whom (T-373). The link in the text is
// for rendering; this row is the answer to "who was mentioned, when" — the
// question unread and the inbox ask in SQL, over a threshold, without
// rescanning every body. Append-only by design: editing a mention away does
// not un-notify, exactly like `referenced` events, which is what keeps a
// re-save from notifying twice. Not carried across a move (see
// ISSUE_CHILD_TABLES).
export const issueMentions = pgTable(
  "issue_mentions",
  {
    id: id(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    // Null = the mention sits in the card's body rather than a comment. One
    // made by an answer sits at the question comment it answers (T-1281).
    commentId: bigint("comment_id", { mode: "number" }).references(
      () => comments.id,
      { onDelete: "cascade" },
    ),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    actorId: bigint("actor_id", { mode: "number" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // The unread scan's shape: one reader's mentions, newest first.
    index("issue_mentions_user_created_idx").on(t.userId, t.createdAt),
    index("issue_mentions_issue_idx").on(t.issueId),
  ],
);

// Everything the activity calendar counts, a row each, written in the same
// transaction as the event, comment or revision it stands for (T-1226). Only
// `services/insights-store/` writes here, by a rule that is kept in JS.
//
// What is kept is the instant and not the day: which day it falls on is the
// reader's time zone's business. Rows of a card in the trash stay, and are left
// out when reading.
export const activityEvidence = pgTable(
  "activity_evidence",
  {
    source: text("source", {
      enum: ["event", "comment", "revision"],
    }).notNull(),
    /** The id of that row, in the table `source` names. */
    sourceId: bigint("source_id", { mode: "number" }).notNull(),
    projectId: projectId(),
    issueId: bigint("issue_id", { mode: "number" })
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    // The comment, or the one a revision is of. No key: a comment is deleted
    // along with its rows here, by `forgetComment`.
    commentId: bigint("comment_id", { mode: "number" }),
    actorId: bigint("actor_id", { mode: "number" }).notNull(),
    // Set where only those who can read that project are told who did it: an
    // edge dropped from the card at its other end (T-1055).
    otherProjectId: bigint("other_project_id", { mode: "number" }),
    // The source row's `created_at`, copied inside the database: a Date would
    // cut it to milliseconds.
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.sourceId] }),
    index("activity_evidence_issue_idx").on(t.issueId),
    index("activity_evidence_project_at_idx").on(t.projectId, t.at),
  ],
);

/** One `ReplayPoint`, as `insights-store/points.ts` writes and reads it. */
export type StoredPoint = [
  /** Milliseconds since the epoch. */
  at: number,
  /** The event's id; 0 for the creation of the card, which has none. */
  id: number,
  /** Where the kind stands in `POINT_KINDS`. */
  kind: number,
  beforeStatusId: number | null,
  afterStatusId: number | null,
  known: 0 | 1,
  reason?: string,
];

// What the charts need to know of a card: its replayed history, a row a card
// (T-1226).
export const issueHistories = pgTable(
  "issue_histories",
  {
    issueId: bigint("issue_id", { mode: "number" })
      .primaryKey()
      .references(() => issues.id, { onDelete: "cascade" }),
    projectId: projectId(),
    points: jsonb("points").$type<StoredPoint[]>().notNull(),
  },
  (t) => [index("issue_histories_project_idx").on(t.projectId)],
);
