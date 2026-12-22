import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Cursor, Id, INT4_MAX, Timestamp } from "./common.ts";
import { ExternalImages } from "./external-image.ts";
import { UserRef } from "./user.ts";

// Spec documents (T-23): a set of markdown files attached to an issue, where
// every `spec push` produces one whole-set version. Everything an agent can
// send is strictObject — same rationale as component.ts (T-19).

export const SPEC_MAX_FILES = 64;
export const SPEC_MAX_FILE_CHARS = 1_048_576;

/**
 * Relative markdown path, forward slashes only. Each segment must be a
 * plain name: no "", ".", "..", no leading dot (hidden files), no
 * backslashes or control characters — a Windows path or a traversal
 * attempt must fail loudly, not resolve somewhere surprising.
 */
export const SpecFilePath = lazySchema(() =>
  z
    .string()
    .min(4, "paths are relative markdown files, e.g. design.md")
    .max(300)
    .refine((p) => /\.md$/i.test(p), {
      error: "only .md files belong in a spec",
    })
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the range exists to reject control characters in paths
    .refine((p) => !/[\\\u0000-\u001f]/.test(p), {
      error: "path must use forward slashes and no control characters",
    })
    .refine(
      (p) =>
        p
          .split("/")
          .every((seg) => seg !== "" && seg !== "." && !seg.startsWith(".")),
      {
        error:
          "path must be relative with plain segments (no leading /, no . or .. segments, no dotfiles)",
      },
    ),
);
export type SpecFilePath = z.infer<typeof SpecFilePath>;

export const SpecFileInput = lazySchema(() =>
  z.strictObject({
    path: SpecFilePath,
    body: z.string().max(SPEC_MAX_FILE_CHARS, "spec files are capped at 1MB"),
  }),
);
export type SpecFileInput = z.infer<typeof SpecFileInput>;

export const SpecPushInput = lazySchema(() =>
  z
    .strictObject({
      files: z
        .array(SpecFileInput)
        .min(1, "a spec cannot be empty")
        .max(SPEC_MAX_FILES),
      message: z.string().min(1).max(2000).optional(),
      /** Optimistic lock: fail with 409 unless the current version matches. */
      if_version: z.number().int().positive().optional(),
    })
    .refine(
      (input) =>
        new Set(input.files.map((f) => f.path)).size === input.files.length,
      { error: "duplicate paths in push", path: ["files"] },
    ),
);
export type SpecPushInput = z.infer<typeof SpecPushInput>;

export const SpecPushResult = lazySchema(() =>
  z.object({
    /** True when matching content kept the current, non-withdrawn version. */
    unchanged: z.boolean(),
    /** The new version number, or the current one when unchanged. */
    version: z.number().int().positive(),
    added: z.array(z.string()),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
    /**
     * Where to start waiting for the verdict (T-182): every timeline entry
     * created after this push is strictly after this cursor, and the push's
     * own event is not. Taking a "now" cursor *after* the push instead is
     * the race this field removes — the review can land in between, and a
     * watch from the later cursor then waits for something already past.
     */
    cursor: Cursor,
  }),
);
export type SpecPushResult = z.infer<typeof SpecPushResult>;

export const SpecWithdrawInput = lazySchema(() =>
  z.strictObject({
    version: z.number().int().positive(),
    reason: z.string().trim().min(1).max(2000).optional(),
  }),
);
export type SpecWithdrawInput = z.infer<typeof SpecWithdrawInput>;

export const SpecWithdrawResult = lazySchema(() =>
  z.object({
    version: z.number().int().positive(),
    review_status: z.literal("withdrawn"),
    unchanged: z.boolean(),
    /** The first withdrawal event's cursor, including on an unchanged retry. */
    cursor: Cursor,
  }),
);
export type SpecWithdrawResult = z.infer<typeof SpecWithdrawResult>;

export const SpecReviewStatus = lazySchema(() =>
  z.enum(["unreviewed", "approved", "changes_requested", "withdrawn"]),
);
export type SpecReviewStatus = z.infer<typeof SpecReviewStatus>;

