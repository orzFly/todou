import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { Context } from "hono";
import type { AppEnv } from "../auth/middleware.ts";
import { byteRangeOf } from "./byte-range.ts";

/**
 * A strong validator for one stored file as one route answers for it
 * (T-933). The object behind a storage key never changes — every upload and
 * copy writes a new key — so the key stands for the bytes. The headers are in
 * it because a 304 also tells the browser to keep the headers it stored: a
 * renamed file, or a release that serves a type differently, has to come back
 * as a whole new response instead of being revalidated into the old one.
 */
export function entityTagOf(
  storageKey: string,
  headers: Record<string, string>,
): string {
  const lines = Object.entries(headers)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}: ${value}`);
  const digest = createHash("sha256")
    .update([storageKey, ...lines].join("\n"))
    .digest("base64url");
  return `"${digest}"`;
}

/**
 * `If-None-Match` by the weak comparison RFC 9110 §13.1.2 prescribes: the
 * compression middleware turns this validator into `W/"…"`, and a browser
 * asks back with whichever one it was given.
 */
function noneMatch(field: string | undefined, etag: string): boolean {
  if (field === undefined) return false;
  if (field.trim() === "*") return true;
  const opaque = etag.replace(/^W\//, "");
  return (field.match(/(?:W\/)?"[^"]*"/g) ?? []).some(
    (tag) => tag.replace(/^W\//, "") === opaque,
  );
}

/**
 * Streams a stored file from this server, honouring a single `Range` (T-806).
 * What the response says about the file — its type, disposition and policy
 * headers — is the caller's: `/download`, `/view` and the user content site
 * each answer for the same bytes differently.
 *
 * With `cache`, the browser may keep the file for `maxAge` seconds (0: keep
 * it, but ask first) under an `ETag`, and a request naming that ETag gets a
 * 304 without the file being read (T-933). The caller has already checked
 * access, so a 304 is only ever an answer to someone who may read the file.
 */
export async function streamBlob(
  c: Context<AppEnv>,
  row: { size: number; storageKey: string },
  headers: Record<string, string>,
  cache?: { maxAge: number },
) {
  const ctx = c.get("appCtx");
  const validation =
    cache === undefined
      ? null
      : {
          etag: entityTagOf(row.storageKey, headers),
          cacheControl:
            cache.maxAge > 0
              ? `private, max-age=${cache.maxAge}`
              : "private, no-cache",
        };
  const stampHeaders = () => {
    for (const [name, value] of Object.entries(headers)) c.header(name, value);
    if (validation === null) return;
    c.header("cache-control", validation.cacheControl);
    c.header("etag", validation.etag);
  };
  // RFC 9110 §13.2.2: If-None-Match is evaluated before Range.
  if (
    validation !== null &&
    noneMatch(c.req.header("if-none-match"), validation.etag)
  ) {
    // A browser replaces the headers it kept with the ones a 304 carries
    // (T-948). Without the caller's, the security-headers middleware sees a
    // response with no policy of its own and stamps its default, which the
    // kept copy then runs under. They are the headers the ETag stands for,
    // so repeating them changes nothing the browser kept.
    stampHeaders();
    return c.body(null, 304);
  }
  // Ranges are defined for GET alone (RFC 9110 §14.2). An If-Range counts
  // only when it is this file's ETag, compared strongly; a date never does,
  // since these responses carry no Last-Modified to have one from.
  const ifRange = c.req.header("if-range");
  const range =
    c.req.method === "GET" &&
    (ifRange === undefined || ifRange === validation?.etag)
      ? byteRangeOf(c.req.header("range"), row.size)
      : ({ kind: "whole" } as const);
  if (range.kind === "unsatisfiable") {
    // Answered here rather than thrown: the error handler has no way to
    // attach the Content-Range this status is required to carry.
    c.header("content-range", `bytes */${row.size}`);
    return c.json(
      {
        error: {
          code: "range_not_satisfiable",
          message: `the range selects no byte of this ${row.size}-byte file`,
        },
      },
      416,
    );
  }
  const { stream, size } = await ctx.storage.getStream(
    row.storageKey,
    range.kind === "part" ? { start: range.start, end: range.end } : undefined,
  );

  stampHeaders();
  c.header("content-length", String(size));
  c.header("accept-ranges", "bytes");
  const body = Readable.toWeb(stream) as ReadableStream;
  if (range.kind === "part") {
    c.header("content-range", `bytes ${range.start}-${range.end}/${row.size}`);
    return c.body(body, 206);
  }
  return c.body(body);
}
