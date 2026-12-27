import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MovedError, TodouClient } from "@todou/shared";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { withAnswerTimeout } from "../src/answer-timeout.ts";
import { fakePeerPush } from "./fake-peer-push.ts";
import {
  fakeFetch,
  loggedInEnv,
  runCli,
  sseStub,
  virtualClock,
} from "./harness.ts";

const URL_ = "http://stub.test/api/x";
const LIMIT = 60_000;

/** A server that takes the request and never says a word. */
const silent = () => new Promise<never>(() => {});

/** A response whose body the test feeds by hand. */
function fedResponse(headers: Record<string, string> = {}) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  const encoder = new TextEncoder();
  return {
    res: new Response(body, { headers }),
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
    cancelled: () => cancelled,
  };
}

/** Settled or not, without waiting on it: the clock here is the test's. */
function track<T>(promise: Promise<T>) {
  const state: { value?: T; error?: Error; settled: boolean } = {
    settled: false,
  };
  promise.then(
    (value) => Object.assign(state, { value, settled: true }),
    (error) => Object.assign(state, { error, settled: true }),
  );
  return state;
}

describe("withAnswerTimeout (T-1018)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails like a broken connection when no headers come, and drops the request", async () => {
    let signal: AbortSignal | null | undefined;
    const call = track(
      withAnswerTimeout((_input, init) => {
        signal = init?.signal;
        return silent();
      })(URL_),
    );
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.error).toBeInstanceOf(TypeError);
    expect(call.error?.message).toBe("no answer from the server in 1m");
    expect(signal?.aborted).toBe(true);
  });

  it("says a write may have been carried out", async () => {
    const call = track(
      withAnswerTimeout(silent)(URL_, { method: "POST", body: "{}" }),
    );
    const res = await withAnswerTimeout(async () => fedResponse().res)(URL_, {
      method: "POST",
      body: "{}",
    });
    const text = track(res.text());
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(call.error?.message).toContain("no answer from the server in 1m");
    expect(call.error?.message).toContain("check before sending it again");
    expect(text.error?.message).toContain("nothing more in 1m");
    expect(text.error?.message).toContain("check before sending it again");
  });

  it("fails when the body stops partway", async () => {
    const fed = fedResponse();
    const res = await withAnswerTimeout(async () => fed.res)(URL_);
    const text = track(res.text());
    fed.send('{"items":[');
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect(text.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(text.error?.message).toBe(
      "the server's answer broke off: nothing more in 1m",
    );
  });

  it("keeps its own reason where aborting fails the request on the spot", async () => {
    // As a runtime may: the abort runs the failure before it returns.
    const headers = track(
      withAnswerTimeout(
        (_input, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )(URL_),
    );
    const res = await withAnswerTimeout(
      async (_input, init) =>
        new Response(
          new ReadableStream({
            start(c) {
              init?.signal?.addEventListener("abort", () =>
                c.error(new DOMException("Aborted", "AbortError")),
              );
            },
          }),
        ),
    )(URL_);
    const text = track(res.text());
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(headers.error?.message).toBe("no answer from the server in 1m");
    expect(text.error?.message).toBe(
      "the server's answer broke off: nothing more in 1m",
    );
  });

  it("lets a body take as long as it likes while it keeps coming", async () => {
    const fed = fedResponse();
    const res = await withAnswerTimeout(async () => fed.res)(URL_);
    const text = track(res.text());
    for (let i = 0; i < 5; i++) {
      fed.send("x");
      await vi.advanceTimersByTimeAsync(LIMIT - 1);
    }
    fed.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(text.value).toBe("xxxxx");
  });

  it("does not time a reader that is busy with what it already has", async () => {
    const fed = fedResponse();
    const res = await withAnswerTimeout(async () => fed.res)(URL_);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    fed.send("a");
    await reader.read();
    await vi.advanceTimersByTimeAsync(LIMIT * 3);
    fed.send("b");
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe("b");
    await reader.cancel();
    expect(fed.cancelled()).toBe(true);
  });

  it("leaves an event stream to be as quiet as it is", async () => {
    const fed = fedResponse({ "content-type": "text/event-stream" });
    const res = await withAnswerTimeout(async () => fed.res)(URL_);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const read = track(reader.read());
    await vi.advanceTimersByTimeAsync(LIMIT * 60);
    expect(read.settled).toBe(false);
    fed.send("event: ping\n\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(read.settled).toBe(true);
  });

  it("gives an upload the time it takes to send", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(3_200_000)], "big.bin"));
    const call = track(
      withAnswerTimeout(silent)(URL_, { method: "POST", body: form }),
    );
    await vi.advanceTimersByTimeAsync(LIMIT + 99_000);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(call.error?.message).toContain("no answer from the server in 2m");
  });

  it("gives a long JSON body the time it takes to send, too", async () => {
    const call = track(
      withAnswerTimeout(silent)(URL_, {
        method: "POST",
        // Two bytes a character on the wire.
        body: "é".repeat(1_600_000),
      }),
    );
    await vi.advanceTimersByTimeAsync(LIMIT + 99_000);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(call.error?.message).toContain("no answer from the server in 2m");
  });

  describe("requests the executables send one after another (T-1064)", () => {
    /** One connection: a request is sent once the one before it is answered. */
    function oneByOne(answerMs: number) {
      let free: Promise<unknown> = Promise.resolve();
      return withAnswerTimeout(() => {
        const mine = free.then(
          () =>
            new Promise<Response>((resolve) =>
              setTimeout(() => resolve(new Response("ok")), answerMs),
            ),
        );
        free = mine;
        return mine;
      });
    }

    it("do not count the wait for the ones ahead as silence", async () => {
      const fetchImpl = oneByOne(LIMIT / 4);
      const calls = Array.from({ length: 12 }, () => track(fetchImpl(URL_)));
      await vi.advanceTimersByTimeAsync(LIMIT * 3);
      expect(calls.map((c) => c.error?.message)).toEqual(
        calls.map(() => undefined),
      );
      expect(calls.every((c) => c.settled)).toBe(true);
    });

    it("count what arrives of a body ahead as well", async () => {
      const ahead = fedResponse();
      const replies = [async () => ahead.res, silent];
      const fetchImpl = withAnswerTimeout(() =>
        (replies.shift() as () => Promise<Response>)(),
      );
      const text = track((await fetchImpl(URL_)).text());
      const behind = track(fetchImpl(URL_));
      await vi.advanceTimersByTimeAsync(LIMIT - 1);
      ahead.send("x");
      await vi.advanceTimersByTimeAsync(LIMIT - 1);
      expect(behind.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(text.error?.message).toContain("nothing more in 1m");
      expect(behind.error?.message).toBe("no answer from the server in 1m");
    });

    it("all fail at once when the server answers none", async () => {
      const fetchImpl = withAnswerTimeout(silent);
      const calls = Array.from({ length: 3 }, () => track(fetchImpl(URL_)));
      await vi.advanceTimersByTimeAsync(LIMIT);
      expect(calls.map((c) => c.error?.message)).toEqual(
        calls.map(() => "no answer from the server in 1m"),
      );
    });

    it("are not kept waiting by answers to later ones", async () => {
      // A watch renews its lease every 30s, whatever its drain is doing.
      let first = true;
      const fetchImpl = withAnswerTimeout(() => {
        if (!first) return Promise.resolve(new Response("ok"));
        first = false;
        return silent();
      });
      const stuck = track(fetchImpl(URL_));
      await vi.advanceTimersByTimeAsync(LIMIT / 2);
      await fetchImpl(URL_);
      await vi.advanceTimersByTimeAsync(LIMIT / 2);
      expect(stuck.error?.message).toBe("no answer from the server in 1m");
    });
  });

  it("still ends on the caller's own signal", async () => {
    const abort = new AbortController();
    const call = track(
      withAnswerTimeout(
        (_input, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            );
          }),
      )(URL_, { signal: abort.signal }),
    );
    abort.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(call.error?.name).toBe("AbortError");
  });

  it("keeps the address a followed redirect ended at", async () => {
    const client = new TodouClient({
      baseUrl: "http://stub.test",
      fetch: withAnswerTimeout(async () => {
        const res = new Response("{}");
        Object.defineProperties(res, {
          url: { value: "http://stub.test/api/projects/other/issues/4" },
          redirected: { value: true },
        });
        return res;
      }),
    });
    await expect(client.getIssue("todou", 3)).rejects.toBeInstanceOf(
      MovedError,
    );
  });
});

