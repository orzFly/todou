import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id } from "./common.ts";
import { ISSUE_BULK_MAX_NUMBERS, Issue, IssueListItem } from "./issue.ts";
import {
  COMMENT_HIDE_MAX_IDS,
  CommentKind,
  refineAction,
  SettledByHide,
  TimelineComment,
} from "./timeline.ts";

// Slash commands (T-161): the web composer compiles `/close`-style draft lines
// into these payloads and submits them together with the comment body. The
// semantics are INCREMENTAL — add one label, drop one assignee — which is why
// this is not `PATCH issue`, whose `label_ids` / `assignee_ids` replace the
// whole set and would silently drop concurrent edits by someone else.

const fieldCommands = () =>
  [
    z.strictObject({ type: z.literal("status"), status_id: Id }),
    z.strictObject({ type: z.literal("label_add"), label_id: Id }),
    z.strictObject({ type: z.literal("label_remove"), label_id: Id }),
    z.strictObject({ type: z.literal("assign"), user_id: Id }),
    z.strictObject({ type: z.literal("unassign"), user_id: Id }),
  ] as const;

export const CommandInput = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...fieldCommands(),
    // `/hide-all` (T-307). Not a field change, and here for the reason the
    // rest are: the comment and the hide have to land together, all the more
    // so now that hiding may also decline somebody's question. The ids are
    // resolved by the composer at submit time, from a drain of the timeline
    // — the rendered page is folded and would miss the middle.
    z.strictObject({
      type: z.literal("comments_hide"),
      hidden: z.boolean(),
      comment_ids: z.array(Id).min(1).max(COMMENT_HIDE_MAX_IDS),
    }),
    // `/approve` and `/request-changes` (T-1002): a verdict on the card's
    // current spec version, here so that the comment, the other commands and
    // the review land together or not at all.
    z.strictObject({
      type: z.literal("spec_review"),
      verdict: z.enum(["approve", "request_changes"]),
      /** The version the client holds as current; any other is a 409. */
      version: z.number().int().positive(),
      /** The review's summary, a comment of its own; absent means none. */
      body: z.string().trim().min(1).max(65536).optional(),
    }),
  ]),
);
export type CommandInput = z.infer<typeof CommandInput>;

export const COMMAND_SUBMIT_MAX_COMMANDS = 20;

export const CommandSubmitInput = lazySchema(() =>
  z
    .strictObject({
      /** Body with the command lines already stripped; empty = no comment. */
      body: z.string().max(65536).default(""),
      commands: z.array(CommandInput).max(COMMAND_SUBMIT_MAX_COMMANDS),
      /** What the comment is, when the body makes one (T-575). */
      kind: CommentKind.optional(),
    })
    .refine((v) => v.body.trim() !== "" || v.commands.length > 0, {
      error: "body and commands cannot both be empty",
    })
    .refine(
      (v) =>
        v.commands.filter((command) => command.type === "spec_review").length <=
        1,
      { error: "one spec review per submission", path: ["commands"] },
    )
    .superRefine((v, ctx) => refineAction(v, ctx)),
);
export type CommandSubmitInput = z.infer<typeof CommandSubmitInput>;

export const CommandSubmitResult = lazySchema(() =>
  z.object({
    /** Null when the submission carried commands only. */
    comment: TimelineComment.nullable(),
    /** The issue after every command was applied. */
    issue: Issue,
    /**
     * Absent unless the submission carried a `comments_hide`. Read it the way
     * `CommentHideResult.settled` is read — `(result.hide ?? null) !== null` —
     * because responses are cast and a server predating T-307 sends no key.
     */
    hide: z
      .object({
        hidden: z.array(Id),
        unchanged: z.array(Id),
        settled: SettledByHide.optional(),
      })
      .optional(),
  }),
);
export type CommandSubmitResult = z.infer<typeof CommandSubmitResult>;

/**
 * What `POST …/issues/bulk` may apply (T-775): the field commands, without
 * `comments_hide`, whose comment ids belong to one card.
 */
export const IssueBulkCommand = lazySchema(() =>
  z.discriminatedUnion("type", [...fieldCommands()]),
);
export type IssueBulkCommand = z.infer<typeof IssueBulkCommand>;

export const IssueBulkInput = lazySchema(() =>
  z.strictObject({
    numbers: z.array(Id).min(1).max(ISSUE_BULK_MAX_NUMBERS),
    commands: z.array(IssueBulkCommand).min(1).max(COMMAND_SUBMIT_MAX_COMMANDS),
  }),
);
export type IssueBulkInput = z.infer<typeof IssueBulkInput>;

export const IssueBulkResult = lazySchema(() =>
  z.object({
    /** In the order of `numbers` with duplicates dropped, after the commands. */
    issues: z.array(IssueListItem),
  }),
);
export type IssueBulkResult = z.infer<typeof IssueBulkResult>;
