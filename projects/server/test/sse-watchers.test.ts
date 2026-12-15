import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WatcherRegistry } from "../src/events/watchers.ts";
import { parseWatchParam, parseWatchTtl } from "../src/routes/sse.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { agent, fakeClock, openFeed, until } from "./watchers-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

describe("parseWatchParam (T-540)", () => {
  it("accepts every form", () => {
    expect(parseWatchParam("all")).toEqual({ all: true });
    expect(parseWatchParam("project:todou,project:7,issue:todou/540")).toEqual({
      all: false,
      projects: ["todou", "7"],
      issues: [["todou", 540]],
    });
  });

  it.each([
    ["all mixed with others", "all,project:todou"],
    ["an empty entry", "project:todou,"],
    ["an empty value", ""],
    ["a non-numeric number", "issue:todou/abc"],
    ["a zero number", "issue:todou/0"],
    ["a missing number", "issue:todou"],
    ["an unknown kind", "label:todou"],
    ["a malformed slug", "project:Not A Slug"],
  ])("rejects %s", (_name, raw) => {
    expect(() => parseWatchParam(raw)).toThrow(
      expect.objectContaining({ status: 400, code: "invalid_watch" }),
    );
  });

  it("rejects more than 50 entries", () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `issue:todou/${i + 1}`);
    expect(() => parseWatchParam(fifty.join(","))).not.toThrow();
    expect(() =>
      parseWatchParam([...fifty, "project:todou"].join(",")),
    ).toThrow(expect.objectContaining({ code: "invalid_watch" }));
  });
});

describe("/api/events watch declaration (T-540)", () => {
  let t: TestApp;
  let cookie: string;
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    for (const slug of ["seen", "hidden", "marker"]) {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name: slug }),
      });
      expect(res.status).toBe(201);
    }
    const res = await t.app.request("/api/projects/seen/issues", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "watched" }),
    });
    expect(res.status).toBe(201);
    // No linger: a dropped connection should vanish as soon as it is released.
    t.ctx.watchers = new WatcherRegistry(t.ctx.bus, { lingerMs: 0 });
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  const watchers = async (slug: string) => {
    const res = await t.app.request(`/api/projects/${slug}/watchers`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    return json(res);
  };

  it("lists a declaring connection with agent context, and drops it on disconnect", async () => {
    const feed = await openFeed(t, "/api/events?watch=issue:seen/1", {
      cookie,
      ...agent("s-listed"),
    });
    const body = await watchers("seen");
    expect(body.project).toEqual([]);
    expect(body.issues["1"]).toHaveLength(1);
    expect(body.issues["1"][0]).toMatchObject({
      agent_context: { agent: "claude-code", session_id: "s-listed" },
      kind: "watch",
      scope: "issue",
      user: { login: "user" },
    });
    feed.abort();
    await until(async () => (await watchers("seen")).issues["1"] === undefined);
  });

  it("records the declared kind", async () => {
    const feed = await openFeed(
      t,
      "/api/events?watch=issue:seen/1&watch_kind=spec_wait",
      { cookie, ...agent("s-kind") },
    );
    expect((await watchers("seen")).issues["1"][0].kind).toBe("spec_wait");
    feed.abort();
    await until(async () => t.ctx.watchers.size() === 0);
  });

  it("does not list a connection without agent context or without watch", async () => {
    const bare = await openFeed(t, "/api/events?watch=project:seen", {
      cookie,
    });
    const undeclared = await openFeed(t, "/api/events", {
      cookie,
      ...agent("s-undeclared"),
    });
    expect(t.ctx.watchers.size()).toBe(0);
    expect((await watchers("seen")).project).toEqual([]);
    bare.abort();
    undeclared.abort();
  });

  it("refuses a malformed declaration with 400 invalid_watch", async () => {
    for (const query of [
      "watch=all,project:seen",
      "watch=all&watch_kind=nope",
      // A mark is set by `PUT …/watch`; no connection may claim to be one.
      "watch=issue:seen/1&watch_kind=marked",
    ]) {
      const res = await t.app.request(`/api/events?${query}`, {
        headers: { cookie, ...agent("s-bad") },
      });
      expect(res.status).toBe(400);
      expect((await json(res)).error.code).toBe("invalid_watch");
    }
  });

  it("drops a project the caller cannot read and never leaks its watchers event", async () => {
    const bot = await addUserWithToken(t.ctx, "newcomer");
    const res = await t.app.request(
      `/api/projects/seen/members/${bot.user.id}`,
      {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({ role: "reader" }),
      },
    );
    expect(res.status).toBe(204);

    const botFeed = await openFeed(t, "/api/events?presence=1", bot.headers);

    const declaring = await openFeed(
      t,
      "/api/events?watch=project:hidden,project:seen",
      { ...bot.headers, ...agent("s-bot") },
    );
    expect((await watchers("hidden")).project).toEqual([]);
    expect((await watchers("seen")).project).toHaveLength(1);
    // The admin declares on a project the bot cannot read: its event must
    // not reach the bot, so the next frame the bot sees is about `seen`.
    const admin = await openFeed(t, "/api/events?watch=project:hidden", {
      cookie,
      ...agent("s-admin"),
    });
    expect((await watchers("hidden")).project).toHaveLength(1);
    const first = await botFeed.nextChange();
    expect(first).toMatchObject({ entity: "watchers", project: "seen" });
    declaring.abort();
    const second = await botFeed.nextChange();
    expect(second).toMatchObject({ entity: "watchers", project: "seen" });
    admin.abort();
    botFeed.abort();
    await until(async () => t.ctx.watchers.size() === 0);
  });

  it("sends watchers events only to presence=1 connections", async () => {
    const plain = await openFeed(t, "/api/events", { cookie });
    const presence = await openFeed(t, "/api/events?presence=1", { cookie });
    const declaring = await openFeed(t, "/api/events?watch=issue:seen/1", {
      cookie,
      ...agent("s-presence"),
    });
    expect(await presence.nextChange()).toEqual({
      entity: "watchers",
      action: "updated",
      id: expect.any(Number),
      issue_number: 1,
      project: "seen",
    });
    // A marker the plain feed does receive: if the watchers event had
    // leaked, it would arrive first.
    const marker = await t.app.request("/api/projects/marker", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ name: "Marker" }),
    });
    expect(marker.status).toBe(200);
    expect(await plain.nextChange()).toMatchObject({
      entity: "project",
      project: "marker",
    });
    declaring.abort();
    plain.abort();
    presence.abort();
    await until(async () => t.ctx.watchers.size() === 0);
  });

  it("lists an all-projects watcher under every project its account reads", async () => {
    const feed = await openFeed(t, "/api/events?watch=all", {
      cookie,
      ...agent("s-all"),
    });
    for (const slug of ["seen", "hidden", "marker"]) {
      const body = await watchers(slug);
      expect(body.project.map((w: { scope: string }) => w.scope)).toEqual([
        "all_projects",
      ]);
    }
    feed.abort();
    await until(async () => t.ctx.watchers.size() === 0);
  });
});

