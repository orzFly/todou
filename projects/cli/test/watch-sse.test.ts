import { TodouClient } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { openChangeNudges } from "../src/change-nudges.ts";
import {
  fakeFetch,
  loggedInEnv,
  parseNdjson,
  runCli,
  type SseStub,
  sseStub,
  virtualClock,
} from "./harness.ts";

const me = {
  id: 2,
  login: "claude-agent",
  display_name: "Claude Agent",
  kind: "machine",
  owner: null,
};
const author = {
  id: 5,
  login: "user",
  display_name: "User",
  kind: "human",
  owner: null,
};
const comment = (id: number, issue: number, createdAt: string) => ({
  type: "comment",
  id,
  author,
  body: `comment ${id}`,
  created_at: createdAt,
  edited_at: null,
  issue_number: issue,
});
const page = (items: unknown[], cursor: string | null) => ({
  items,
  next_cursor: cursor,
});
/** What the feed carries: a pointer, never the entry itself. */
const change = (project: string) => ({
  entity: "comment",
  id: 9,
  action: "created",
  issue_number: 3,
  project,
});

describe("change-feed nudges (T-123)", () => {
  const nudgesOver = async (sse: SseStub, issue?: number) => {
    const clock = virtualClock();
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/events", () => sse.reply()],
    ]);
    const nudges = await openChangeNudges({
      client: new TodouClient({
        baseUrl: "http://stub.test",
        token: "todou_pat_test",
        fetch: fetchImpl,
      }),
      projects: new Set(["todou"]),
      issue,
      intervalSec: 2,
      clock,
      random: () => 0,
    });
    return { nudges, clock };
  };

  it("returns the moment the feed reports a watched project", async () => {
    const sse = sseStub();
    sse.push("change", change("todou"));
    const { nudges, clock } = await nudgesOver(sse);
    await nudges.wait(600_000);
    expect(clock.elapsed()).toBe(0);
    nudges.close();
  });

  it("ignores projects outside the watch set", async () => {
    const sse = sseStub();
    sse.push("change", change("other"));
    const { nudges, clock } = await nudgesOver(sse);
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(5_000);
    sse.push("change", change("todou"));
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(5_000);
    nudges.close();
  });

  it("ignores another card's event once narrowed to one (T-208)", async () => {
    const sse = sseStub();
    sse.push("change", { ...change("todou"), issue_number: 99 });
    const { nudges, clock } = await nudgesOver(sse, 3);
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(5_000);
    sse.push("change", change("todou"));
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(5_000);
    nudges.close();
  });

  it("still wakes for an event that names no card (T-208)", async () => {
    const sse = sseStub();
    // A project-level action — a label, a status. Draining once and finding
    // nothing costs less than sleeping through something that mattered.
    sse.push("change", {
      entity: "label",
      id: 4,
      action: "created",
      project: "todou",
    });
    const { nudges, clock } = await nudgesOver(sse, 3);
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(0);
    nudges.close();
  });

  it("re-opens a feed that has gone silent past three heartbeats", async () => {
    const sse = sseStub();
    const { nudges, clock } = await nudgesOver(sse);
    await nudges.wait(600_000);
    // Capped at the stall bound, not at the caller's ten minutes: a
    // connection nothing has come out of is a connection to distrust.
    expect(clock.elapsed()).toBe(90_000);
    expect(sse.opens()).toBe(1);
    await nudges.wait(600_000);
    expect(sse.opens()).toBe(2);
    nudges.close();
  });

  it("treats a drop as one pull, then re-opens after a backoff", async () => {
    const sse = sseStub();
    const { nudges, clock } = await nudgesOver(sse);
    sse.drop();
    // The gap a drop leaves is the cursor's job, so recovery starts by
    // draining once — immediately, not on the next poll tick.
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(0);
    expect(sse.opens()).toBe(1);
    // Down, so the pace falls back to --interval …
    await nudges.wait(5_000);
    expect(clock.elapsed()).toBe(2_000);
    // … which is also when the backoff has run out.
    await nudges.wait(5_000);
    expect(sse.opens()).toBe(2);
    nudges.close();
  });

  it("polls forever, and asks once, when the server has no feed", async () => {
    const clock = virtualClock();
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/events", { __status: 404 }],
    ]);
    const nudges = await openChangeNudges({
      client: new TodouClient({ baseUrl: "", token: "t", fetch: fetchImpl }),
      projects: new Set(["todou"]),
      intervalSec: 2,
      clock,
    });
    await nudges.wait(600_000);
    await nudges.wait(600_000);
    expect(clock.elapsed()).toBe(4_000);
    expect(calls).toHaveLength(1);
    nudges.close();
  });

  it("retries an open that failed the way an outage fails", async () => {
    // 503 is transient, so the feed is worth asking for again — unlike the
    // 404 above, which says the endpoint is simply not there.
    const clock = virtualClock();
    const sse = sseStub();
    let attempts = 0;
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/events",
        () => (++attempts === 1 ? { __status: 503 } : sse.reply()),
      ],
    ]);
    const nudges = await openChangeNudges({
      client: new TodouClient({ baseUrl: "", token: "t", fetch: fetchImpl }),
      projects: new Set(["todou"]),
      intervalSec: 2,
      clock,
      random: () => 0,
    });
    expect(attempts).toBe(1);
    await nudges.wait(600_000); // still inside the backoff: poll pace
    expect(clock.elapsed()).toBe(2_000);
    expect(attempts).toBe(1);
    await nudges.wait(600_000);
    expect(attempts).toBe(2);
    nudges.close();
  });
});

