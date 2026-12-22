import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, INT4_MAX, Timestamp } from "./common.ts";

/**
 * Addresses on the deployment's image proxy for the outside images one text
 * holds (T-1021), signed as the text was read. Absent with the proxy off, and
 * where the text holds none that a scan of it recognises.
 */
export const ExternalImages = lazySchema(() =>
  z.object({
    expires_at: Timestamp,
    /** Keyed by the image's own address as `new URL(…).href` spells it. */
    urls: z.record(z.string(), z.string()),
  }),
);
export type ExternalImages = z.infer<typeof ExternalImages>;

/** A text an image's address is written in. */
export const ExternalImageSource = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("issue"), issue: Id }),
    /** The body, and the questions and answers it carries. */
    z.strictObject({ kind: z.literal("comment"), issue: Id, comment: Id }),
    z.strictObject({
      kind: z.literal("spec"),
      issue: Id,
      version: z.number().int().positive().max(INT4_MAX),
      path: z.string().min(1).max(1000),
    }),
    /** Markdown and mermaid files only. */
    z.strictObject({ kind: z.literal("attachment"), attachment: Id }),
  ]),
);
export type ExternalImageSource = z.infer<typeof ExternalImageSource>;

/** What one request may ask for; a client with more sends more requests. */
export const EXTERNAL_IMAGE_URLS_MAX = 100;
/** Longest address the proxy takes: it travels inside another address. */
export const EXTERNAL_IMAGE_URL_MAX_LENGTH = 2048;

/**
 * For the addresses `ExternalImages` did not bring: those in an embedded
 * file, those written in a way the scan does not know, and all of them once
 * the signatures a page holds have expired.
 */
export const ExternalImageUrlsInput = lazySchema(() =>
  z.strictObject({
    /** Two at most: a compared spec takes its old image from its old version. */
    in: z.array(ExternalImageSource).min(1).max(2),
    urls: z
      .array(
        z
          .url({ protocol: /^https?$/ })
          .max(EXTERNAL_IMAGE_URL_MAX_LENGTH, "the address is too long"),
      )
      .min(1)
      .max(EXTERNAL_IMAGE_URLS_MAX),
  }),
);
export type ExternalImageUrlsInput = z.infer<typeof ExternalImageUrlsInput>;

export const ExternalImageUrls = lazySchema(() =>
  z.object({
    expires_at: Timestamp,
    /** Keyed as asked; null for an address none of the texts holds. */
    urls: z.record(z.string(), z.string().nullable()),
  }),
);
export type ExternalImageUrls = z.infer<typeof ExternalImageUrls>;