export const SpecVersionInfo = lazySchema(() =>
  z.object({
    number: z.number().int().positive(),
    author: UserRef,
    message: z.string().nullable(),
    created_at: Timestamp,
    /** Omitted for versions that have never been withdrawn and by older servers. */
    withdrawal: z
      .object({
        actor: UserRef,
        created_at: Timestamp,
        reason: z.string().nullable(),
      })
      .optional(),
  }),
);
export type SpecVersionInfo = z.infer<typeof SpecVersionInfo>;

export const SpecFileEntry = lazySchema(() =>
  z.object({
    path: z.string(),
    size: z.number().int().nonnegative(),
  }),
);
export type SpecFileEntry = z.infer<typeof SpecFileEntry>;

/** GET …/spec — 404 when the issue has no spec. */
export const SpecInfo = lazySchema(() =>
  z.object({
    current_version: z.number().int().positive(),
    /**
     * Where the current version was pushed. A wait re-entered from here reads
     * everything said since that push; one starting at a "now" cursor taken
     * at re-entry drops it — a verdict survives in `review_status`, a plain
     * comment asking a question does not (T-208).
     */
    current_version_cursor: Cursor,
    review_status: SpecReviewStatus,
    /**
     * The requesting account's approval on current_version since that
     * version's latest request_changes (by any account, ordered by event id).
     * Optional for older servers; absence does not imply either review state.
     */
    viewer_review: z
      .object({
        user_id: Id,
        approved_in_current_round: z.boolean(),
      })
      .optional(),
    unresolved_comments: z.number().int().nonnegative(),
    /**
     * Of those, the ones anchored to an *older* version. The review gate uses
     * it to tell "a revision was pushed without resolving last round's
     * annotations" from "somebody annotated the current version without
     * judging it" (T-277) — the latter can only come from a `comment` review,
     * because any verdict moves `review_status` off `unreviewed` and the
     * gate never reaches this count.
     */
    unresolved_carried_comments: z.number().int().nonnegative(),
    /** Files of the current version. */
    files: z.array(SpecFileEntry),
    /** All versions, oldest first. */
    versions: z.array(SpecVersionInfo),
  }),
);
export type SpecInfo = z.infer<typeof SpecInfo>;

export const SpecFile = lazySchema(() =>
  z.object({
    path: z.string(),
    body: z.string(),
    external_images: ExternalImages.optional(),
    size: z.number().int().nonnegative(),
  }),
);
export type SpecFile = z.infer<typeof SpecFile>;

export const SpecFiles = lazySchema(() =>
  z.object({
    version: z.number().int().positive(),
    files: z.array(SpecFile),
  }),
);
export type SpecFiles = z.infer<typeof SpecFiles>;

export const SpecFilesQuery = lazySchema(() =>
  z.object({
    version: z.coerce.number().int().positive().max(INT4_MAX).optional(),
  }),
);
export type SpecFilesQuery = z.infer<typeof SpecFilesQuery>;

/** Payload of the `spec_pushed` timeline event. */
export const SpecPushedPayload = lazySchema(() =>
  z.strictObject({
    version: z.number().int().positive(),
    message: z.string().nullable(),
    added: z.array(z.string()),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
  }),
);
export type SpecPushedPayload = z.infer<typeof SpecPushedPayload>;

/** Payload of the `spec_withdrawn` timeline event. */
export const SpecWithdrawnPayload = lazySchema(() =>
  z.strictObject({
    version: z.number().int().positive(),
    reason: z.string().nullable(),
  }),
);
export type SpecWithdrawnPayload = z.infer<typeof SpecWithdrawnPayload>;

/**
 * What one review round did. `comment` (T-277) is a round that says its
 * piece — a summary, annotations, or both — without judging: it leaves
 * `SpecReviewStatus` unchanged, including approved or withdrawn. The pusher
 * of the version may submit a comment round without casting a verdict.
 */
export const SpecReviewVerdict = lazySchema(() =>
  z.enum(["approve", "request_changes", "comment"]),
);
export type SpecReviewVerdict = z.infer<typeof SpecReviewVerdict>;