describe("watch over the change feed, contract unchanged (T-123)", () => {
  const live = (clock: ReturnType<typeof virtualClock>) =>
    comment(9, 3, clock.iso());

  it("wakes on a pushed pointer instead of waiting out --interval", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    sse.push("change", change("todou"));
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/projects/todou/activity",
        (_init: RequestInit, url: URL) => {
          if (url.searchParams.get("after") !== "a0") return page([], null);
          drains += 1;
          return drains === 1 ? page([], null) : page([live(clock)], "a1");
        },
      ],
    ]);
    const result = await runCli(
      [
        "watch",
        "-p",
        "todou",
        "--since",
        "a0",
        "--interval",
        "2",
        "--timeout",
        "300",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(0);
    const { items, cursor } = parseNdjson<{
      issue_number: number;
      project: string;
    }>(result.stdout);
    expect(items[0]?.issue_number).toBe(3);
    expect(items[0]?.project).toBe("todou");
    expect(cursor.next_cursor).toBe("a1");
    // Not one interval was waited out: the second drain happened because
    // the feed asked for it.
    expect(clock.elapsed()).toBe(0);
    expect(drains).toBe(2);
  });

  it("keeps the T-121 self-filter on the drain the feed asked for", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    sse.push("change", change("todou"));
    let drains = 0;
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/projects/todou/activity",
        (_init: RequestInit, url: URL) => {
          if (url.searchParams.get("after") !== "a0") return page([], null);
          drains += 1;
          return drains === 1 ? page([], null) : page([live(clock)], "a1");
        },
      ],
    ]);
    const result = await runCli(
      ["watch", "-p", "todou", "--since", "a0", "--timeout", "300", "--json"],
      {
        fetchImpl,
        env: {
          ...loggedInEnv(),
          CLAUDECODE: "1",
          CLAUDE_CODE_SESSION_ID: "session-sentinel",
        },
        clock,
      },
    );
    expect(result.exitCode).toBe(0);
    // The feed knows nothing about actors, and never gets to decide what
    // counts as "not mine" — the drain still asks, on both axes.
    const drained = calls.filter((c) => c.url.includes("/activity"));
    expect(drained).toHaveLength(3); // empty, the nudged one, its terminator
    for (const call of drained) {
      expect(call.url).toContain("exclude_actor=2");
      expect(call.url).toContain("exclude_agent_session=session-sentinel");
    }
  });

  it("never treats the pointer as the entry: no push, no items", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    // A pointer for a project this watch does not follow, plus a project
    // that produced no activity row: neither may invent an entry.
    sse.push("change", change("other"));
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/projects/todou/activity",
        () => {
          drains += 1;
          return page([], null);
        },
      ],
    ]);
    const result = await runCli(
      [
        "watch",
        "-p",
        "todou",
        "--since",
        "a0",
        "--interval",
        "2",
        "--timeout",
        "10",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe(
      `${JSON.stringify({
        type: "cursor",
        next_cursor: "a0",
        ref_format: { prefix: null, token: "#" },
      })}\n`,
    );
    expect(clock.elapsed()).toBe(10_000);
    // Idling on the feed rather than on a 2s tick: two drains, not six.
    expect(drains).toBe(2);
  });

  it("polls exactly as before against a server with no feed", async () => {
    const clock = virtualClock();
    let drains = 0;
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", { __status: 404 }],
      [
        "GET",
        "/api/projects/todou/activity",
        () => {
          drains += 1;
          return page([], null);
        },
      ],
    ]);
    const result = await runCli(
      [
        "watch",
        "-p",
        "todou",
        "--since",
        "a0",
        "--interval",
        "2",
        "--timeout",
        "10",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(3);
    expect(clock.elapsed()).toBe(10_000);
    expect(drains).toBe(6); // t = 0,2,4,6,8,10
    expect(calls.filter((c) => c.url.includes("/api/events"))).toHaveLength(1);
    // Silent: an old server is not the user's problem to hear about.
    expect(result.stderr).toBe("");
  });

  it("--poll never subscribes", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/projects/todou/activity", page([], null)],
    ]);
    const result = await runCli(
      ["watch", "-p", "todou", "--poll", "--since", "a0", "--json"],
      { fetchImpl, env: loggedInEnv() },
    );
    expect(result.exitCode).toBe(0);
    expect(calls.some((c) => c.url.includes("/api/events"))).toBe(false);
  });

  it("--debounce keeps its whole window, pulling early inside it", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    let tail = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/projects/todou/activity",
        (_init: RequestInit, url: URL) => {
          const after = url.searchParams.get("after");
          if (after === "a0") {
            // The burst's second entry announces itself while the first is
            // being handed over.
            sse.push("change", change("todou"));
            return page([live(clock)], "a1");
          }
          if (after !== "a1") return page([], null);
          tail += 1;
          return tail === 1
            ? page([], null)
            : page([comment(10, 4, clock.iso())], "a2");
        },
      ],
    ]);
    const result = await runCli(
      [
        "watch",
        "-p",
        "todou",
        "--since",
        "a0",
        "--debounce",
        "60",
        "--interval",
        "2",
        "--timeout",
        "300",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(0);
    const { items, cursor } = parseNdjson<{ issue_number: number }>(
      result.stdout,
    );
    expect(items.map((i) => i.issue_number)).toEqual([3, 4]);
    expect(cursor.next_cursor).toBe("a2");
    // The nudge pulled inside the window; it did not shorten it.
    expect(clock.elapsed()).toBe(60_000);
    expect(tail).toBe(2);
  });

  it("--all-projects reacts to whatever the feed carries", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    sse.push("change", change("a-project-not-named-anywhere"));
    let drains = 0;
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/activity",
        () =>
          ++drains === 1
            ? page([], null)
            : page([{ ...live(clock), project: "elsewhere" }], "z1"),
      ],
    ]);
    const result = await runCli(
      [
        "watch",
        "--all-projects",
        "--since",
        "z0",
        "--timeout",
        "300",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(0);
    expect(clock.elapsed()).toBe(0);
    expect(parseNdjson(result.stdout).cursor.next_cursor).toBe("z1");
    // The watch set lives on the server under --all-projects, so nothing
    // is filtered client-side either.
    expect(calls.some((c) => c.url.includes("/api/events"))).toBe(true);
  });
});