const user = {
  id: 5,
  login: "user",
  display_name: "User",
  kind: "human",
  owner: null,
};
const comment = {
  type: "comment",
  id: 9,
  author: user,
  body: "back again",
  created_at: "2026-08-11T11:00:00.000Z",
  edited_at: null,
  issue_number: 3,
};
const FATAL = { __status: 404, body: { code: "not_found", message: "gone" } };
const THREAD = "01900000-0000-7000-8000-000000000001";

describe("a command whose server takes the request and never answers (T-1018)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-hang-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  /** Confirms every message and keeps it, as `codex queue` does. */
  const codex = join(dir, "codex");
  const queued = join(dir, "queued");
  writeFileSync(
    codex,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> '${queued}'\necho "Queued message m-1 for thread ${THREAD}."\n`,
    { mode: 0o755 },
  );

  it.each([
    [["issue", "list", "-p", "todou"]],
    [["issue", "view", "3", "-p", "todou"]],
    [["whoami"]],
  ])("%j ends, naming the server", async (argv) => {
    const result = await runCli(argv, {
      fetchImpl: silent,
      env: loggedInEnv(),
      answerTimeoutMs: 1_000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(
      /^error: cannot reach http\S+ — no answer from the server in 1s\n$/,
    );
  });

  const commands = [
    {
      argv: ["watch"],
      path: "/api/projects/todou/activity",
    },
    {
      argv: ["issue", "watch", "3"],
      path: "/api/projects/todou/issues/3/timeline",
    },
  ];
  /** Where each mode leaves the batch that ends the outage. */
  const modes = [
    { flag: "--forever", delivered: (stdout: string) => stdout },
    { flag: "--follow", delivered: (stdout: string) => stdout },
    {
      flag: "--follow=uds",
      env: { CLAUDE_CODE_MESSAGING_SOCKET: "/run/cc-socks/4242.sock" },
      delivered: (_: string, pushed: string) => pushed,
    },
    {
      flag: "--follow=codex",
      env: { CODEX_THREAD_ID: THREAD, TODOU_CODEX_BIN: codex },
      delivered: () => readFileSync(queued, "utf8"),
    },
  ];

  const cases = commands.flatMap((command) =>
    modes.map((mode) => ({
      ...command,
      ...mode,
      name: [...command.argv, mode.flag].join(" "),
    })),
  );
  /** An answer, then an outage, then the news, and a 404 that ends the run. */
  const through = async (
    c: (typeof cases)[number],
    outage: { requests: number; reply: () => unknown },
  ) => {
    rmSync(queued, { force: true });
    const sse = sseStub();
    const push = fakePeerPush();
    const page = (items: unknown[], cursor: string | null) => ({
      items,
      prev_cursor: null,
      next_cursor: cursor,
    });
    const news = [page([comment], "c1"), page([], null)];
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", user],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        c.path,
        () => {
          drains += 1;
          if (drains === 1) return page([], null);
          if (drains <= 1 + outage.requests) return outage.reply();
          return news.shift() ?? FATAL;
        },
      ],
    ]);
    const result = await runCli(
      [...c.argv, "-p", "todou", "--since", "c0", "--debounce", "0", c.flag],
      {
        fetchImpl,
        clock: virtualClock(),
        answerTimeoutMs: 20,
        openPeerPush: push.open,
        env: { ...loggedInEnv("todou"), ...c.env },
      },
    );
    return {
      result,
      delivered: c.delivered(
        result.stdout,
        [...push.told, ...push.pushes.map((p) => p.body)].join("\n"),
      ),
    };
  };

  it.each(cases)(
    "$name says so while it lasts, and delivers what comes after",
    async (c) => {
      const { result, delivered } = await through(c, {
        requests: 10,
        reply: silent,
      });
      const lines = result.stderr
        .split("\n")
        .filter((line) => /transient failure|nothing new/.test(line));
      expect(lines).toHaveLength(10);
      expect(lines[0]).toMatch(
        /^transient failure 1 \(no answer from the server in 0s\); retrying/,
      );
      expect(lines[9]).toMatch(
        /^transient failure 10 \(no answer from the server in 0s\), failing for \dm; retrying/,
      );
      expect(delivered).toContain("back again");
      // Two or three minutes, by the backoff: too short to be worth a push.
      expect(delivered).not.toContain("no usable answer");
    },
  );

  it.each(cases)(
    "$name tells the session of an outage past five minutes, once, and of its end (T-1061)",
    async (c) => {
      const { result, delivered } = await through(c, {
        requests: 40,
        reply: () => ({ __status: 503 }),
      });
      const said = delivered
        .split("\n")
        .filter((line) => /no usable answer|answers again/.test(line));
      expect(delivered).toContain("back again");
      if (c.env === undefined) {
        expect(said).toEqual([]);
        return;
      }
      expect(said).toHaveLength(2);
      expect(said[0]).toMatch(
        /todou (issue )?watch \S.* — no usable answer from the server for 5m \(HTTP 503\)$/,
      );
      expect(said[1]).toMatch(
        /todou (issue )?watch \S.* — the server answers again, after 1\dm$/,
      );
      // The background task's stdout is handed over when it exits; the news
      // has been delivered by then and must not come a second time.
      expect(result.stdout).not.toMatch(/no usable answer|answers again/);
    },
  );

  it("is not held up by a feed that never opens", async () => {
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", user],
      ["GET", "/api/events", silent],
      [
        "GET",
        "/api/projects/todou/activity",
        () =>
          drains++ === 0
            ? { items: [comment], next_cursor: "c1" }
            : { items: [], next_cursor: null },
      ],
    ]);
    const result = await runCli(
      ["watch", "-p", "todou", "--since", "c0", "--forever"],
      {
        fetchImpl,
        clock: virtualClock(),
        env: loggedInEnv(),
        answerTimeoutMs: 20,
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("back again");
    expect(result.stderr).toBe("");
  });
});