export const SpecReviewPayload = lazySchema(() =>
  z.strictObject({
    version: z.number().int().positive(),
    verdict: SpecReviewVerdict,
    /** The summary comment created alongside, when the reviewer wrote one. */
    comment_id: Id.nullable(),
    annotation_count: z.number().int().nonnegative(),
  }),
);
export type SpecReviewPayload = z.infer<typeof SpecReviewPayload>;

// — inline comments (annotations) —

/**
 * What a reviewer submits: where the comment hangs. Line numbers are
 * 1-based inclusive source lines; omitting BOTH makes it a file-level
 * comment (T-61) — one line without the other is rejected.
 *
 * Columns (T-142) narrow the anchor inside those lines: 1-based inclusive
 * UTF-16 code-unit offsets, `col_start` into `line_start` and `col_end`
 * into `line_end`. They are optional everywhere — an anchor without them
 * still means "these whole lines", which is what every anchor taken before
 * T-142 means and what the diff view keeps producing.
 */
export const SpecCommentAnchorInput = lazySchema(() =>
  z
    .strictObject({
      path: SpecFilePath,
      /** The version the reviewer was looking at when anchoring. */
      version: z.number().int().positive().max(INT4_MAX),
      line_start: z.number().int().positive().optional(),
      line_end: z.number().int().positive().optional(),
      col_start: z.number().int().positive().optional(),
      col_end: z.number().int().positive().optional(),
    })
    .refine(
      (a) => (a.line_start === undefined) === (a.line_end === undefined),
      {
        error:
          "line_start and line_end come together (omit both for file-level)",
        path: ["line_end"],
      },
    )
    .refine(
      (a) =>
        a.line_start === undefined ||
        a.line_end === undefined ||
        a.line_end >= a.line_start,
      { error: "line_end must be >= line_start", path: ["line_end"] },
    )
    .refine((a) => (a.col_start === undefined) === (a.col_end === undefined), {
      error: "col_start and col_end come together (omit both for whole lines)",
      path: ["col_end"],
    })
    .refine((a) => a.col_start === undefined || a.line_start !== undefined, {
      error: "columns need lines (a file-level anchor cannot carry columns)",
      path: ["col_start"],
    })
    .refine(
      (a) =>
        a.col_start === undefined ||
        a.col_end === undefined ||
        a.line_start !== a.line_end ||
        a.col_end >= a.col_start,
      {
        error: "col_end must be >= col_start within one line",
        path: ["col_end"],
      },
    ),
);
export type SpecCommentAnchorInput = z.infer<typeof SpecCommentAnchorInput>;

/**
 * Stored form: the server stamps `quote` (verbatim snapshot of the anchored
 * source — the whole lines, or just the columns when the anchor carries
 * them) so timeline cards render without fetching the file, and so a client
 * cannot forge what the lines said. Null lines = file-level.
 *
 * Columns are `nullish` on the way in, not merely `nullable`: anchors stored
 * before T-142 are JSONB rows with no such key at all, and they must keep
 * parsing. The default normalizes them to an explicit null so every
 * response shape is the same regardless of when the row was written.
 */
export const SpecCommentAnchor = lazySchema(() =>
  z.strictObject({
    path: z.string(),
    version: z.number().int().positive(),
    line_start: z.number().int().positive().nullable(),
    line_end: z.number().int().positive().nullable(),
    col_start: z.number().int().positive().nullish().default(null),
    col_end: z.number().int().positive().nullish().default(null),
    quote: z.string(),
  }),
);
export type SpecCommentAnchor = z.infer<typeof SpecCommentAnchor>;

/** The positional half of an anchor, however it reached the reader. */
export type AnchorRangeLike = {
  line_start?: number | null;
  line_end?: number | null;
  col_start?: number | null;
  col_end?: number | null;
};

/**
 * Human label for where an anchor points: `file`, `L5`, `L5–7`, `L5:12–34`,
 * `L5:12–L7:34`. Shared so the four web surfaces that show an anchor agree
 * on the spelling down to the dash.
 */
