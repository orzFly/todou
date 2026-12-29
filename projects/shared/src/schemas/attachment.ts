import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";
import { ProjectSlug } from "./project.ts";
import { UserRef } from "./user.ts";

/**
 * How long the web keeps a text that was not sent, in hours from when it was
 * last opened or changed. The text can link files that went up for it, so the
 * server goes by this too.
 */
export const UNSENT_TEXT_HOURS = 30 * 24;

/** An address this file used to answer on, and still does. */
export const AttachmentAlias = lazySchema(() =>
  z.object({
    project: ProjectSlug,
    id: Id,
  }),
);
export type AttachmentAlias = z.infer<typeof AttachmentAlias>;

export const Attachment = lazySchema(() =>
  z.object({
    id: Id,
    filename: z.string(),
    content_type: z.string(),
    size: z.number().int().nonnegative(),
    url: z.string(),
    uploader: UserRef,
    created_at: Timestamp,
    /**
     * The addresses this file answers on besides `url`: a move swapped the id,
     * a rename swapped the slug, and what a body holds is whichever one was
     * current when it was written. Empty outside the list endpoint, and
     * defaulted rather than caught so `@hono/zod-openapi` can still convert
     * the response schema — a `ZodCatch` here 500s /api/openapi.json.
     */
    aliases: z.array(AttachmentAlias).default([]),
    /**
     * What the image is drawn at, in px, turned the way its EXIF says. Absent
     * when that is not known: not an image, an image whose size could not be
     * read, one not measured yet, or a server from before the field.
     */
    dimensions: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .optional(),
  }),
);
export type Attachment = z.infer<typeof Attachment>;

/** One attachment read on its own (T-652), with the card it hangs on. */
export const AttachmentDetail = lazySchema(() =>
  Attachment.extend({
    /** The card's number; null for a draft that has no card yet. */
    issue_number: z.number().int().positive().nullable(),
  }),
);
export type AttachmentDetail = z.infer<typeof AttachmentDetail>;

export const DirectUploadRequest = lazySchema(() =>
  z.object({
    /** Required unless `draft` is true; see the multipart upload's field. */
    issue_number: z.number().int().positive().optional(),
    filename: z.string().min(1),
    content_type: z.string(),
    size: z.number().int().positive(),
    /** base64 of the 32-byte SHA-256 digest; pinned into the presign if set. */
    sha256: z.string().length(44).optional(),
    /** Hold the file back until a text references it (T-568); see `draft`. */
    draft: z.boolean().optional(),
  }),
);
export type DirectUploadRequest = z.infer<typeof DirectUploadRequest>;

export const DirectUploadTicket = lazySchema(() =>
  z.object({
    upload_id: Id,
    /** Presigned PUT URL, signed for the store's public endpoint. */
    url: z.string(),
    /** Headers the client must send verbatim with the PUT. */
    headers: z.record(z.string(), z.string()),
    expires_at: Timestamp,
  }),
);
export type DirectUploadTicket = z.infer<typeof DirectUploadTicket>;

/**
 * A text that links an attachment (T-567): the body of card `issue_number`
 * when `comment_id` is null, otherwise that comment on it. What the delete
 * confirmation lists, so nobody learns from a broken image that the file
 * it showed was taken away.
 */
export const AttachmentReference = lazySchema(() =>
  z.object({
    issue_number: Id,
    issue_ref: z.string(),
    comment_id: Id.nullable(),
  }),
);
export type AttachmentReference = z.infer<typeof AttachmentReference>;

/**
 * A file deleted from a card, read back from its `attachment_deleted` event:
 * the row is gone, and this is how a reader tells a link to it apart from a
 * link that never pointed anywhere.
 */
export const DeletedAttachment = lazySchema(() =>
  z.object({
    id: Id,
    filename: z.string(),
    deleted_by: UserRef,
    deleted_at: Timestamp,
  }),
);
export type DeletedAttachment = z.infer<typeof DeletedAttachment>;
