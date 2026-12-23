import { formatDuration } from "./format.ts";

/**
 * How long a server may leave a request without a word before it counts as
 * failed (T-1018). A server whose process hangs still accepts connections —
 * the kernel does that for it — so nothing but time tells it apart from a
 * slow one. Left to the runtimes this took five minutes on Node, and forever
 * in the single-file build once the headers were in.
 */
const ANSWER_TIMEOUT_MS = 60_000;

/** The slowest upload still given its time: the answer comes only after it. */
const UPLOAD_BYTES_PER_MS = 32;

/** lws' own bound on the headers, shorter than ours, in the words it uses. */
const LWS_NO_REPLY = "Timed out waiting server reply";

/**
 * `fetch` that gives up on a silent server: no headers within the limit, or
 * nothing more of the body within it. It fails with the `TypeError` `fetch`
 * itself uses for a broken connection, so every caller already treats it as
 * one.
 *
 * An event stream is held to the limit for its headers only. Being silent is
 * what it does between events, and its reader keeps its own watch over that
 * (`change-nudges.ts`).
 */
export function withAnswerTimeout(
  fetchImpl: typeof fetch,
  limitMs: number = ANSWER_TIMEOUT_MS,
): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const abort = new AbortController();
    const signal = init?.signal
      ? AbortSignal.any([init.signal, abort.signal])
      : abort.signal;
    const started = Date.now();
    let res: Response;
    try {
      res = await within(
        fetchImpl(input, { ...init, signal }),
        limitMs + uploadBytes(init?.body) / UPLOAD_BYTES_PER_MS,
        (waited) => noAnswer(method, waited),
        abort,
      );
    } catch (error) {
      if (error instanceof TypeError && error.message.includes(LWS_NO_REPLY)) {
        throw noAnswer(method, Date.now() - started);
      }
      throw error;
    }
    if (
      res.body === null ||
      res.headers.get("content-type")?.includes("text/event-stream")
    ) {
      return res;
    }
    return withBody(res, guarded(res.body, method, limitMs, abort));
  };
}

function noAnswer(method: string, waitedMs: number): TypeError {
  return silence(
    method,
    `no answer from the server in ${formatDuration(waitedMs)}`,
  );
}

/** A write that went unanswered may still have been made. */
function silence(method: string, said: string): TypeError {
  return new TypeError(
    method === "GET" || method === "HEAD"
      ? said
      : `${said}; it may have carried the request out all the same, so check before sending it again`,
  );
}

async function within<T>(
  work: Promise<T>,
  ms: number,
  failure: (waitedMs: number) => Error,
  abort: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // In this order: txiki's abort fails the request before it returns,
          // and the first of the two to fail is the one the caller hears of.
          reject(failure(ms));
          abort.abort();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The bytes of an upload; a JSON body is too small to need time of its own. */
function uploadBytes(body: RequestInit["body"]): number {
  if (body instanceof Blob) return body.size;
  if (!(body instanceof FormData)) return 0;
  let bytes = 0;
  body.forEach((value) => {
    if (typeof value !== "string") bytes += value.size;
  });
  return bytes;
}

/**
 * The same bytes, read no faster than the caller asks for them: with nothing
 * queued ahead, the limit measures the server and never a reader that stopped
 * to write to a disk or a slow terminal.
 */
function guarded(
  body: ReadableStream<Uint8Array>,
  method: string,
  limitMs: number,
  abort: AbortController,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await within(
          reader.read(),
          limitMs,
          (waited) =>
            silence(
              method,
              `the server's answer broke off: nothing more in ${formatDuration(waited)}`,
            ),
          abort,
        );
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

/** A `Response` cannot be given a URL, and the client reads moves off it. */
function withBody(res: Response, body: ReadableStream<Uint8Array>): Response {
  const { url, redirected, status, statusText, headers } = res;
  return Object.defineProperties(
    new Response(body, { status, statusText, headers }),
    { url: { value: url }, redirected: { value: redirected } },
  );
}