export function formatAnchorRange(anchor: AnchorRangeLike): string {
  const { line_start: lineStart, line_end: lineEnd } = anchor;
  if (lineStart === null || lineStart === undefined) return "file";
  const end = lineEnd ?? lineStart;
  const colStart = anchor.col_start ?? null;
  const colEnd = anchor.col_end ?? null;
  if (colStart === null || colEnd === null) {
    return end === lineStart ? `L${lineStart}` : `L${lineStart}–${end}`;
  }
  return end === lineStart
    ? `L${lineStart}:${colStart}–${colEnd}`
    : `L${lineStart}:${colStart}–L${end}:${colEnd}`;
}

/**
 * Comment-component member for spec annotations. Never client-creatable
 * (CommentComponentInput deliberately excludes it): rows are born only
 * inside a review submission, where the anchor is validated against the
 * stored version.
 */
export const SpecCommentComponent = lazySchema(() =>
  z.strictObject({
    type: z.literal("spec_comment"),
    anchor: SpecCommentAnchor,
  }),
);
export type SpecCommentComponent = z.infer<typeof SpecCommentComponent>;

// — review submission —

export const SpecReviewCommentInput = lazySchema(() =>
  z.strictObject({
    anchor: SpecCommentAnchorInput,
    /** Markdown. */
    body: z.string().min(1).max(65536),
  }),
);
export type SpecReviewCommentInput = z.infer<typeof SpecReviewCommentInput>;

/**
 * One atomic review: verdict + optional summary + every staged inline
 * comment. `version` must equal the current version — reviewing yesterday's
 * spec conflicts instead of silently signing off the wrong thing.
 */
export const SpecReviewSubmitInput = lazySchema(() =>
  z
    .strictObject({
      version: z.number().int().positive(),
      verdict: SpecReviewVerdict,
      /** Markdown; becomes a regular summary comment when non-empty. */
      body: z.string().min(1).max(65536).optional(),
      comments: z.array(SpecReviewCommentInput).max(100).default([]),
    })
    // A bare `approve` is a statement. A bare `comment` states nothing at all
    // and would only leave an empty event in the timeline.
    .refine(
      (input) =>
        input.verdict !== "comment" ||
        input.body !== undefined ||
        input.comments.length > 0,
      {
        error:
          "a comment-only review must carry a summary or at least one annotation",
        path: ["comments"],
      },
    ),
);
export type SpecReviewSubmitInput = z.infer<typeof SpecReviewSubmitInput>;

export const SpecReviewResult = lazySchema(() =>
  z.object({
    event_id: Id,
    version: z.number().int().positive(),
    verdict: SpecReviewVerdict,
    summary_comment_id: Id.nullable(),
    comment_ids: z.array(Id),
  }),
);
export type SpecReviewResult = z.infer<typeof SpecReviewResult>;

// — annotation input for `spec review --annotations` (T-277) —

/**
 * What a person hands the CLI, not what goes over HTTP: the CLI resolves
 * each entry into a `SpecReviewCommentInput` before sending. It lives here
 * beside the wire schema for the same reason `QuestionsInput` does — one
 * validation shared by the client and by whatever calls it next.
 *
 * Three ways to point, exactly one of them: `quote` (the CLI locates it in
 * the file and derives lines *and* columns), `line_start` + `line_end`
 * (optionally with columns), or neither, which anchors the whole file. There
 * is no `version` key: an annotation written from the command line always
 * anchors to the version being reviewed, because the command line has no
 * way to be looking at an older one.
 */
