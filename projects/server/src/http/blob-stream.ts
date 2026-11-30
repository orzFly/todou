import { Readable } from "node:stream";
import type { Context } from "hono";
import type { AppEnv } from "../auth/middleware.ts";
import { byteRangeOf } from "./byte-range.ts";

/**
 * Streams a stored file from this server, honouring a single `Range` (T-806).
 * What the response says about the file — its type, disposition and policy
 * headers — is the caller's: `/download`, `/view` and the user content site
 * each answer for the same bytes differently.
 */
export async function streamBlob(
  c: Context<AppEnv>,
  row: { size: number; storageKey: string },
  headers: Record<string, string>,
) {
  const ctx = c.get("appCtx");
  // Ranges are defined for GET alone (RFC 9110 §14.2). An If-Range counts
  // only when its validator matches, and these responses send none, so the
  // request can never qualify and gets the whole file.
  const range =
    c.req.method === "GET" && c.req.header("if-range") === undefined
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

  for (const [name, value] of Object.entries(headers)) c.header(name, value);
  c.header("content-length", String(size));
  c.header("accept-ranges", "bytes");
  const body = Readable.toWeb(stream) as ReadableStream;
  if (range.kind === "part") {
    c.header("content-range", `bytes ${range.start}-${range.end}/${row.size}`);
    return c.body(body, 206);
  }
  return c.body(body);
}