describe("one-card waits over the change feed (T-208)", () => {
  const TIMELINE = "/api/projects/todou/issues/3/timeline";

  it("issue watch drains the moment the feed points at its card", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    sse.push("change", change("todou"));
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        TIMELINE,
        (_init: RequestInit, url: URL) => {
          if (url.searchParams.get("after") !== "t0") return page([], null);
          drains += 1;
          return drains === 1
            ? page([], null)
            : page([comment(9, 3, clock.iso())], "t1");
        },
      ],
    ]);
    const result = await runCli(
      [
        "issue",
        "watch",
        "3",
        "-p",
        "todou",
        "--since",
        "t0",
        "--interval",
        "2",
        "--timeout",
        "300",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(0);
    expect(parseNdjson(result.stdout).cursor.next_cursor).toBe("t1");
    // Not one interval waited out: the second drain happened because the
    // feed asked for it.
    expect(clock.elapsed()).toBe(0);
    expect(drains).toBe(2);
  });

  it("issue watch --poll never subscribes", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", TIMELINE, page([], null)],
    ]);
    const result = await runCli(
      ["issue", "watch", "3", "-p", "todou", "--poll", "--since", "t0"],
      { fetchImpl, env: loggedInEnv(), clock: virtualClock() },
    );
    expect(result.exitCode).toBe(0);
    expect(calls.some((c) => c.url.includes("/api/events"))).toBe(false);
  });

  it("question wait drains the moment the feed points at its card", async () => {
    const clock = virtualClock();
    const sse = sseStub();
    sse.push("change", change("todou"));
    let drains = 0;
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/events", () => sse.reply()],
      [
        "GET",
        "/api/projects/todou/issues/3/questions",
        { items: [{ comment_id: 42, answer: null }], open: 1 },
      ],
      [
        "GET",
        TIMELINE,
        (_init: RequestInit, url: URL) => {
          if (url.searchParams.get("last") === "1") {
            return { items: [], prev_cursor: null, next_cursor: "t0" };
          }
          if (url.searchParams.get("after") !== "t0") return page([], null);
          drains += 1;
          return drains === 1
            ? page([], null)
            : page(
                [
                  {
                    type: "event",
                    id: 7,
                    event_type: "question_answered",
                    actor: author,
                    payload: {
                      comment_id: 42,
                      answers: [
                        {
                          key: "schema",
                          selected: [{ index: 0, label: "New entity" }],
                          other: null,
                          declined: false,
                        },
                      ],
                    },
                    created_at: clock.iso(),
                    agent_context: null,
                  },
                ],
                "t1",
              );
        },
      ],
    ]);
    const result = await runCli(
      [
        "question",
        "wait",
        "3",
        "42",
        "-p",
        "todou",
        "--interval",
        "3600",
        "--timeout",
        "300",
        "--json",
      ],
      { fetchImpl, env: loggedInEnv(), clock },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).comment_id).toBe(42);
    // An hour of --interval is what a poll would have charged for this.
    expect(clock.elapsed()).toBe(0);
    expect(drains).toBe(2);
  });
});

