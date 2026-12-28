import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
type Json = any;

/** Positions carry microseconds, but the ones JavaScript mints only
 *  milliseconds: keep what a test orders further apart than that. */
const settle = () => new Promise((r) => setTimeout(r, 5));

describe.each(PLACEMENTS)("a group's unread, T-1140 (%s)", (placement) => {
  let t: TestApp;
  let alice: Record<string, string>;
  let bob: Awaited<ReturnType<typeof addUserWithToken>>;
  let slug: string;
  let status: Record<string, number>;
  let project = 0;
  const suffix = placement.replaceAll(/[^a-z]/g, "");

  async function call(
    who: Record<string, string>,
    method: string,
    path: string,
    body?: unknown,
    expected = 200,
  ): Promise<Json> {
    const res = await t.app.request(`/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...who },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    expect([res.status, text]).toEqual([expected, text]);
    return text === "" ? null : JSON.parse(text);
  }

  beforeAll(async () => {
    t = await makeTestApp(placement);
    alice = { cookie: await t.login() };
    bob = await addUserWithToken(t.ctx, `bob-${suffix}`);
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  /** A project of its own, in which Alice has begun to read. */
  async function fresh() {
    project += 1;
    slug = `groups-${suffix}-${project}`;
    await call(alice, "POST", "/projects", { slug, name: slug }, 201);
    await call(
      alice,
      "PUT",
      `/projects/${slug}/members/${bob.user.id}`,
      { role: "writer" },
      204,
    );
    const statuses: { id: number; name: string }[] = await call(
      alice,
      "GET",
      `/projects/${slug}/statuses`,
    );
    status = Object.fromEntries(statuses.map((s) => [s.name, s.id]));
    await call(alice, "GET", `/projects/${slug}/issues`);
    await settle();
  }

  const open = async (name: string, over: object = {}) =>
    (
      await call(
        alice,
        "POST",
        `/projects/${slug}/issues`,
        { title: "A card", status_id: status[name], ...over },
        201,
      )
    ).number as number;

  async function say(number: number, times = 1) {
    for (let i = 0; i < times; i++) {
      await call(
        bob.headers,
        "POST",
        `/projects/${slug}/issues/${number}/comments`,
        { body: "A word." },
        201,
      );
    }
  }
  /** Activity without a comment. */
  const rename = (number: number) =>
    call(bob.headers, "PATCH", `/projects/${slug}/issues/${number}`, {
      title: "Renamed",
    });
  const read = async (number: number) => {
    await settle();
    await call(
      alice,
      "PUT",
      `/projects/${slug}/issues/${number}/read`,
      {},
      204,
    );
    await settle();
  };

  const unread = async (query = "") =>
    (await call(alice, "GET", `/projects/${slug}/issues/unread${query}`))
      .by_status;
  const countOf = async (number: number) =>
    (await call(alice, "GET", `/projects/${slug}/issues?numbers=${number}`))
      .items[0].unread_comments;
  const sweep = async (matching: object) => {
    await settle();
    const { undo } = await call(alice, "PUT", "/me/read", {
      projects: [slug],
      matching,
    });
    await settle();
    return undo as string;
  };
  const putBack = (undo: string) =>
    call(alice, "POST", "/me/read/undo", { undo }, 204);

  it("adds up each status's unread comments, and names none that has nothing", async () => {
    await fresh();
    await say(await open("Todo"), 2);
    await say(await open("Todo"), 3);
    await rename(await open("Todo"));
    await rename(await open("Next"));
    const seen = await open("Backlog");
    await say(seen);
    await read(seen);
    expect(await unread()).toEqual({
      [status.Todo as number]: { issues: 3, comments: 5, muted: false },
      [status.Next as number]: { issues: 1, comments: 0, muted: false },
    });
  });

  it("takes the list's filters, for the totals and for the sweep", async () => {
    await fresh();
    const label = await call(
      alice,
      "POST",
      `/projects/${slug}/labels`,
      { name: "bug", color: "#ef4444" },
      201,
    );
    const both = await open("Todo", { title: "red", label_ids: [label.id] });
    const word = await open("Todo", { title: "red" });
    for (const number of [both, word]) await say(number);
    const one = { issues: 1, comments: 1, muted: false };
    expect(await unread(`?label=${label.id}&q=red`)).toEqual({
      [status.Todo as number]: one,
    });
    expect(await unread(`?status=${status.Next}`)).toEqual({});

    await sweep({ status: [status.Todo], label: [label.id], q: "red" });
    expect(await unread()).toEqual({ [status.Todo as number]: one });
    expect([await countOf(both), await countOf(word)]).toEqual([0, 1]);
  });

  it("says when all that is unread is muted", async () => {
    await fresh();
    const quiet = await open("Todo");
    await say(quiet, 2);
    await call(
      alice,
      "PUT",
      `/projects/${slug}/issues/${quiet}/mute`,
      { mode: "forever" },
      204,
    );
    const todo = String(status.Todo);
    expect((await unread())[todo]).toEqual({
      issues: 1,
      comments: 2,
      muted: true,
    });
    await say(await open("Todo"));
    expect((await unread())[todo]).toEqual({
      issues: 2,
      comments: 3,
      muted: false,
    });
  });

  it("reads all of one status, however many, and no other", async () => {
    await fresh();
    const cards = await Promise.all(
      Array.from({ length: 34 }, () => open("Todo")),
    );
    await Promise.all(cards.map((number) => say(number)));
    const other = await open("Next");
    await say(other);
    await sweep({ status: [status.Todo] });
    expect(await unread()).toEqual({
      [status.Next as number]: { issues: 1, comments: 1, muted: false },
    });
    // The project's own epoch stays: what comes next is unread again.
    await say(cards[0] as number);
    expect(await countOf(cards[0] as number)).toBe(1);
  });

  it("puts every card back where it was, opened before or not", async () => {
    await fresh();
    const [never, opened] = [await open("Todo"), await open("Todo")];
    await say(opened);
    await read(opened);
    await say(opened, 2);
    await say(never);
    const before = await unread();
    expect(before[String(status.Todo)]).toEqual({
      issues: 2,
      comments: 3,
      muted: false,
    });
    const undo = await sweep({ status: [status.Todo] });
    expect(await unread()).toEqual({});
    await putBack(undo);
    expect(await unread()).toEqual(before);
    expect([await countOf(never), await countOf(opened)]).toEqual([1, 2]);
    // Once: a second one has nothing left to put back.
    await read(never);
    await putBack(undo);
    expect(await countOf(never)).toBe(0);
  });

  it("leaves a card read since the sweep, and another status's sweep, alone", async () => {
    await fresh();
    const [a, b, next] = [
      await open("Todo"),
      await open("Todo"),
      await open("Next"),
    ];
    for (const number of [a, b, next]) await say(number);
    const undo = await sweep({ status: [status.Todo] });
    await sweep({ status: [status.Next] });
    await read(a);
    await putBack(undo);
    expect([await countOf(a), await countOf(b), await countOf(next)]).toEqual([
      0, 1, 0,
    ]);
  });

  it("answers an empty group's sweep with an undo that does nothing", async () => {
    await fresh();
    await putBack(await sweep({ status: [status.Todo] }));
    expect(await unread()).toEqual({});
  });

  describe("up to when a page was read (T-1158)", () => {
    const upTo = (up_to: string, matching: object) =>
      call(alice, "PUT", "/me/read", { projects: [slug], up_to, matching });

    it("reads what the page said, and leaves what came since", async () => {
      await fresh();
      const [a, b] = [await open("Todo"), await open("Todo")];
      for (const number of [a, b]) await say(number);
      const page = await call(alice, "GET", `/projects/${slug}/issues`);
      const totals = await call(
        alice,
        "GET",
        `/projects/${slug}/issues/unread`,
      );
      await settle();
      await say(a, 2);
      const before = await unread();

      const { undo } = await upTo(page.as_of, { numbers: [a] });
      expect([await countOf(a), await countOf(b)]).toEqual([2, 1]);
      await putBack(undo);
      expect(await unread()).toEqual(before);

      await upTo(totals.as_of, { status: [status.Todo] });
      expect([await countOf(a), await countOf(b)]).toEqual([2, 0]);
    });

    it("takes back one group and not another read up to the same moment", async () => {
      await fresh();
      const [a, b] = [await open("Todo"), await open("Next")];
      for (const number of [a, b]) await say(number);
      await settle();
      const { as_of } = await call(alice, "GET", `/projects/${slug}/issues`);
      const { undo } = await upTo(as_of, { numbers: [a] });
      await upTo(as_of, { status: [status.Next] });
      expect(await unread()).toEqual({});
      await putBack(undo);
      expect([await countOf(a), await countOf(b)]).toEqual([1, 0]);
    });

    it("makes nothing unread again that was read past it", async () => {
      await fresh();
      const [a, b] = [await open("Todo"), await open("Todo")];
      for (const number of [a, b]) await say(number);
      const { as_of } = await call(alice, "GET", `/projects/${slug}/issues`);
      await settle();
      for (const number of [a, b]) await say(number, 2);
      await settle();
      await call(alice, "PUT", "/me/read", { projects: [slug] });
      await settle();
      for (const number of [a, b]) await say(number);

      await upTo(as_of, { numbers: [a] });
      await call(
        alice,
        "PUT",
        `/projects/${slug}/issues/${b}/read`,
        { up_to: as_of },
        204,
      );
      expect([await countOf(a), await countOf(b)]).toEqual([1, 1]);
    });

    it("says no time where nothing is unread, or no card is listed", async () => {
      await fresh();
      expect(
        await call(alice, "GET", `/projects/${slug}/issues/unread`),
      ).toEqual({ by_status: {} });
      expect(await call(alice, "GET", `/projects/${slug}/issues`)).toEqual({
        items: [],
        next_cursor: null,
      });
    });
  });

  describe("a tab of the inbox (T-1177)", () => {
    const ask = (number: number) =>
      call(
        bob.headers,
        "POST",
        `/projects/${slug}/issues/${number}/comments`,
        {
          body: "Which?",
          component: {
            type: "questions",
            questions: [
              {
                question: "Which?",
                multiple: false,
                options: [{ label: "This" }, { label: "That" }],
              },
            ],
          },
        },
        201,
      );
    const inbox = (query = "") =>
      call(alice, "GET", `/me/inbox?projects=${slug}${query}`);
    /** Four cards: two with a question, one that names Alice, one with words. */
    async function four() {
      await fresh();
      const me = (await call(alice, "GET", "/me")).login;
      const cards = {
        asked: await open("Todo"),
        askedToo: await open("Next"),
        named: await open("Todo"),
        told: await open("Todo"),
      };
      await ask(cards.asked);
      await say(cards.asked);
      await ask(cards.askedToo);
      await call(
        bob.headers,
        "POST",
        `/projects/${slug}/issues/${cards.named}/comments`,
        { body: `For @${me}.` },
        201,
      );
      await say(cards.told, 3);
      await settle();
      return cards;
    }
    const counts = async (cards: Record<string, number>) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(cards).map(async ([name, number]) => [
            name,
            await countOf(number),
          ]),
        ),
      );

    it.each([
      ["questions", { asked: 0, askedToo: 0, named: 1, told: 3 }],
      ["mentions", { asked: 2, askedToo: 1, named: 0, told: 3 }],
      ["specs", { asked: 2, askedToo: 1, named: 1, told: 3 }],
      ["comments", { asked: 0, askedToo: 0, named: 0, told: 0 }],
    ])(
      "reads the cards there for %s, and puts those back",
      async (reason, left) => {
        const cards = await four();
        const before = await counts(cards);
        expect(before).toEqual({ asked: 2, askedToo: 1, named: 1, told: 3 });
        const undo = await sweep({ inbox: reason });
        expect(await counts(cards)).toEqual(left);
        await putBack(undo);
        expect(await counts(cards)).toEqual(before);
      },
    );

    it("counts by reason what a page of the inbox leaves out, and reads that too", async () => {
      const cards = await four();
      // The two that wait for an answer are sent whatever the limit (T-1193).
      const page = await inbox("&limit=1");
      expect(
        page.items.map((item: { number: number }) => item.number).sort(),
      ).toEqual([cards.asked, cards.askedToo].sort());
      expect(page.unread_comments_by_reason).toEqual({
        [slug]: { mentions: 1, comments: 7, specs: 0, questions: 3 },
      });
      // Every row is here to be counted, and the field to say that it can be.
      expect((await inbox()).unread_comments_by_reason).toEqual({});

      await say(cards.asked);
      await call(alice, "PUT", "/me/read", {
        projects: [slug],
        up_to: page.as_of[slug],
        matching: { inbox: "questions" },
      });
      // And nothing said since the page was read.
      expect(await counts(cards)).toEqual({
        asked: 1,
        askedToo: 0,
        named: 1,
        told: 3,
      });
    });

    it("goes by the reader's own inbox, and by the other filters with it", async () => {
      const cards = await four();
      await sweep({ inbox: "questions", status: [status.Next] });
      expect(await counts(cards)).toMatchObject({ asked: 2, askedToo: 0 });
      await call(
        alice,
        "PUT",
        "/me/read",
        {
          projects: [slug],
          matching: { inbox: "gossip" },
        },
        422,
      );
    });
  });

  it("asks for the one project", async () => {
    await fresh();
    const matching = { status: [status.Todo] };
    for (const body of [
      { matching },
      { matching, projects: [] },
      { matching, projects: [slug, slug] },
      { matching: { numbers: [] }, projects: [slug] },
      { matching: { state: "open" }, projects: [slug] },
    ]) {
      await call(alice, "PUT", "/me/read", body, 422);
    }
    const eve = await addUserWithToken(t.ctx, `eve-${suffix}`);
    await call(
      eve.headers,
      "PUT",
      "/me/read",
      { matching, projects: [slug] },
      404,
    );
    await call(
      eve.headers,
      "GET",
      `/projects/${slug}/issues/unread`,
      undefined,
      404,
    );
  });
});
