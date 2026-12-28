import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";
import { ISSUE_BULK_MAX_NUMBERS, IssueListItem } from "./issue.ts";
import {
  InternalRefPrefix,
  MemberRole,
  ProjectBrief,
  ProjectSlug,
} from "./project.ts";

const csvSlugs = lazySchema(() =>
  z
    .string()
    .transform((s) => [...new Set(s.split(","))])
    .pipe(z.array(ProjectSlug)),
);

/**
 * What a row of the inbox can be there for, as its tabs have it (T-1177).
 * `isInboxFor` says which of them a row is.
 */
export const INBOX_REASONS = [
  "mentions",
  "comments",
  "specs",
  "questions",
] as const;
export type InboxReason = (typeof INBOX_REASONS)[number];

/**
 * Query of GET /me/inbox. `limit` is per project, not global. What waits on
 * the caller (`waitsOnReader`) is sent whatever the limit, and takes of its
 * room (T-1193).
 */
export const InboxQuery = lazySchema(() =>
  z.object({
    /** Comma-separated slugs; omitted = every project the caller can read. */
    projects: csvSlugs.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
);
export type InboxQuery = z.infer<typeof InboxQuery>;

/**
 * One inbox row (T-97): an issue that currently needs the caller's
 * attention — unread foreign activity, a spec version awaiting their
 * review, or open questions. Reuses the issue-list fields and ProjectBrief so
 * row rendering and the mark-read flow work unchanged across projects.
 */
export const InboxItem = lazySchema(() =>
  IssueListItem.extend({
    project: ProjectBrief.extend({
      /**
       * The caller's role in the row's project, so that a client knows what
       * the row lets them do as it draws it (T-1088). Optional so an older
       * server's response still parses.
       */
      viewer_role: MemberRole.optional(),
      /**
       * The prefix the row's number is written with now, null for plain `#5`,
       * so that a client writes it once (T-1091). Optional for the same
       * reason.
       */
      ref_prefix: InternalRefPrefix.optional(),
    }),
    /**
     * Newest activity among the row's qualifying reasons; the response is
     * sorted by this, descending. Grouping is the client's business.
     */
    last_activity_at: Timestamp,
    /**
     * A spec version is waiting for THIS caller: current version is
     * unreviewed, was pushed by someone else, and the caller's role may
     * review it (T-1094). Not derivable client-side from spec_review_status —
     * the pusher exclusion needs the server.
     */
    pending_spec_review: z.boolean(),
    /**
     * Someone @-mentioned the caller on this row and they have not read
     * past it. Not a comment count: an edit that adds a mention lights this
     * without touching `unread_comments`. Defaulted so an older server's
     * response still parses.
     */
    mentions_you: z.boolean().default(false),
    /**
     * Every blocker of this row has cleared and at least one of those clears
     * is newer than the caller's last read (T-377; all-cleared since T-935,
     * the same rule as IssueListItem's `unblocked`). The one event-only reason
     * that survives `show_weak_unread` being off, so a client that hides
     * event-only markers under that preference needs it to know this row's
     * marker is not one of them (T-604). A row only partly unblocked keeps no
     * place in the inbox on that account. Defaulted so an older server's
     * response still parses.
     */
    unblocked: z.boolean().default(false),
  }),
);
export type InboxItem = z.infer<typeof InboxItem>;

export const InboxPage = lazySchema(() =>
  z.object({
    items: z.array(InboxItem),
    /** True when `limit` left out rows of any project. */
    truncated: z.boolean(),
    /**
     * Number of inbox rows per project slug before `limit` trims `items`.
     * Projects with no rows are omitted.
     */
    unread_counts: z
      .record(z.string(), z.number().int().nonnegative())
      .default({}),
    /**
     * The `unread_comments` of those same rows together, per project (T-1140).
     * Projects whose rows have none are omitted. Absent from an older server.
     */
    unread_comment_counts: z
      .record(z.string(), z.number().int().nonnegative())
      .optional(),
    /**
     * The same by what the rows are there for (`InboxReason`), of each project
     * whose rows `limit` trimmed (T-1177): what is missing there only the
     * server can count, and reads by the reason. Every other project's rows
     * are all here and say it themselves. Absent from an older server, which
     * does not read by the reason either.
     */
    unread_comments_by_reason: z
      .record(z.string(), z.record(z.string(), z.number().int().nonnegative()))
      .optional(),
    /**
     * Each project database's clock before its rows were read, by project
     * (T-1158): the `up_to` that reads what is here and nothing said since.
     * Projects with no rows are omitted. Absent from an older server.
     */
    as_of: z.record(z.string(), Timestamp).optional(),
  }),
);
export type InboxPage = z.infer<typeof InboxPage>;

/**
 * Body of PUT /me/read (contract owned by T-97's design, implementation
 * by T-100): bulk-advance read positions. Per project, in that project's
 * database, both layers move — every issue_reads row AND the frontier;
 * advancing only the frontier is not enough because per-issue rows take
 * priority (coalesce semantics in reads.ts).
 */
export const BulkReadInput = lazySchema(() =>
  z
    .strictObject({
      /** Scope; omitted = every project the caller can read. */
      projects: z.array(ProjectSlug).optional(),
      /** Position to advance to; omitted = each project database's now(). */
      up_to: Timestamp.optional(),
      /**
       * Only the cards that match, of the one project named: a list's group
       * or a board's column (T-1140). Their own positions move, and the
       * frontier stays, since the rest of the project is as unread as it was.
       * The filters are the list's; `numbers` names cards outright; `inbox`
       * is those in the caller's inbox for this reason (T-1177).
       */
      matching: z
        .strictObject({
          status: z.array(Id).min(1).optional(),
          label: z.array(Id).min(1).optional(),
          assignee: Id.optional(),
          q: z.string().max(200).optional(),
          numbers: z.array(Id).min(1).max(ISSUE_BULK_MAX_NUMBERS).optional(),
          inbox: z.enum(INBOX_REASONS).optional(),
        })
        .optional(),
    })
    .refine(
      (input) => input.matching === undefined || input.projects?.length === 1,
      { error: "matching goes with exactly one project" },
    ),
);
export type BulkReadInput = z.infer<typeof BulkReadInput>;

/** Response of PUT /me/read (T-814): the sweep's undo token. */
export const BulkReadResult = lazySchema(() =>
  z.object({
    /** Opaque; hand it to POST /me/read/undo unchanged. */
    undo: z.string(),
  }),
);
export type BulkReadResult = z.infer<typeof BulkReadResult>;

/** Body of POST /me/read/undo (T-814). */
export const BulkReadUndoInput = lazySchema(() =>
  z.strictObject({
    undo: z.string().min(1),
  }),
);
export type BulkReadUndoInput = z.infer<typeof BulkReadUndoInput>;
