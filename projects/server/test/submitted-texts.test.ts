import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/driver.ts";
import { comments, issueMentions, issues } from "../src/db/project-schema.ts";
import {
  addUserWithToken,
  countStatements,
  makeTestApp,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Who = Record<string, string>;
type Person = Awaited<ReturnType<typeof addUserWithToken>>;
type Init = { method: string; body?: unknown };

/**
 * The texts sent beside a comment rather than as one (T-1281): a review's
 * summary, its annotations, the questions of a comment and the words of an
 * answer. Each names people and cards the way a comment does.
 */
describe("texts submitted beside a comment (T-1281)", () => {
  let t: TestApp;
  let db: Db;
  let admin: Who;
  let bob: Person;
  let carol: Person;
  const HERE = "texts-here";
  const THERE = "texts-there";
  const ids: Record<string, number> = {};

  const as = (who: Who, path: string, init?: Init) =>
    t.app.request(`/api${path}`, {
      method: init?.method ?? "GET",
      headers:
        init?.body === undefined
          ? who
          : { "content-type": "application/json", ...who },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const ok = async (res: Response | Promise<Response>) => {
    const got = await res;
    expect(got.status, await got.clone().text()).toBeLessThan(300);
    return got.status === 204 ? null : json(got);
  };
  const post = (path: string, body: unknown, who = admin) =>
    ok(as(who, path, { method: "POST", body }));

  const at = (number: number, slug = HERE) =>
    `/projects/${slug}/issues/${number}`;
  const createCard = async (slug = HERE, who = admin): Promise<number> =>
    (await post(`/projects/${slug}/issues`, { title: "card" }, who)).number;
  const createSpec = async (body = "one\ntwo\nthree"): Promise<number> => {
    const number = await createCard();
    await post(`${at(number)}/spec/push`, {
      files: [{ path: "design.md", body }],
    });
    return number;
  };
  const annotation = (body: string, line = 1) => ({
    anchor: {
      path: "design.md",
      version: 1,
      line_start: line,
      line_end: line,
    },
    body,
  });
  const review = (number: number, annotations: string[], body?: string) =>
    post(`${at(number)}/spec/reviews`, {
      version: 1,
      verdict: "comment",
      ...(body === undefined ? {} : { body }),
      comments: annotations.map((text) => annotation(text)),
    }) as Promise<{ summary_comment_id: number | null; comment_ids: number[] }>;
  const options = [{ label: "yes" }, { label: "no" }];
  const ask = async (
    number: number,
    questions: Array<Record<string, unknown>>,
    body = "asking",
    who = admin,
  ) =>
    post(
      `${at(number)}/comments`,
      {
        body,
        component: {
          type: "questions",
          questions: questions.map((q) => ({ options, ...q })),
        },
      },
      who,
    );
  const answer = (number: number, commentId: number, others: string[]) =>
    post(`${at(number)}/comments/${commentId}/answers`, {
      answers: others.map((other, i) => ({
        key: `q${i + 1}`,
        selected: [0],
        other,
      })),
    });
  const commentOf = (number: number, id: number) =>
    ok(as(admin, `${at(number)}/comments/${id}`));
  const editComment = (number: number, id: number, body: string) =>
    ok(
      as(admin, `${at(number)}/comments/${id}`, {
        method: "PATCH",
        body: { body },
      }),
    );

  /** Every mention on a card as [who, the comment it stands at]. */
  const called = async (number: number) => {
    const names = new Map([bob, carol].map((p) => [p.user.id, p.user.login]));
    const rows = await db
      .select({
        userId: issueMentions.userId,
        commentId: issueMentions.commentId,
      })
      .from(issueMentions)
      .innerJoin(issues, eq(issueMentions.issueId, issues.id))
      .where(
        and(
          eq(issues.projectId, ids[HERE] as number),
          eq(issues.number, number),
        ),
      )
      .orderBy(asc(issueMentions.id));
    return rows.map((row) => [names.get(row.userId), row.commentId]);
  };
  const referenced = async (number: number, slug = HERE) =>
    (
      await ok(as(admin, `${at(number, slug)}/timeline?types=referenced`))
    ).items.map(
      (item: { payload: { by_issue: number; by_comment: number } }) => [
        item.payload.by_issue,
        item.payload.by_comment,
      ],
    );
  /** What `watch --mine` hands bob of one card. */
  const heard = async (number: number) =>
    (
      await ok(
        as(
          bob.headers,
          `/projects/${HERE}/activity?scope=mentioned&limit=100&issue=${number}`,
        ),
      )
    ).items
      .filter((item: { issue_number: number }) => item.issue_number === number)
      .map((item: { type: string; id: number; event_type?: string }) =>
        item.type === "comment" ? item.id : item.event_type,
      );

  const link = (person: Person) =>
    `[@${person.user.login}](/users/${person.user.id})`;
  const card = (number: number, slug = HERE, text = `#${number}`) =>
    `[${text}](/projects/${ids[slug]}/issues/${number})`;

  beforeAll(async () => {
    t = await makeTestApp();
    admin = { cookie: await t.login() };
    for (const slug of [HERE, THERE])
      ids[slug] = (await post("/projects", { slug, name: slug })).id;
    bob = await addUserWithToken(t.ctx, "texts-bob");
    carol = await addUserWithToken(t.ctx, "texts-carol");
    for (const person of [bob, carol])
      await ok(
        as(admin, `/projects/${HERE}/members/${person.user.id}`, {
          method: "PUT",
          body: { role: "writer" },
        }),
      );
    // Mints bob's frontier: a mention older than it never counts as unread.
    await ok(as(bob.headers, "/me/inbox"));
    db = await t.ctx.router.forProject({
      id: ids[HERE] as number,
      slug: HERE,
      database_url: "",
    });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  type Written = {
    number: number;
    stored: string;
    /** The comment it is read at. */
    at: number;
    /** What bob hears of it: a comment, or an event. */
    entry: number | string;
  };
  const places: Record<string, (text: string) => Promise<Written>> = {
    "a review's summary": async (text) => {
      const number = await createSpec();
      const { summary_comment_id: id } = await review(number, [], text);
      const { body } = await commentOf(number, id as number);
      return { number, stored: body, at: id as number, entry: id as number };
    },
    "an annotation": async (text) => {
      const number = await createSpec();
      const id = (await review(number, [text])).comment_ids[0] as number;
      const { body } = await commentOf(number, id);
      return { number, stored: body, at: id, entry: id };
    },
    "the words of a /request-changes": async (text) => {
      const number = await createCard();
      await ok(
        as(carol.headers, `${at(number)}/spec/push`, {
          method: "POST",
          body: { files: [{ path: "design.md", body: "one" }] },
        }),
      );
      await post(`${at(number)}/commands`, {
        commands: [
          {
            type: "spec_review",
            verdict: "request_changes",
            version: 1,
            body: text,
          },
        ],
      });
      const { items } = await ok(
        as(admin, `${at(number)}/timeline?types=comment`),
      );
      const { id, body } = items[0];
      return { number, stored: body, at: id, entry: id };
    },
    "a question": async (text) => {
      const number = await createCard();
      const { id, component } = await ask(number, [{ question: text }]);
      const stored = component.questions[0].question;
      return { number, stored, at: id, entry: id };
    },
    "an answer": async (text) => {
      const number = await createCard();
      const { id } = await ask(number, [{ question: "which?" }]);
      const { payload } = await answer(number, id, [text]);
      const stored = payload.answers[0].other;
      return { number, stored, at: id, entry: "question_answered" };
    },
  };

  describe.each(Object.entries(places))("%s", (_, write) => {
    it("links and calls a member, in either spelling", async () => {
      for (const typed of ["@texts-bob", link(bob)]) {
        const { number, stored, at, entry } = await write(`${typed} look`);
        expect(stored).toBe(`${link(bob)} look`);
        expect(await called(number)).toEqual([["texts-bob", at]]);
        expect(await heard(number), typed).toEqual([entry]);
        const inbox = await ok(as(bob.headers, "/me/inbox"));
        expect(
          inbox.items.find((i: { number: number }) => i.number === number)
            ?.mentions_you,
          typed,
        ).toBe(true);
      }
    });

    it("links the cards it names and leaves its mark on them", async () => {
      const near = await createCard();
      const far = await createCard(THERE);
      const {
        number,
        stored,
        at: place,
      } = await write(`after #${near} and ${THERE}#${far}`);
      expect(stored).toBe(
        `after ${card(near)} and ${card(far, THERE, `${THERE}#${far}`)}`,
      );
      expect(await referenced(near)).toEqual([[number, place]]);
      expect(await referenced(far, THERE)).toEqual([[number, place]]);
      const { links_to } = await ok(as(admin, `${at(number)}/references`));
      expect(
        links_to.map((entry: { number: number; comment_id: number }) => [
          entry.number,
          entry.comment_id,
        ]),
      ).toEqual([
        [near, place],
        [far, place],
      ]);
    });

    it("leaves alone what names nobody and nothing", async () => {
      const text = "`@texts-bob` @nobody #99999 [x](/users/99999)";
      const { number, stored } = await write(text);
      expect(stored).toBe(text);
      expect(await called(number)).toEqual([]);
    });
  });

  describe("calls a person once", () => {
    it("for a whole review, at the summary when it names them", async () => {
      const near = await createCard();
      const number = await createSpec();
      const { summary_comment_id, comment_ids } = await review(
        number,
        [
          `@texts-bob #${near}`,
          "@texts-carol and @texts-bob",
          `${link(bob)} @texts-carol #${near}`,
        ],
        "@texts-bob, three things",
      );
      expect(await called(number)).toEqual([
        ["texts-carol", comment_ids[1]],
        ["texts-bob", summary_comment_id],
      ]);
      expect(await heard(number)).toEqual([summary_comment_id]);
      expect(await referenced(near)).toEqual([[number, comment_ids[0]]]);
      // Every text still reads as links.
      expect((await commentOf(number, comment_ids[1] as number)).body).toBe(
        `${link(carol)} and ${link(bob)}`,
      );
    });

    it("at the first annotation when the summary does not", async () => {
      const number = await createSpec();
      const { comment_ids } = await review(
        number,
        ["fine", "@texts-bob", "@texts-bob"],
        "two things",
      );
      expect(await called(number)).toEqual([["texts-bob", comment_ids[1]]]);
    });

    it("for a comment sent with the review's words", async () => {
      const number = await createCard();
      await ok(
        as(carol.headers, `${at(number)}/spec/push`, {
          method: "POST",
          body: { files: [{ path: "design.md", body: "one" }] },
        }),
      );
      const { comment } = await post(`${at(number)}/commands`, {
        body: "@texts-bob see below",
        commands: [
          {
            type: "spec_review",
            verdict: "approve",
            version: 1,
            body: "@texts-bob, and @texts-carol: good",
          },
        ],
      });
      const rows = await called(number);
      expect(rows[0]).toEqual(["texts-bob", comment.id]);
      expect(rows.map(([who]) => who)).toEqual(["texts-bob", "texts-carol"]);
    });

    it("for a comment and all its questions", async () => {
      const number = await createCard();
      const { id } = await ask(
        number,
        [{ question: "@texts-bob?" }, { question: "or @texts-bob again?" }],
        "for @texts-bob",
      );
      expect(await called(number)).toEqual([["texts-bob", id]]);
    });

    it("for an answer, which is a call of its own", async () => {
      const number = await createCard();
      const { id } = await ask(number, [
        { question: "does @texts-bob know?" },
        { question: "who else?" },
      ]);
      await answer(number, id, ["ask @texts-bob", "only @texts-bob"]);
      expect(await called(number)).toEqual([
        ["texts-bob", id],
        ["texts-bob", id],
      ]);
      expect(await heard(number)).toEqual([id, "question_answered"]);
    });

    it("and not again for an answer that does not name them", async () => {
      const number = await createCard();
      const { id } = await ask(number, [{ question: "does @texts-bob know?" }]);
      await answer(number, id, ["no"]);
      expect(await called(number)).toEqual([["texts-bob", id]]);
      expect(await heard(number)).toEqual([id]);
    });

    it("at no greater cost for fifty annotations than for two", async () => {
      const cost = async (count: number) => {
        const number = await createSpec();
        return (
          await countStatements(t, () =>
            review(number, Array(count).fill("@texts-bob look at #1")),
          )
        ).total;
      };
      expect(await cost(50)).toBe(await cost(2));
    });
  });

  describe("a later edit", () => {
    it("of a review calls nobody the review has called", async () => {
      const number = await createSpec();
      const {
        comment_ids: [first, second],
      } = await review(number, ["@texts-bob one", "@texts-bob two"]);
      const calls = [["texts-bob", first]];
      const edit = (text: string) =>
        editComment(number, second as number, text);
      await edit(`${link(bob)} two, typo fixed`);
      // The token form, as clients are told they may send.
      await edit("@texts-bob two, once more");
      await edit("never mind");
      await edit("@texts-bob after all");
      await editComment(number, first as number, `${link(bob)} and @texts-bob`);
      expect(await called(number)).toEqual(calls);
      await edit("@texts-bob and @texts-carol");
      expect(await called(number)).toEqual([...calls, ["texts-carol", second]]);
    });

    it("of another comment by the same author is not held to it", async () => {
      const number = await createSpec();
      const {
        comment_ids: [first],
      } = await review(number, ["@texts-bob one"]);
      const { id } = await post(`${at(number)}/comments`, { body: "hello" });
      await editComment(number, id, "hello @texts-bob");
      expect(await called(number)).toEqual([
        ["texts-bob", first],
        ["texts-bob", id],
      ]);
    });

    it("of a text stored before any of this links it and calls nobody", async () => {
      const number = await createSpec();
      const {
        comment_ids: [id],
      } = await review(number, ["placeholder"]);
      await db
        .update(comments)
        .set({ body: "@texts-bob look" })
        .where(eq(comments.id, id as number));
      expect((await commentOf(number, id as number)).body).toBe(
        "@texts-bob look",
      );
      const edited = await editComment(
        number,
        id as number,
        "@texts-bob look!",
      );
      expect(edited.body).toBe(`${link(bob)} look!`);
      expect(await called(number)).toEqual([]);
      await editComment(number, id as number, "@texts-bob look! @texts-carol");
      expect(await called(number)).toEqual([["texts-carol", id]]);
    });
  });

  it("leaves a question's options as asked, to be picked by their words", async () => {
    const near = await createCard();
    const number = await createCard();
    const option = {
      label: `@texts-bob does #${near}`,
      description: `@texts-bob, #${near}`,
    };
    const { id, component } = await ask(number, [
      {
        question: "who?",
        header: `#${near}`,
        options: [option, { label: "b" }],
      },
    ]);
    expect(component.questions[0].options[0]).toEqual(option);
    expect(component.questions[0].header).toBe(`#${near}`);
    const { payload } = await answer(number, id, ["ok"]);
    expect(payload.answers[0].selected[0].label).toBe(option.label);
    expect(await called(number)).toEqual([]);
    expect(await referenced(near)).toEqual([]);
  });

  it("stores a text that its links make longer than may be sent", async () => {
    const number = await createCard();
    const text = "#1 ".repeat(2666).padEnd(8000, "x");
    const { id, component } = await ask(number, [{ question: text }]);
    expect(component.questions[0].question.length).toBeGreaterThan(8000);
    const { payload } = await answer(number, id, [text]);
    expect(payload.answers[0].other.length).toBeGreaterThan(8000);
    const { items } = await ok(as(admin, `${at(number)}/questions`));
    expect(items[0].questions).toEqual(component.questions);
    expect(items[0].answer.answers).toEqual(payload.answers);

    const spec = await createSpec();
    const long = "#1 ".repeat(21845).padEnd(65536, "x");
    const { comment_ids } = await review(spec, [long], long);
    expect(
      (await commentOf(spec, comment_ids[0] as number)).body.length,
    ).toBeGreaterThan(65536);
  });

  it("lets other requests in while a text full of references is resolved", async () => {
    const number = await createCard();
    let turns = 0;
    let done = false;
    const count = () => {
      if (done) return;
      turns++;
      setTimeout(count, 1);
    };
    count();
    // None exists, so nothing but the looking up takes any time.
    const text = Array.from({ length: 1500 }, (_, i) => `#${90_000 + i}`);
    await post(`${at(number)}/comments`, { body: text.join(" ") });
    done = true;
    expect(turns).toBeGreaterThan(8);
  });

  it("keeps an annotation at the words it quotes, links and all", async () => {
    const near = await createCard();
    const number = await createSpec(`before\nsee #${near} here\nafter`);
    const { comment_ids } = await post(`${at(number)}/spec/reviews`, {
      version: 1,
      verdict: "comment",
      comments: [annotation(`about #${near}`, 2)],
    });
    const { items } = await ok(as(admin, `${at(number)}/spec/comments`));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      comment_id: comment_ids[0],
      body: `about ${card(near)}`,
      anchor: { line_start: 2, quote: `see ${card(near)} here` },
      outdated: false,
    });
  });

  it("tells a guest nothing about members or other people's cards", async () => {
    const guest = await addUserWithToken(t.ctx, "texts-guest");
    await ok(
      as(admin, `/projects/${HERE}/members/${guest.user.id}`, {
        method: "PUT",
        body: { role: "guest" },
      }),
    );
    const hidden = await createCard();
    const number = await createCard(HERE, guest.headers);
    const text = `@texts-bob ${link(bob)} #${hidden} @nobody #99999`;
    const { component } = await ask(
      number,
      [{ question: text }],
      "asking",
      guest.headers,
    );
    expect(component.questions[0].question).toBe(text);
    expect(await called(number)).toEqual([]);
    expect(await referenced(hidden)).toEqual([]);
  });

  it("writes nothing when the review is refused", async () => {
    const near = await createCard();
    const number = await createSpec();
    const res = await as(admin, `${at(number)}/spec/reviews`, {
      method: "POST",
      body: {
        version: 2,
        verdict: "comment",
        comments: [{ ...annotation(`@texts-bob #${near}`) }],
      },
    });
    expect(res.status).toBe(409);
    expect(await called(number)).toEqual([]);
    expect(await referenced(near)).toEqual([]);
  });
});
