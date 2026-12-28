import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  BatchInput,
  type BatchItemResult,
  type BatchRequestItem,
  BatchResult,
  SSE_BATCH_DONE_EVENT,
  SSE_BATCH_ITEM_EVENT,
} from "@todou/shared";
import { streamSSE } from "hono/streaming";
import { parseAccept } from "hono/utils/accept";
import { type AppEnv, identityHeaders } from "../auth/middleware.ts";
import { envOnBehalfOf } from "../http/proxy.ts";

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const batchRoute = createRoute({
  method: "post",
  path: "/batch",
  summary: "Dispatch several read-only GETs in one exchange (T-91)",
  description:
    "Each sub-request runs through the full middleware chain, so " +
    "authorization is enforced per item, not on the envelope. Items are " +
    "isolated: one failing sub-request becomes its error entry without " +
    "affecting the rest. Content negotiation on Accept (T-368): a request " +
    "carrying `text/event-stream` with q > 0 answers 200 text/event-stream " +
    "with one `item` frame per sub-request as it completes — " +
    'data: {"index":<position in requests>,"status":<number>,"body":…} — ' +
    'followed by a `done` trailer frame, data: {"count":<item frames ' +
    "sent>}. Frames arrive in completion order, not request order, so `index` " +
    "is the only correlation key. Any other Accept gets the JSON envelope " +
    "below, positionally matched to the requests array. Items naming the " +
    "same path with the same query parameters, in any order, are dispatched " +
    "once and every one of them receives that result.",
  request: { body: jsonBody(BatchInput) },
  responses: {
    200: {
      description: "Item results",
      content: {
        "application/json": { schema: BatchResult },
        "text/event-stream": { schema: z.string() },
      },
    },
  },
});

/**
 * Explicit `text/event-stream` with q > 0, per parseAccept — a substring
 * test would read `text/event-stream;q=0`, which is a refusal, as consent.
 */
function wantsEventStream(acceptHeader: string | undefined): boolean {
  if (acceptHeader === undefined) return false;
  return parseAccept(acceptHeader).some(
    (a) => a.type === "text/event-stream" && a.q > 0,
  );
}

const itemError = (
  status: number,
  code: string,
  message: string,
): BatchItemResult => ({ status, body: { error: { code, message } } });

/**
 * null = allowed. Rejections are per-item envelope entries — the batch
 * itself only fails on envelope shape (422 via the input schema).
 */
export function rejectBatchTarget(url: string): BatchItemResult | null {
  if (!url.startsWith("/") || url.includes("://")) {
    return itemError(
      400,
      "batch_target_not_allowed",
      "urls are /api-relative paths",
    );
  }
  const path = url.split("?", 1)[0] ?? url;
  if (path === "/batch" || path.startsWith("/batch/")) {
    return itemError(400, "batch_target_not_allowed", "no recursive batches");
  }
  // The SSE stream never ends; reading it would hang the envelope.
  if (/^\/projects\/[^/]+\/events$/.test(path)) {
    return itemError(
      400,
      "batch_target_not_allowed",
      "event streams cannot be batched",
    );
  }
  return null;
}

/**
 * Identity of a sub-request for coalescing (T-628): two items with one key
 * would be the same GET, so only the first is dispatched. Parameter order
 * does not distinguish targets, but the relative order of a repeated
 * parameter does — URLSearchParams.sort is stable, which keeps
 * `?a=1&a=2` and `?a=2&a=1` apart.
 */
export function batchItemKey(url: string): string {
  try {
    const parsed = new URL(`/api${url}`, "http://batch.internal");
    parsed.searchParams.sort();
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

// Method shorthand, not a property: the assembled app's fetch declares its
// own env type, and only bivariance lets it satisfy this shape.
type Dispatcher = {
  fetch(request: Request, env?: unknown): Response | Promise<Response>;
};

/**
 * `getApp` breaks the cycle between this route and the assembled app it
 * re-enters: the reference is only needed at request time, well after
 * createApp has finished wiring.
 */
export function batchRoutes(getApp: () => Dispatcher) {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(batchRoute, async (c) => {
    const { requests } = c.req.valid("json");
    const { config } = c.get("appCtx");
    // Nothing else of the envelope's travels. Its accept-encoding would have
    // the compression middleware encode bodies the gateway then has to
    // decode, and its forwarded headers are already settled in `env`.
    const headers = new Headers();
    for (const name of identityHeaders(config)) {
      const value = c.req.raw.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    const env = envOnBehalfOf(c, config);
    // Without this, one public but expensive target repeated up to the
    // envelope cap runs that many times on a single unauthenticated request.
    const runs = new Map<string, Promise<BatchItemResult>>();
    const dispatch = (url: string): Promise<BatchItemResult> => {
      const key = batchItemKey(url);
      let run = runs.get(key);
      if (run === undefined) {
        run = dispatchItem(getApp, headers, env, url);
        runs.set(key, run);
      }
      return run;
    };
    if (wantsEventStream(c.req.header("accept"))) {
      c.set("compressEventStream", true);
      // nginx keeps an item until its buffer fills or the next one comes,
      // unless the answer itself says not to.
      c.header("X-Accel-Buffering", "no");
      return streamSSE(c, async (stream) => {
        // Every sub-request is already in flight here; the loop only decides
        // when each settled result is written, so an item finishing early is
        // delivered before its slower siblings rather than held for them.
        const pending = new Map<
          number,
          Promise<{ index: number; result: BatchItemResult }>
        >(
          requests.map(
            (
              { url }: BatchRequestItem,
              index: number,
            ): [
              number,
              Promise<{ index: number; result: BatchItemResult }>,
            ] => [
              index,
              dispatch(url).then((result) => ({
                index,
                result,
              })),
            ],
          ),
        );
        let written = 0;
        while (!stream.aborted && pending.size > 0) {
          // dispatchItem never rejects, so the race cannot interrupt the
          // write loop with an exception mid-stream.
          const { index, result } = await Promise.race(pending.values());
          pending.delete(index);
          await stream.writeSSE({
            event: SSE_BATCH_ITEM_EVENT,
            data: JSON.stringify({ index, ...result }),
          });
          written++;
        }
        if (stream.aborted) return;
        await stream.writeSSE({
          event: SSE_BATCH_DONE_EVENT,
          data: JSON.stringify({ count: written }),
        });
      });
    }
    const responses = await Promise.all(
      requests.map(({ url }: BatchRequestItem) => dispatch(url)),
    );
    return c.json({ responses }, 200);
  });

  return app;
}

/**
 * One sub-request, re-dispatched through the full app. Never rejects: a
 * dispatch that throws (a body declaring JSON it does not carry, say)
 * becomes that item's 502, because in stream mode the response head is
 * already gone and the JSON branch's whole-batch 500 has nowhere to go —
 * and the route's own promise is per-item isolation anyway.
 */
async function dispatchItem(
  getApp: () => Dispatcher,
  headers: Headers,
  env: unknown,
  url: string,
): Promise<BatchItemResult> {
  try {
    const rejected = rejectBatchTarget(url);
    if (rejected) return rejected;
    const res = await getApp().fetch(
      new Request(new URL(`/api${url}`, "http://batch.internal"), {
        headers,
      }),
      env,
    );
    if (res.status === 204) return { status: 204, body: null };
    if (!res.headers.get("content-type")?.includes("application/json")) {
      await res.body?.cancel();
      return itemError(
        502,
        "batch_target_not_json",
        "sub-response is not JSON",
      );
    }
    return { status: res.status, body: await res.json() };
  } catch {
    return itemError(502, "batch_target_failed", "sub-request dispatch failed");
  }
}
