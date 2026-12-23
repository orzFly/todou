import type { Readable } from "node:stream";

/**
 * Attachment blob backend. `fs` streams through the server; a future `s3`
 * implementation returns presigned URLs from urlFor() and the download
 * route 302s to them instead of streaming.
 */
export type StorageBackend = {
  put(key: string, data: Uint8Array): Promise<void>;
  /**
   * The bytes as they are stored, `size` of them; an object that cannot be
   * read back that way is refused. With `range`, the stream carries bytes
   * `start` through `end` inclusive and `size` counts those bytes, not the
   * object's. The caller has already resolved the range against the object's
   * size; nothing here re-checks it.
   */
  getStream(
    key: string,
    range?: ByteSpan,
  ): Promise<{ stream: Readable; size: number }>;
  delete(key: string): Promise<void>;
  /** Size probe; null when the blob does not exist. */
  head(key: string): Promise<{ size: number } | null>;
  /**
   * Direct-access URL if the backend supports it (s3 presign); else null.
   * `disposition` (default `attachment`) applies with a `filename` only:
   * without one the URL names no disposition at all.
   */
  urlFor(
    key: string,
    opts?: {
      filename?: string;
      contentType?: string;
      disposition?: "attachment" | "inline";
    },
  ): Promise<DirectUrl | null>;
  /**
   * Where browsers reach the store itself, as a CSP source: null when every
   * file comes through this server. On a store that puts the bucket in the
   * path it names the bucket too, so the page's policy does not open every
   * other bucket the same host serves (T-1021).
   */
  browserSource(): string | null;
  /**
   * Every stored object, a page at a time; keys as the database stores them,
   * without the deployment's prefix. Costs one request per page, so only
   * the operator's `storage orphans` calls it — never a periodic pass.
   */
  list(opts?: { pageSize?: number }): AsyncIterable<StoredObject>;
};

export type DirectUrl = {
  url: string;
  /**
   * Until this moment the same request gets this same URL, and the URL is
   * still valid — so a redirect to it may be cached until then. Null when
   * every request gets a fresh URL.
   */
  cacheableUntil: Date | null;
};

export type StoredObject = { key: string; size: number; modifiedAt: Date };

export type ByteSpan = { start: number; end: number };