export const SpecAnnotationInput = lazySchema(() =>
  z
    .strictObject({
      path: SpecFilePath,
      /** Markdown. */
      body: z.string().min(1).max(65536),
      /** Verbatim source being annotated; must match the file exactly once. */
      quote: z.string().min(1).optional(),
      line_start: z.number().int().positive().optional(),
      line_end: z.number().int().positive().optional(),
      col_start: z.number().int().positive().optional(),
      col_end: z.number().int().positive().optional(),
    })
    .refine((a) => a.quote === undefined || a.line_start === undefined, {
      error: "pick one: quote, or line_start/line_end",
      path: ["quote"],
    })
    .refine(
      (a) => (a.line_start === undefined) === (a.line_end === undefined),
      {
        error:
          "line_start and line_end come together (omit both for a file-level annotation)",
        path: ["line_end"],
      },
    )
    .refine((a) => (a.col_start === undefined) === (a.col_end === undefined), {
      error: "col_start and col_end come together",
      path: ["col_end"],
    })
    .refine((a) => a.col_start === undefined || a.line_start !== undefined, {
      error: "columns need lines",
      path: ["col_start"],
    })
    .refine((a) => a.quote === undefined || a.col_start === undefined, {
      error: "a quote already picks the columns",
      path: ["col_start"],
    }),
);
export type SpecAnnotationInput = z.infer<typeof SpecAnnotationInput>;

export const SpecAnnotationsInput = lazySchema(() =>
  z.array(SpecAnnotationInput).min(1).max(100),
);
export type SpecAnnotationsInput = z.infer<typeof SpecAnnotationsInput>;

// — resolve —

export const SpecCommentsResolveInput = lazySchema(() =>
  z.strictObject({
    comment_ids: z.array(Id).min(1).max(100),
  }),
);
export type SpecCommentsResolveInput = z.infer<typeof SpecCommentsResolveInput>;

/**
 * Payload of the `spec_comments_resolved` timeline event.
 *
 * `via` is absent on a deliberate resolve and `"hide"` when hiding the
 * comment settled it (T-307). No reader discounts a hide-resolved
 * annotation — `spec_unresolved_comments` stays one integer, and the review
 * gate keeps reading it — so this field is the only way a later reader can
 * tell the two apart. Optional because every event written before T-307 has
 * no such key.
 *
 * The two arrays are positionally aligned — `paths[i]` anchors
 * `comment_ids[i]` — which readers rely on to name an annotation the listing
 * cannot supply, and which the shape above cannot state. `paths` is optional
 * because events written before it existed carry no such key; a reader with
 * neither it nor the listing falls back to the comment id.
 *
 * Not strict, though the header speaks for everything an agent sends: no
 * agent sends this one. Both emitters write the row as a literal, and the
 * only reader is a timeline row that draws nothing at all when the payload
 * is rejected — so an unknown key costs less ignored than fatal.
 */
export const SpecCommentsResolvedPayload = lazySchema(() =>
  z.object({
    comment_ids: z.array(Id),
    paths: z.array(z.string()).optional(),
    via: z.literal("hide").optional(),
  }),
);
export type SpecCommentsResolvedPayload = z.infer<
  typeof SpecCommentsResolvedPayload
>;

// — structured listing (GET …/spec/comments, `todou spec comments`) —

export const SpecCommentItem = lazySchema(() =>
  z.object({
    comment_id: Id,
    author: UserRef,
    created_at: Timestamp,
    /** Markdown body of the comment. */
    body: z.string(),
    external_images: ExternalImages.optional(),
    /**
     * Ask `isHidden`, never `!== null`: a server predating this key sends none,
     * and every annotation of its would then read as hidden.
     */
    hidden_at: Timestamp.nullable().optional(),
    anchor: SpecCommentAnchor,
    resolved: z.object({ by: UserRef, at: Timestamp }).nullable(),
    /**
     * True when the anchored lines were touched (or the file removed) between
     * the anchored version and the current one — the comment refers to text
     * that no longer reads the same.
     */
    outdated: z.boolean(),
    /** Anchor remapped onto the current version; null when outdated. */
    current_line_start: z.number().int().positive().nullable(),
    current_line_end: z.number().int().positive().nullable(),
  }),
);
export type SpecCommentItem = z.infer<typeof SpecCommentItem>;

export const SpecComments = lazySchema(() =>
  z.object({
    current_version: z.number().int().positive(),
    items: z.array(SpecCommentItem),
  }),
);
export type SpecComments = z.infer<typeof SpecComments>;
