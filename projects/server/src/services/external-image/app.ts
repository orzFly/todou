import { Readable } from "node:stream";
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import type { AppContext } from "../../bootstrap.ts";
import { clientAddress } from "../../http/proxy.ts";
import { rateLimitKey, SlidingWindowLimiter } from "../../http/rate-limit.ts";
import { holdPlace, SlotQueue, STALL_MS } from "../../http/slot-queue.ts";
import {
  FETCH_TIMEOUT_MS,
  fetchExternalImage,
  ImageRefusedError,
} from "./fetch.ts";
import { readSignedPath } from "./sign.ts";

/** Per source address: a page of images, reloaded a few times over. */
export const IMAGE_PROXY_LIMIT = 300;
export const IMAGE_PROXY_WINDOW_MS = 60 * 1000;

/**
 * Images under way at once, over everybody. Each may be `MAX_IMAGE_BYTES` in
 * this process's memory from the first byte fetched to the last one the
 * reader took, so this is what bounds them together, as T-661 bounds the CLI
 * downloads.
 */
export const IMAGE_PROXY_SLOTS = 16;
const QUEUE_MAX = 200;

/**
 * The image proxy's own host (T-1021). It serves one kind of address and
 * nothing else of todou's, reads no cookie, and sets none: whoever holds a
 * signed address may have that image, as with the store's download links.
 */
export function imageProxyApp(ctx: AppContext) {
  const align = ctx.config.external_content.image_proxy.presign_align_seconds;
  const limiter = new SlidingWindowLimiter(
    IMAGE_PROXY_LIMIT,
    IMAGE_PROXY_WINDOW_MS,
  );
  const timeoutMs = ctx.testHooks?.imageNetwork?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const slots = new SlotQueue({
    slots: IMAGE_PROXY_SLOTS,
    maxWaiting: QUEUE_MAX,
    waitMs: FETCH_TIMEOUT_MS,
  });
  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    // An SVG opened by itself is a document, and it is somebody else's.
    c.res.headers.set(
      "content-security-policy",
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
    c.res.headers.set("x-content-type-options", "nosniff");
    // todou's pages, on another origin, are who it is for.
    c.res.headers.set("cross-origin-resource-policy", "cross-origin");
    if (!c.res.headers.has("cache-control")) {
      c.res.headers.set("cache-control", "no-store");
    }
  });
  app.onError((error, c) => {
    console.error("image proxy: unhandled error", error);
    return c.body(null, 502);
  });
  app.notFound((c) => c.body(null, 404));
  app.get("*", async (c) => {
    // Hono answers HEAD through this handler and drops the body unread.
    if (c.req.method === "HEAD") return c.notFound();
    const asked = await readSignedPath(ctx, new URL(c.req.url).pathname);
    if (asked.kind === "none") return c.notFound();
    const ip = clientAddress(c, ctx.config);
    const wait = ip === null ? 0 : limiter.take(rateLimitKey(ip));
    if (wait > 0) {
      c.header("retry-after", String(wait));
      return c.body(null, 429);
    }
    if (asked.kind === "refused") return c.body(null, 403);
    const gone = c.req.raw.signal;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([gone, deadline]);
    const release = await slots.acquire(signal);
    try {
      if (release === null) throw new ImageRefusedError("too many under way");
      const { type, bytes } = await fetchExternalImage(ctx, asked.url, signal);
      c.header("content-type", type);
      c.header("content-length", String(bytes.length));
      // Not `immutable`, unlike the store's: the other host may replace it.
      if (align > 0) c.header("cache-control", `private, max-age=${align}`);
      const body = Readable.from(bytes);
      holdPlace(
        body,
        release,
        gone,
        (c.env as Partial<HttpBindings> | undefined)?.outgoing,
        STALL_MS,
      );
      return c.body(Readable.toWeb(body) as ReadableStream);
    } catch (error) {
      release?.();
      // One answer for every reason. Telling "not allowed" from "no answer"
      // would let a reader map the network this server is on.
      if (!gone.aborted) {
        const reason = deadline.aborted
          ? "timed out"
          : error instanceof ImageRefusedError
            ? error.message
            : String(error);
        console.warn(`image proxy: ${asked.url.href.slice(0, 200)}: ${reason}`);
      }
      return c.body(null, 502);
    }
  });
  return app;
}
