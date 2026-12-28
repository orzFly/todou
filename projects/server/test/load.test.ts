import { setTimeout as sleep } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { spentInDatabase, startLoadLog, takeLoadLine } from "../src/load.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";

const HOUR = { active: 45 * 60_000, idle: 15 * 60_000 };

/** The kinds a line names, with their counts. */
const named = (line: string | null) =>
  Object.fromEntries(
    (line ?? "")
      .split(" | ")
      .slice(1)
      .map((part) => {
        const [, name, requests] = /^(\S+ \S+) (\d+) requests /.exec(
          part,
        ) as RegExpExecArray;
        return [name, Number(requests)];
      }),
  );

describe("the line of what the server was busy with (T-1174)", () => {
  let t: TestApp;
  let headers: Record<string, string>;

  beforeAll(async () => {
    t = await makeTestApp();
    headers = {
      "content-type": "application/json",
      cookie: await t.login(),
    };
    for (const [path, body] of [
      ["/api/projects", { slug: "secret-plan", name: "Secret plan" }],
      ["/api/projects/secret-plan/issues", { title: "what it is about" }],
    ] as const) {
      const made = await t.app.request(path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      expect(made.status).toBe(201);
    }
  });
  afterAll(() => t.cleanup());
  beforeEach(() => {
    takeLoadLine(HOUR);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("names requests by their route, and nothing that was asked", async () => {
    for (let time = 0; time < 3; time++) {
      await t.app.request("/api/projects/secret-plan/issues/1", { headers });
    }
    await t.app.request("/api/projects/secret-plan/search?q=about", {
      headers,
    });
    await t.app.request("/api/nothing/secret-plan", { headers });

    const line = takeLoadLine(HOUR);
    expect(line).toMatch(/^load: last 60\.0 min, main thread 75% busy \| /);
    expect(named(line)).toMatchObject({
      "GET /api/projects/:slug/issues/:number": 3,
      "GET /api/projects/:slug/search": 1,
    });
    expect(line).not.toMatch(/secret|about/);
  });

  it("counts each request of a batch as itself", async () => {
    const answer = await t.app.request("/api/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({
        requests: [
          { url: "/projects/secret-plan/labels" },
          { url: "/projects/secret-plan/statuses" },
        ],
      }),
    });
    expect(answer.status).toBe(200);
    await answer.text();
    expect(named(takeLoadLine(HOUR))).toMatchObject({
      "POST /api/batch": 1,
      "GET /api/projects/:slug/labels": 1,
      "GET /api/projects/:slug/statuses": 1,
    });
  });

  it("puts what took longest first, and starts over", async () => {
    for (let time = 0; time < 5; time++) {
      await t.app.request("/api/auth/mode");
    }
    await t.app.request("/api/projects/secret-plan/issues", { headers });
    const line = takeLoadLine(HOUR);
    const [first] = Object.keys(named(line));
    expect(first).toBe("GET /api/projects/:slug/issues");
    expect(line).toMatch(/issues 1 requests [\d.]+ s/);
    expect(takeLoadLine(HOUR)).toBeNull();
  });

  it("takes nothing for work no request asked for", () => {
    spentInDatabase(1_000);
    expect(takeLoadLine(HOUR)).toBeNull();
  });

  it("goes on counting a stream that stays open", async () => {
    const gone = new AbortController();
    const stream = await t.app.request("/api/events?inbox=1", {
      headers,
      signal: gone.signal,
    });
    const reader = stream.body?.getReader();
    await reader?.read();
    takeLoadLine(HOUR);
    await t.app.request("/api/projects/secret-plan/issues/1/comments", {
      method: "POST",
      headers,
      body: JSON.stringify({ body: "to be judged" }),
    });
    await sleep(200);
    expect(takeLoadLine(HOUR)).toMatch(/GET \/api\/events 0 requests 0\.\d s/);
    gone.abort();
    await reader?.cancel().catch(() => {});
  });

  it("is written once an hour, and not for an hour without a request", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stop = startLoadLog();
    vi.advanceTimersByTime(60 * 60_000);
    expect(log).not.toHaveBeenCalled();
    await t.app.request("/api/auth/mode");
    vi.advanceTimersByTime(60 * 60_000);
    expect(log.mock.calls).toEqual([
      [expect.stringMatching(/^load: .* \| GET \/api\/auth\/mode 1 requests/)],
    ]);
    stop();
    await t.app.request("/api/auth/mode");
    vi.advanceTimersByTime(60 * 60_000);
    expect(log).toHaveBeenCalledTimes(1);
  });

  describe("when the server stops", () => {
    /** Goes on by hand: three quarters of it busy. */
    let ran: number;
    let log: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      ran = 0;
      const at = (ms: number) => ({
        active: ms * 0.75,
        idle: ms * 0.25,
        utilization: 0.75,
      });
      vi.spyOn(performance, "eventLoopUtilization").mockImplementation(
        (now, since) =>
          now && since
            ? at(now.active + now.idle - since.active - since.idle)
            : at(ran),
      );
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      log = vi.spyOn(console, "log").mockImplementation(() => {});
    });

    it("writes what it has counted by then", async () => {
      const stop = startLoadLog();
      await t.app.request("/api/auth/mode");
      ran = 7 * 60_000;
      stop();
      expect(log.mock.calls).toEqual([
        [
          expect.stringMatching(
            /^load: last 7\.0 min, main thread 75% busy \| GET \/api\/auth\/mode 1 requests 0\.0 s$/,
          ),
        ],
      ]);
    });

    it("writes nothing of less than a minute", async () => {
      const stop = startLoadLog();
      await t.app.request("/api/auth/mode");
      ran = 59_999;
      stop();
      expect(log).not.toHaveBeenCalled();
    });

    it("writes only what came after the last line", async () => {
      const stop = startLoadLog();
      await t.app.request("/api/auth/mode");
      ran = 60 * 60_000;
      vi.advanceTimersByTime(60 * 60_000);
      await t.app.request("/api/cli");
      await t.app.request("/api/cli");
      ran += 5 * 60_000;
      stop();
      expect(log.mock.calls).toEqual([
        [expect.stringMatching(/^load: last 60\.0 min, .*\/mode 1 requests/)],
        [
          expect.stringMatching(
            /^load: last 5\.0 min, .* busy \| GET \/api\/cli 2 requests \S+ s$/,
          ),
        ],
      ]);
    });

    it("writes nothing where nobody asked for anything", () => {
      const stop = startLoadLog();
      ran = 7 * 60_000;
      stop();
      expect(log).not.toHaveBeenCalled();
    });
  });
});
