import type { MemberRole } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WatcherRegistry } from "../src/events/watchers.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { agent, openFeed, until } from "./watchers-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Who = Record<string, string>;
type Ref = { login: string; guest?: unknown };

/** Every user reference anywhere in a response, found by its own keys. */
function refsIn(value: unknown): Ref[] {
  if (value === null || typeof value !== "object") return [];
  const nested = Object.values(value).flatMap(refsIn);
  return "login" in value && "avatar_url" in value
    ? [value as Ref, ...nested]
    : nested;
}

/** login → what `guest` said there; an account said to be both fails here. */
function marksIn(value: unknown): Record<string, unknown> {
  const marks: Record<string, unknown> = {};
  for (const ref of refsIn(value)) {
    const mark = "guest" in ref ? ref.guest : "no key";
    if (ref.login in marks) expect(mark, ref.login).toBe(marks[ref.login]);
    marks[ref.login] = mark;
  }
  return marks;
}

/**
 * T-1024. `newcomer` and the agent they own write into P as writers and are
 * then made guests, so that every read below carries text by a guest, even
 * where a guest could not have written it. `alice` writes the same things and
 * stays a writer.
 */
describe.each(["shared", "dedicated"] as const)("guest mark (%s)", (mode) => {
  let t: TestApp;
  let cookie: string;
  let newcomer: Awaited<ReturnType<typeof addUserWithToken>>;
  let bot: Awaited<ReturnType<typeof addUserWithToken>>;
  let alice: Awaited<ReturnType<typeof addUserWithToken>>;
  const P = "mark";
  const Q = "other";
  /** Where only the admin has a seat. */
  const R = "empty";
  const admin = (): Who => ({ cookie });

  const send = (method: string, path: string, who: Who, body?: unknown) =>
    t.app.request(`/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...who },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const read = async (path: string, who: Who = admin()) => {
    const res = await send("GET", path, who);
    expect(res.status, path).toBe(200);
    return json(res);
  };
  const write = async (
    method: string,
    path: string,
    who: Who,
    body?: unknown,
  ) => {
    const res = await send(method, path, who, body);
    expect(res.status, `${method} ${path}`).toBeLessThan(300);
    return res.status === 204 ? null : json(res);
  };
  const seat = (slug: string, userId: number, role: MemberRole) =>
    write("PUT", `/projects/${slug}/members/${userId}`, admin(), { role });

  /** One of everything a card can hold, by `who`. */
  async function fill(who: Who, name: string) {
    const card = (
      await write("POST", `/projects/${P}/issues`, who, {
        title: `card of ${name}`,
        body: "first",
      })
    ).number as number;
    const at = `/projects/${P}/issues/${card}`;
    const { id: comment } = await write("POST", `${at}/comments`, who, {
      body: "needle",
    });
    await write("PATCH", `${at}/comments/${comment}`, who, {
      body: "needle 2",
    });
    await write("PATCH", at, who, { body: "second" });
    await write("PATCH", `${at}/metadata`, who, {
      entries: [{ namespace: "orch", key: "phase", value: "spec" }],
    });
    const ask = () =>
      write("POST", `${at}/comments`, who, {
        body: "asking",
        component: {
          type: "questions",
          questions: [
            {
              key: "ship",
              question: "Ship it?",
              options: [{ label: "Yes" }, { label: "No" }],
            },
          ],
        },
      });
    await write("POST", `${at}/comments/${(await ask()).id}/answers`, who, {
      answers: [{ key: "ship", selected: [0] }],
    });
    await write(
      "POST",
      `${at}/comments/${(await ask()).id}/questions/withdraw`,
      who,
      { reason: "moot" },
    );
    await write("POST", `${at}/spec/push`, who, {
      files: [{ path: "design.md", body: "# v1\nline" }],
    });
    const review = await write("POST", `${at}/spec/reviews`, who, {
      version: 1,
      verdict: "comment",
      comments: [
        {
          anchor: { version: 1, path: "design.md", line_start: 1, line_end: 1 },
          body: "why",
        },
      ],
    });
    await write("POST", `${at}/spec/comments/resolve`, who, {
      comment_ids: review.comment_ids,
    });
    await write("POST", `${at}/spec/withdraw`, who, { version: 1 });
    const files = [];
    for (const file of ["kept.txt", "gone.txt"]) {
      const form = new FormData();
      form.set("file", new File(["bytes"], file));
      form.set("issue_number", String(card));
      const res = await t.app.request(`/api/projects/${P}/attachments`, {
        method: "POST",
        headers: who,
        body: form,
      });
      expect(res.status).toBe(201);
      files.push((await json(res)).id as number);
    }
    await write("DELETE", `/projects/${P}/attachments/${files[1]}`, who);
    return { card, comment, attachment: files[0] as number };
  }

  let theirs: Awaited<ReturnType<typeof fill>>;
  let bots: Awaited<ReturnType<typeof fill>>;
  let alices: Awaited<ReturnType<typeof fill>>;

  beforeAll(async () => {
    t = await makeTestApp(mode);
    cookie = await t.login();
    for (const slug of [P, Q, R]) {
      await write("POST", "/projects", admin(), { slug, name: slug });
    }
    newcomer = await addUserWithToken(t.ctx, "newcomer");
    bot = await addUserWithToken(t.ctx, "bot-one", {
      kind: "machine",
      ownerId: newcomer.user.id,
    });
    alice = await addUserWithToken(t.ctx, "alice");
    for (const slug of [P, Q]) {
      for (const who of [newcomer, bot, alice]) {
        await seat(slug, who.user.id, "writer");
      }
    }
    // Mints alice's read frontier; what is written before it counts as read.
    await read("/me/inbox", alice.headers);
    await new Promise((resolve) => setTimeout(resolve, 5));
    theirs = await fill(newcomer.headers, "newcomer");
    bots = await fill(bot.headers, "bot-one");
    alices = await fill(alice.headers, "alice");
    await write("POST", `/projects/${Q}/issues`, newcomer.headers, {
      title: "in the other project",
      body: "@alice",
    });
    await write(
      "POST",
      `/projects/${P}/issues/${theirs.card}/comments`,
      newcomer.headers,
      { body: "@alice" },
    );
    const uninvited = await addUserWithToken(t.ctx, "bot-two", {
      kind: "machine",
      ownerId: alice.user.id,
    });
    await write(
      "PUT",
      `/projects/${P}/access-denials/${uninvited.user.id}`,
      newcomer.headers,
    );
    // Brings the agent down with its owner.
    await seat(P, newcomer.user.id, "guest");
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  it("marks a guest, and the agent a guest owns, on every read of a card", async () => {
    for (const [holder, login, mark] of [
      [theirs, "newcomer", true],
      [bots, "bot-one", true],
      [alices, "alice", "no key"],
    ] as const) {
      const at = `/projects/${P}/issues/${holder.card}`;
      for (const path of [
        at,
        `${at}/timeline?limit=100`,
        `${at}/comments/${holder.comment}`,
        `${at}/comments/${holder.comment}/revisions`,
        `/projects/${P}/comments/${holder.comment}`,
        `${at}/revisions`,
        `${at}/questions`,
        `${at}/spec`,
        `${at}/spec/comments`,
        `${at}/metadata?namespace=orch`,
        `/projects/${P}/attachments?issue_number=${holder.card}`,
        `/projects/${P}/attachments/deleted?issue_number=${holder.card}`,
        `/projects/${P}/attachments/${holder.attachment}`,
      ]) {
        expect(marksIn(await read(path)), path).toEqual({ [login]: mark });
      }
    }
  });

  it("marks them in every list that mixes members", async () => {
    for (const path of [
      `/projects/${P}/issues`,
      `/projects/${P}/issues?metadata=orch`,
      `/projects/${P}/activity?limit=100`,
      `/projects/${P}/search?q=needle`,
      `/projects/${P}/search?q=card`,
    ]) {
      expect(marksIn(await read(path)), path).toEqual({
        newcomer: true,
        "bot-one": true,
        alice: "no key",
      });
    }
    expect(marksIn(await read(`/projects/${P}/members`))).toMatchObject({
      newcomer: true,
      "bot-one": true,
      alice: "no key",
    });
  });

  it("marks who a move leaves behind, by their seat in the source", async () => {
    const { number } = await write(
      "POST",
      `/projects/${P}/issues`,
      alice.headers,
      { title: "leaving", assignee_ids: [newcomer.user.id, alice.user.id] },
    );
    const preview = await write(
      "POST",
      `/projects/${P}/issues/${number}/move`,
      admin(),
      { to_project: R, dry_run: true },
    );
    expect(marksIn(preview)).toEqual({ newcomer: true, alice: "no key" });
  });

  it("marks who denied an agent access", async () => {
    expect(marksIn(await read(`/projects/${P}/access-denials`))).toEqual({
      "bot-two": "no key",
      newcomer: true,
    });
  });

  it("marks who watches a project", async () => {
    t.ctx.watchers.dispose();
    t.ctx.watchers = new WatcherRegistry(t.ctx.bus, { lingerMs: 0 });
    const feed = await openFeed(
      t,
      `/api/events?watch=issue:${P}/${theirs.card}`,
      { ...newcomer.headers, ...agent("s-card") },
    );
    expect(marksIn(await read(`/projects/${P}/watchers`))).toEqual({
      newcomer: true,
    });
    feed.abort();
    await until(async () => t.ctx.watchers.size() === 0);
  });

  it("answers per project where one page spans several", async () => {
    const spread = (items: { project: string }[], slug: string) =>
      marksIn(items.filter((item) => item.project === slug));
    const activity = await read(
      `/activity?projects=${P},${Q}&limit=100`,
      admin(),
    );
    expect(spread(activity.items, P)).toMatchObject({ newcomer: true });
    expect(spread(activity.items, Q)).toMatchObject({ newcomer: "no key" });

    const inbox = await read("/me/inbox?limit=100", alice.headers);
    const cards = (slug: string) =>
      marksIn(
        inbox.items.filter(
          (item: { project: { slug: string } }) => item.project.slug === slug,
        ),
      );
    expect(cards(P)).toMatchObject({ newcomer: true });
    expect(cards(Q)).toMatchObject({ newcomer: "no key" });

    const opened = await read("/users/newcomer/issues");
    const bySlug = (slug: string) =>
      marksIn(
        opened.items.filter(
          (item: { project: { slug: string } }) => item.project.slug === slug,
        ),
      );
    expect(bySlug(P)).toMatchObject({ newcomer: true });
    expect(bySlug(Q)).toMatchObject({ newcomer: "no key" });
  });

  it("tells a guest about themself on their own card", async () => {
    const at = `/projects/${P}/issues/${theirs.card}`;
    for (const path of [at, `${at}/timeline?limit=100`]) {
      expect(marksIn(await read(path, newcomer.headers)), path).toEqual({
        newcomer: true,
      });
    }
  });

  it("leaves the key off what no project has a say in", async () => {
    expect(marksIn(await read("/users/newcomer"))).toEqual({
      newcomer: "no key",
    });
    expect(marksIn(await read("/me", newcomer.headers))).toEqual({
      newcomer: "no key",
    });
  });

  // Last: it changes the seats every case above reads.
  it("follows the role an account holds now", async () => {
    const card = `/projects/${P}/issues/${theirs.card}`;
    await seat(P, newcomer.user.id, "reporter");
    expect(marksIn(await read(card))).toEqual({ newcomer: "no key" });
    expect(marksIn(await read(`${card}/timeline`))).toEqual({
      newcomer: "no key",
    });
    await write(
      "DELETE",
      `/projects/${P}/members/${newcomer.user.id}`,
      admin(),
    );
    expect(marksIn(await read(card))).toEqual({ newcomer: "no key" });
  });
});