describe("watcher declaration on the feed (T-540)", () => {
  const eventsCalls = (calls: { url: string; init: RequestInit }[]) =>
    calls.filter(
      (c) => new URL(c.url, "http://stub.test").pathname === "/api/events",
    );
  const paramsOf = (call: { url: string } | undefined) =>
    new URL(call?.url ?? "", "http://stub.test").searchParams;
  const sessionsSent = (calls: { url: string; init: RequestInit }[]) =>
    eventsCalls(calls).map(
      (c) =>
        JSON.parse(
          (c.init.headers as Record<string, string>)["x-todou-agent-context"] ??
            "{}",
        ).session_id,
    );

  const open = async (
    over: Partial<Parameters<typeof openChangeNudges>[0]>,
    events: () => unknown = () => sseStub().reply(),
  ) => {
    const { fetchImpl, calls } = fakeFetch([["GET", "/api/events", events]]);
    const nudges = await openChangeNudges({
      client: new TodouClient({ baseUrl: "", token: "t", fetch: fetchImpl }),
      projects: new Set(["todou"]),
      intervalSec: 2,
      clock: virtualClock(),
      random: () => 0,
      ...over,
    });
    return { nudges, calls };
  };

  it.each([
    [
      "a project watch",
      { projects: new Set(["todou", "ops"]) },
      "project:todou,project:ops",
    ],
    ["an issue watch", { issue: 540 }, "issue:todou/540"],
    ["an all-projects watch", { projects: null }, "all"],
  ] as const)("declares %s", async (_name, over, watch) => {
    const { nudges, calls } = await open({
      ...over,
      declare: { kind: "spec_wait" },
    });
    const params = paramsOf(eventsCalls(calls)[0]);
    expect(params.get("watch")).toBe(watch);
    expect(params.get("watch_kind")).toBe("spec_wait");
    expect(params.get("watch_ttl")).toBe("90");
    nudges.close();
  });

  it("declares nothing without `declare`", async () => {
    const { nudges, calls } = await open({});
    expect(eventsCalls(calls)[0]?.url).toBe("/api/events");
    expect(paramsOf(eventsCalls(calls)[0]).get("watch_ttl")).toBeNull();
    nudges.close();
  });

  it("opens each stream with the context asked for at that moment", async () => {
    let session = "s-one";
    const { nudges, calls } = await open({
      context: async () => ({ agent: "claude-code", session_id: session }),
    });
    expect(sessionsSent(calls)).toEqual(["s-one"]);
    await nudges.wait(1_000);
    expect(sessionsSent(calls)).toEqual(["s-one"]);
    // The harness rotated: the open stream is closed and replaced at once.
    session = "s-two";
    await nudges.wait(1_000);
    expect(sessionsSent(calls)).toEqual(["s-one", "s-two"]);
    expect(eventsCalls(calls)[0]?.init.signal?.aborted).toBe(true);
    nudges.close();
  });

  it("falls back to an undeclared stream on 400 invalid_watch, not to polling", async () => {
    const sse = sseStub();
    let attempts = 0;
    const { nudges, calls } = await open({ declare: { kind: "watch" } }, () =>
      ++attempts === 1
        ? {
            __status: 400,
            body: { error: { code: "invalid_watch", message: "bad" } },
          }
        : sse.reply(),
    );
    const sent = eventsCalls(calls);
    expect(sent).toHaveLength(2);
    expect(paramsOf(sent[0]).get("watch")).toBe("project:todou");
    expect(sent[1]?.url).toBe("/api/events");
    expect(sse.opens()).toBe(1);
    nudges.close();
  });

  const watchRun = async (extra: string[]) => {
    const clock = virtualClock();
    const sse = sseStub();
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      ["GET", "/api/events", () => sse.reply()],
      ["GET", "/api/projects/todou/activity", page([], null)],
    ]);
    const result = await runCli(
      [
        "watch",
        "-p",
        "todou",
        "--since",
        "a0",
        "--timeout",
        "5",
        "--json",
        ...extra,
      ],
      {
        fetchImpl,
        clock,
        env: {
          ...loggedInEnv(),
          CLAUDECODE: "1",
          CLAUDE_CODE_SESSION_ID: "session-sentinel",
        },
      },
    );
    expect(result.exitCode).toBe(3);
    return { params: paramsOf(eventsCalls(calls)[0]), calls };
  };

  it("`watch` declares its projects, with its session", async () => {
    const { params, calls } = await watchRun([]);
    expect(params.get("watch")).toBe("project:todou");
    expect(params.get("watch_kind")).toBe("watch");
    expect(params.get("watch_ttl")).toBe("90");
    expect(sessionsSent(calls)).toEqual(["session-sentinel"]);
  });

  it("`watch --invisible` declares nothing", async () => {
    const { params } = await watchRun(["--invisible"]);
    expect(params.get("watch")).toBeNull();
    expect(params.get("watch_kind")).toBeNull();
    expect(params.get("watch_ttl")).toBeNull();
  });
});

