import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Cursor, Timestamp } from "./common.ts";
import {
  ISSUE_LIST_MAX_LIMIT,
  ISSUE_LIST_PAGE_SIZE,
  IssueListItem,
} from "./issue.ts";
import { InternalRefPrefix, MemberRole, ProjectBrief } from "./project.ts";

/**
 * What the user page shows about somebody other than the reader (T-374):
 * the cards they are involved in and the projects they hold a seat in.
 *
 * Both lists are cut to what the **reader** may see, never to what the
 * subject may — otherwise the page would report which projects the subject
 * works in that the reader has no access to.
 */

/** A row of `GET /users/{ref}/issues`; the project names where it lives. */
export const UserIssueItem = lazySchema(() =>
  IssueListItem.extend({
    /**
     * `viewer_role` and `ref_prefix` as the inbox's rows carry them (T-1088,
     * T-1091): what the caller, not the subject, is in the row's project.
     */
    project: ProjectBrief.extend({
      viewer_role: MemberRole.optional(),
      ref_prefix: InternalRefPrefix.optional(),
    }),
  }),
);
export type UserIssueItem = z.infer<typeof UserIssueItem>;

/** How the subject is involved with the card. */
export const UserIssueRole = lazySchema(() =>
  z.enum(["any", "author", "assignee"]),
);
export type UserIssueRole = z.infer<typeof UserIssueRole>;

export const UserIssueState = lazySchema(() =>
  z.enum(["open", "closed", "all"]),
);
export type UserIssueState = z.infer<typeof UserIssueState>;

export const UserIssuesQuery = lazySchema(() =>
  z.object({
    role: UserIssueRole.default("any"),
    state: UserIssueState.default("open"),
    /** The envelope this endpoint minted; absent starts at the newest card. */
    after: Cursor.optional(),
    /** Delivered rows, across every project — not per project as on the inbox. */
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ISSUE_LIST_MAX_LIMIT)
      .default(ISSUE_LIST_PAGE_SIZE),
  }),
);
export type UserIssuesQuery = z.infer<typeof UserIssuesQuery>;

export const UserIssuesPage = lazySchema(() =>
  z.object({
    items: z.array(UserIssueItem),
    next_cursor: z.string().nullable(),
    /**
     * Whether this page was cut. Separate from `next_cursor` for the reason
     * `/activity` keeps them apart: the cursor says where to resume, and only
     * this says whether resuming would deliver anything.
     */
    has_more: z.boolean(),
  }),
);
export type UserIssuesPage = z.infer<typeof UserIssuesPage>;

export const UserMembership = lazySchema(() =>
  z.object({
    project: ProjectBrief,
    role: MemberRole,
    /** When the subject joined the project. */
    created_at: Timestamp,
  }),
);
export type UserMembership = z.infer<typeof UserMembership>;

export const UserProjects = lazySchema(() =>
  z.object({
    items: z.array(UserMembership),
  }),
);
export type UserProjects = z.infer<typeof UserProjects>;
