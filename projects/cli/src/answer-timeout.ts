import { formatDuration } from "./format.ts";

/**
 * How long a server may leave a request without a word before it counts as
 * failed (T-1018). A server whose process hangs still accepts connections —
 * the kernel does that for it — so nothing but time tells it apart from a
 * slow one. Left to the runtimes this takes five minutes on Node and forever
 * in the single-file build, whose own limits on a request we patch out: they
 * took a slow upload for a dead one (T-1064). A request that does not come
 * through here has to bring a signal that ends it.
 */
const ANSWER_TIMEOUT_MS = 60_000;

/** The slowest upload still given its time: the answer comes only after it. */
const UPLOAD_BYTES_PER_MS = 32;

/** A request whose answer is not all in; `restart` starts its wait again. */
type Pending = { restart: () => void };

/**
 * `fetch` that gives up on a silent server: no headers within the limit, or
 * nothing more of the body within it. It fails with the `TypeError` `fetch`
 * itself uses for a broken connection, so every caller already treats it as
 * one.
 *
 * An event stream is held to the limit for its headers only. Being silent is
 * what it does between events, and its reader keeps its own watch over that
 * (`change-nudges.ts`).
 *
 * Over HTTP/1.1 the executables send requests made together one after another
 * on one connection, so a request can wait its limit out before it is sent
 * (T-1064). Its wait therefore starts again whenever something arrives for one
 * made before it. Later ones do not count: a watch renews its lease every 30s,
 * and a drain that hangs would never be given up on.
 */
export function withAnswerTimeout(
  fetchImpl: typeof fetch,
  limitMs: number = ANSWER_TIMEOUT_MS,
): typeof fetch {
  /** Oldest first, which is the order a `Set` keeps. */
  const pending = new Set<Pending>();
  const heard = (from: Pending) => {
    let later = false;
    for (const one of pending) {
      if (later) one.restart();
      later ||= one === from;
    }
  };
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const mine: Pending = { restart: () => {} };
    pending.add(mine);
    const abort = new AbortController();
    const signal = init?.signal
      ? AbortSignal.any([init.signal, abort.signal])
      : abort.signal;
    const answerMs = limitMs + uploadBytes(init?.body) / UPLOAD_BYTES_PER_MS;
    const res = await within(
      fetchImpl(input, { ...init, signal }),
      answerMs,
      () =>
        silence(
          method,
          `no answer from the server in ${formatDuration(answerMs)}`,
        ),
      abort,
      mine,
    ).catch((error) => {
      pending.delete(mine);
      throw error;
    });
    heard(mine);
    if (
      res.body === null ||
      res.headers.get("content-type")?.includes("text/event-stream")
    ) {
      pending.delete(mine);
      return res;
    }
    return withBody(
      res,
      guarded(res.body, method, limitMs, abort, {
        heard: () => heard(mine),
        over: () => pending.delete(mine),
      }),
    );
  };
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
  failure: () => Error,
  abort: AbortController,
  request?: Pending,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        const start = () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            // In this order: a runtime may fail the request before its abort
            // returns, and the first of the two to fail is the one the caller
            // hears of.
            reject(failure());
            abort.abort();
          }, ms);
        };
        if (request) request.restart = start;
        start();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (request) request.restart = () => {};
  }
}

/** The bytes there are to send; a spec push can be megabytes of JSON. */
function uploadBytes(body: RequestInit["body"]): number {
  if (typeof body === "string") return Buffer.byteLength(body);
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
  on: { heard: () => void; over: () => void },
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await within(
          reader.read(),
          limitMs,
          () =>
            silence(
              method,
              `the server's answer broke off: nothing more in ${formatDuration(limitMs)}`,
            ),
          abort,
        ).catch((error) => {
          on.over();
          throw error;
        });
        on.heard();
        if (done) {
          on.over();
          controller.close();
        } else controller.enqueue(value);
      },
      cancel: (reason) => {
        on.over();
        return reader.cancel(reason);
      },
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