describe("parseWatchTtl (T-992)", () => {
  it.each(["10", "60", "3600"])("accepts %s", (raw) => {
    expect(parseWatchTtl(raw)).toBe(Number(raw));
  });

  it.each(["9", "3601", "0", "060", "1.5", "1e2", "", "abc"])(
    "rejects %j",
    (raw) => {
      expect(() => parseWatchTtl(raw)).toThrow(
        expect.objectContaining({ status: 400, code: "invalid_watch" }),
      );
    },
  );
});

describe("/api/events watch_ttl lease (T-992)", () => {
  let t: TestApp;
  let cookie: string;
  let time: ReturnType<typeof fakeClock>;

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "seen", name: "seen" }),
    });
    expect(res.status).toBe(201);
  });

  beforeEach(() => {
    t.ctx.watchers.dispose();
    time = fakeClock();
    // No linger, so a release shows on the next `advance(0)`.
    t.ctx.watchers = new WatcherRegistry(t.ctx.bus, {
      lingerMs: 0,
      clock: time.clock,
    });
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  const listed = async () => {
    const res = await t.app.request("/api/projects/seen/watchers", {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    return (await json(res)).project as Array<{ since: string }>;
  };
  const renew = (id: string, headers: Record<string, string> = { cookie }) =>
    t.app.request(`/api/events/leases/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers,
    });
  const leaseOf = (feed: { hello: string }) =>
    JSON.parse(feed.hello).lease as {
      id: string;
      ttl_seconds: number;
      expires_at: string;
    };
  /**
   * In process, a stream the server ends is over within microtasks, so a
   * short wait is enough to call it still open.
   */
  const fate = (feed: { ended(): Promise<void> }, ms: number) =>
    Promise.race([
      feed.ended().then(() => "ended"),
      delay(ms).then(() => "open"),
    ]);
  const goneFromList = () =>
    until(async () => {
      time.advance(0);
      return (await listed()).length === 0;
    });

  it("refuses a malformed watch_ttl next to watch, and ignores it without", async () => {
    const res = await t.app.request(
      "/api/events?watch=project:seen&watch_ttl=9",
      { headers: { cookie, ...agent("s-bad-ttl") } },
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe("invalid_watch");

    const bare = await openFeed(t, "/api/events?watch_ttl=9", { cookie });
    expect(bare.hello).toBe("{}");
    bare.abort();
  });

  it("keeps hello at {} without watch_ttl", async () => {
    const declared = await openFeed(t, "/api/events?watch=project:seen", {
      cookie,
      ...agent("s-plain"),
    });
    const undeclared = await openFeed(t, "/api/events", { cookie });
    expect(declared.hello).toBe("{}");
    expect(undeclared.hello).toBe("{}");
    declared.abort();
    undeclared.abort();
  });

  it("announces the lease in hello and lists the connection", async () => {
    const feed = await openFeed(
      t,
      "/api/events?watch=project:seen&watch_ttl=30",
      { cookie, ...agent("s-hello") },
    );
    const lease = leaseOf(feed);
    expect(lease.id).toEqual(expect.any(String));
    expect(lease.id).not.toBe("");
    expect(lease.ttl_seconds).toBe(30);
    expect(lease.expires_at).toBe(
      new Date(time.clock.now() + 30_000).toISOString(),
    );
    expect(await listed()).toHaveLength(1);
    feed.abort();
  });

  it("stays open while renewed, and closes once the renewed lease runs out", async () => {
    const feed = await openFeed(
      t,
      "/api/events?watch=project:seen&watch_ttl=30",
      { cookie, ...agent("s-renewed") },
    );
    const { id } = leaseOf(feed);
    const since = (await listed())[0]?.since;
    time.advance(29_000);
    const res = await renew(id);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      id,
      ttl_seconds: 30,
      expires_at: new Date(time.clock.now() + 30_000).toISOString(),
    });

    time.advance(29_000);
    expect(await fate(feed, 50)).toBe("open");
    expect((await listed()).map((w) => w.since)).toEqual([since]);

    time.advance(1_000);
    expect(await fate(feed, 2000)).toBe("ended");
    await goneFromList();
    expect((await renew(id)).status).toBe(404);
  });

  it("refuses another account's renewal and lapses on the original schedule", async () => {
    const other = await addUserWithToken(t.ctx, "newcomer");
    const feed = await openFeed(
      t,
      "/api/events?watch=project:seen&watch_ttl=30",
      { cookie, ...agent("s-theirs") },
    );
    const { id } = leaseOf(feed);
    time.advance(29_000);
    const res = await renew(id, other.headers);
    expect(res.status).toBe(404);
    expect((await json(res)).error.code).toBe("not_found");
    time.advance(1_000);
    expect(await fate(feed, 2000)).toBe("ended");
    await goneFromList();
  });

  it("forgets the lease once the client goes", async () => {
    const feed = await openFeed(
      t,
      "/api/events?watch=project:seen&watch_ttl=30",
      { cookie, ...agent("s-gone") },
    );
    const { id } = leaseOf(feed);
    expect((await renew(id)).status).toBe(200);
    feed.abort();
    await until(async () => (await renew(id)).status === 404);
    await goneFromList();
  });

  it("keeps a twin's listing when the leased twin lapses", async () => {
    const leased = await openFeed(
      t,
      "/api/events?watch=project:seen&watch_ttl=10",
      { cookie, ...agent("s-twin") },
    );
    const plain = await openFeed(t, "/api/events?watch=project:seen", {
      cookie,
      ...agent("s-twin"),
    });
    const before = await listed();
    expect(before).toHaveLength(1);
    time.advance(10_000);
    expect(await fate(leased, 2000)).toBe("ended");
    time.advance(0);
    expect(await fate(plain, 50)).toBe("open");
    expect(await listed()).toEqual(before);
    plain.abort();
    await goneFromList();
  });

  it("closes the socket of a real peer that stopped renewing", async () => {
    const server = serve({
      fetch: t.app.fetch,
      port: 0,
      hostname: "127.0.0.1",
    });
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    // Watched from the server's side: a paused client learns of the close
    // only once it reads again, and releasing the server's socket is the
    // claim here.
    const accepted = once(server, "connection") as Promise<[Socket]>;
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    const [serverSide] = await accepted;
    const closed = once(serverSide, "close");
    const context = agent("s-socket");
    socket.write(
      "GET /api/events?watch=project:seen&watch_ttl=10 HTTP/1.1\r\n" +
        "Host: todou.test\r\n" +
        `Cookie: ${cookie}\r\n` +
        Object.entries(context)
          .map(([name, value]) => `${name}: ${value}\r\n`)
          .join("") +
        "\r\n",
    );
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      received += chunk;
    });
    while (!received.includes("event: hello")) await once(socket, "data");
    socket.pause();
    expect(received).toContain('"lease"');
    expect(await listed()).toHaveLength(1);

    time.advance(10_000);
    const outcome = await Promise.race([
      closed.then(() => "closed"),
      delay(5000).then(() => "open"),
    ]);
    socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    expect(outcome).toBe("closed");
    await goneFromList();
  });
});