describe("renewing the watcher lease (T-992)", () => {
  const lease = {
    id: "L1",
    ttl_seconds: 90,
    expires_at: "2026-08-11T12:01:30.000Z",
  };
  const renewed = { ...lease, expires_at: "2026-08-11T12:02:00.000Z" };

  const leased = async (
    over: {
      hello?: unknown;
      reply?: () => unknown;
      events?: (sse: SseStub) => () => unknown;
    } = {},
  ) => {
    const clock = virtualClock();
    const sse = sseStub({ hello: over.hello ?? { lease } });
    /** `clock.elapsed()` at each renewal. */
    const renewals: number[] = [];
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/events", over.events?.(sse) ?? (() => sse.reply())],
      [
        "PUT",
        "/api/events/leases/L1",
        () => {
          renewals.push(clock.elapsed());
          return (over.reply ?? (() => renewed))();
        },
      ],
    ]);
    const nudges = await openChangeNudges({
      client: new TodouClient({
        baseUrl: "http://stub.test",
        token: "todou_pat_test",
        fetch: fetchImpl,
      }),
      projects: new Set(["todou"]),
      intervalSec: 2,
      clock,
      random: () => 0,
      declare: { kind: "watch" },
    });
    return { nudges, clock, sse, renewals };
  };

  it("renews every 30 s inside one wait, without ending it early", async () => {
    const { nudges, clock, sse, renewals } = await leased();
    await nudges.wait(75_000);
    expect(renewals).toEqual([30_000, 60_000]);
    expect(clock.elapsed()).toBe(75_000);
    expect(sse.opens()).toBe(1);
    nudges.close();
  });

  it("does not renew before 30 s", async () => {
    const { nudges, clock, renewals } = await leased();
    await nudges.wait(29_000);
    expect(renewals).toEqual([]);
    expect(clock.elapsed()).toBe(29_000);
    nudges.close();
  });

  it("treats a 404 as a dead stream: returns, then reopens at once", async () => {
    const { nudges, clock, sse, renewals } = await leased({
      reply: () => ({
        __status: 404,
        body: {
          error: { code: "not_found", message: "watch lease not found" },
        },
      }),
    });
    await nudges.wait(75_000);
    expect(renewals).toEqual([30_000]);
    expect(clock.elapsed()).toBe(30_000);
    expect(sse.opens()).toBe(1);
    await nudges.wait(1_000);
    expect(sse.opens()).toBe(2);
    nudges.close();
  });

  it("keeps the stream through a failed renewal and tries again 30 s on", async () => {
    const { nudges, clock, sse, renewals } = await leased({
      reply: () => ({
        __status: 500,
        body: { error: { code: "internal", message: "boom" } },
      }),
    });
    await nudges.wait(75_000);
    expect(renewals).toEqual([30_000, 60_000]);
    expect(clock.elapsed()).toBe(75_000);
    expect(sse.opens()).toBe(1);
    nudges.close();
  });

  it("returns at once for a change that lands while a renewal is out", async () => {
    let sse: SseStub | null = null;
    const { nudges, clock, renewals } = await leased({
      events: (stub) => {
        sse = stub;
        return () => stub.reply();
      },
      reply: () => {
        sse?.push("change", change("todou"));
        return renewed;
      },
    });
    await nudges.wait(75_000);
    expect(renewals).toEqual([30_000]);
    expect(clock.elapsed()).toBe(30_000);
    nudges.close();
  });

  it("renews nothing when hello holds no lease", async () => {
    const { nudges, clock, renewals } = await leased({ hello: {} });
    await nudges.wait(75_000);
    expect(renewals).toEqual([]);
    expect(clock.elapsed()).toBe(75_000);
    nudges.close();
  });

  it("drops the old stream's lease when a reopened one announces none", async () => {
    const { nudges, clock, sse, renewals } = await leased();
    await nudges.wait(35_000);
    expect(renewals).toEqual([30_000]);
    sse.setHello({});
    sse.drop();
    while (sse.opens() < 2) await nudges.wait(75_000);
    const reopened = clock.elapsed();
    await nudges.wait(75_000);
    expect(clock.elapsed()).toBe(reopened + 75_000);
    expect(renewals).toEqual([30_000]);
    nudges.close();
  });

  it("follows a lease announced after the wait went to sleep", async () => {
    // The server sends headers before it writes `hello`, so the open can
    // resolve with the lease still on its way.
    const encoder = new TextEncoder();
    let feed: ReadableStreamDefaultController<Uint8Array> | null = null;
    const { nudges, clock, renewals } = await leased({
      events: () => () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: (c) => {
              feed = c;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const sleep = clock.sleep;
    let late = true;
    clock.sleep = (ms, signal) => {
      const slept = sleep(ms, signal);
      if (late) {
        late = false;
        feed?.enqueue(
          encoder.encode(
            `event: hello\ndata: ${JSON.stringify({ lease })}\n\n`,
          ),
        );
      }
      return slept;
    };
    await nudges.wait(75_000);
    expect(renewals).toEqual([30_000, 60_000]);
    expect(clock.elapsed()).toBe(75_000);
    nudges.close();
  });
});
