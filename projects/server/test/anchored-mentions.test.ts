import { and, eq } from "drizzle-orm";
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

/**
 * Mentions submitted already anchored: `[@bob](/users/2)` (T-1280). Every
 * read hands a mention back in that form, so it is what somebody copying one
 * writes, and it has to reach the person the way `@bob` does.
 */
describe("mentions submitted already anchored (T-1280)", () => {
  let t: TestApp;
  let db: Db;
  let admin: Who;
  let bob: Person;
  let carol: Person;
  let outsider: Person;
  const HERE = "linked-here";
  const THERE = "linked-there";
  const ids: Record<string, number> = {};

  const req = (path: string, init?: { method: string; body?: unknown }) =>
    as(admin, path, init);
  const as = (
    who: Who,
    path: string,
    init?: { method: string; body?: unknown },
  ) =>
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

  const createCard = async (body = "", who = admin) =>
    (await ok(
      as(who, `/projects/${HERE}/issues`, {
        method: "POST",
        body: { title: "card", body },
      }),
    )) as { number: number; body: string };
  const addComment = async (number: number, body: string, more = {}) =>
    (await ok(
      req(`/projects/${HERE}/issues/${number}/comments`, {
        method: "POST",
        body: { body, ...more },
      }),
    )) as { id: number; body: string };
  const editComment = async (number: number, id: number, body: string) =>
    (await ok(
      req(`/projects/${HERE}/issues/${number}/comments/${id}`, {
        method: "PATCH",
        body: { body },
      }),
    )) as { id: number; body: string };
  const editBody = async (slug: string, number: number, body: string) =>
    (await ok(
      req(`/projects/${slug}/issues/${number}`, {
        method: "PATCH",
        body: { body },
      }),
    )) as { body: string };

  /** Who a card's texts have mentioned, by login, one entry per row. */
  const called = async (number: number, slug = HERE) => {
    const names = new Map(
      [bob, carol, outsider].map((p) => [p.user.id, p.user.login]),
    );
    const rows = await db
      .select({ userId: issueMentions.userId })
      .from(issueMentions)
      .innerJoin(issues, eq(issueMentions.issueId, issues.id))
      .where(
        and(
          eq(issues.projectId, ids[slug] as number),
          eq(issues.number, number),
        ),
      );
    return rows.map((row) => names.get(row.userId) ?? row.userId).sort();
  };

  const link = (person: Person, text = `@${person.user.login}`) =>
    `[${text}](/users/${person.user.id})`;

  beforeAll(async () => {
    t = await makeTestApp("shared", { publicOrigin: "https://todou.example" });
    admin = { cookie: await t.login() };
    for (const slug of [HERE, THERE]) {
      ids[slug] = (
        await ok(
          req("/projects", { method: "POST", body: { slug, name: slug } }),
        )
      ).id;
    }
    bob = await addUserWithToken(t.ctx, "linked-bob");
    carol = await addUserWithToken(t.ctx, "linked-carol");
    outsider = await addUserWithToken(t.ctx, "linked-outsider");
    for (const slug of [HERE, THERE])
      for (const person of [bob, carol])
        await ok(
          req(`/projects/${slug}/members/${person.user.id}`, {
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

  describe("reaches the person wherever `@login` does", () => {
    const places: Record<string, (text: string) => Promise<number>> = {
      "a card's body": async (text) => (await createCard(text)).number,
      "a comment": async (text) => {
        const { number } = await createCard();
        await addComment(number, text);
        return number;
      },
      "a /me action": async (text) => {
        const { number } = await createCard();
        await addComment(number, text, { kind: "action" });
        return number;
      },
      "a comment that asks questions": async (text) => {
        const { number } = await createCard();
        await addComment(number, text, {
          component: {
            type: "questions",
            questions: [
              {
                question: "which?",
                options: [{ label: "a" }, { label: "b" }],
                multiple: false,
              },
            ],
          },
        });
        return number;
      },
      "a comment sent with a command": async (text) => {
        const { number } = await createCard();
        await ok(
          req(`/projects/${HERE}/issues/${number}/commands`, {
            method: "POST",
            body: {
              body: text,
              commands: [{ type: "assign", user_id: carol.user.id }],
            },
          }),
        );
        return number;
      },
    };

    for (const [place, write] of Object.entries(places)) {
      it(`in ${place}`, async () => {
        for (const text of [`@${bob.user.login} look`, `${link(bob)} look`]) {
          const number = await write(text);
          expect(await called(number), text).toEqual(["linked-bob"]);
          // What `watch --mine` waits on, then the inbox.
          const activity = await ok(
            as(
              bob.headers,
              `/projects/${HERE}/activity?scope=mentioned&limit=100`,
            ),
          );
          expect(
            activity.items.map((i: { issue_number: number }) => i.issue_number),
            text,
          ).toContain(number);
          const inbox = await ok(as(bob.headers, "/me/inbox"));
          expect(
            inbox.items.find((i: { number: number }) => i.number === number)
              ?.mentions_you,
            text,
          ).toBe(true);
        }
      });
    }

    it("in a body or a comment an edit added it to", async () => {
      const { number } = await createCard("nothing yet");
      const text = `now ${link(bob)}`;
      expect((await editBody(HERE, number, text)).body).toBe(text);
      expect(await called(number)).toEqual(["linked-bob"]);

      const other = await createCard();
      const comment = await addComment(other.number, "nothing yet");
      const edited = await editComment(other.number, comment.id, text);
      expect(edited.body).toBe(text);
      expect(await called(other.number)).toEqual(["linked-bob"]);
    });
  });

  it("is one mention however often and in whichever spellings it stands", async () => {
    const { number } = await createCard(
      `@linked-bob ${link(bob)} ${link(bob)} [x](https://todou.example/users/${bob.user.id})`,
    );
    expect(await called(number)).toEqual(["linked-bob"]);
  });

  it("goes by the id, whatever the link says", async () => {
    // The page draws whoever the id is, so that is who has to hear of it.
    const text = `${link(bob, "@linked-carol")} and ${link(bob, "his page")}`;
    const card = await createCard(text);
    expect(card.body).toBe(text);
    expect(await called(card.number)).toEqual(["linked-bob"]);
  });

  it("still finds somebody who has changed their login since", async () => {
    const copied = link(bob);
    const rename = (login: string) =>
      ok(as(bob.headers, "/me", { method: "PATCH", body: { login } }));
    await rename("linked-robert");
    const { number } = await createCard(`${copied} look`);
    await rename("linked-bob");
    expect(await called(number)).toEqual(["linked-bob"]);
  });

  describe("is not a mention", () => {
    const silent: Record<string, () => string> = {
      "in a quote": () => `> ${link(bob)} look\n\nagreed`,
      "in a quote inside a list": () => `- > ${link(bob)} look\n1. > a`,
      "in a quote inside a quote": () => `> > ${link(bob)} look`,
      "in an inline code span": () => `\`${link(bob)}\``,
      "in a fence": () => `\`\`\`\n${link(bob)}\n\`\`\``,
      "as an image": () => `!${link(bob)}`,
    };
    for (const [how, text] of Object.entries(silent)) {
      it(how, async () => {
        const card = await createCard(text());
        expect(card.body).toBe(text());
        expect(await called(card.number)).toEqual([]);
      });
    }

    it("but is one beside a quote, and `@login` in a quote stays one", async () => {
      const own = await createCard(
        `${link(carol)} said\n> ${link(bob)} look\n\n2 > 1, no quote`,
      );
      expect(await called(own.number)).toEqual(["linked-carol"]);
      const below = await createCard(`> hello\n${link(bob)} look`);
      expect(await called(below.number)).toEqual(["linked-bob"]);
      const typed = await createCard("> @linked-bob look");
      expect(await called(typed.number)).toEqual(["linked-bob"]);
    });
  });

  describe("an id that is nobody's to call", () => {
    it("gets one answer, whether or not an account has it", async () => {
      const gone = await addUserWithToken(t.ctx, "linked-gone");
      await ok(
        req(`/projects/${HERE}/members/${gone.user.id}`, {
          method: "PUT",
          body: { role: "writer" },
        }),
      );
      await ok(req("/admin/users/linked-gone/disable", { method: "POST" }));
      const answers: Array<{ answer: string; statements: string[] }> = [];
      for (const id of [outsider.user.id, gone.user.id, 999_999]) {
        const text = `[@somebody](/users/${id}) look`;
        const { number } = await createCard();
        let comment = { id: 0, body: "" };
        const log = await countStatements(t, async () => {
          comment = await addComment(number, text);
        });
        expect(comment.body).toBe(text);
        expect(await called(number)).toEqual([]);
        const masked = JSON.stringify(comment)
          .replaceAll(`/users/${id}`, "/users/N")
          .replace(/"id":\d+/, "")
          .replace(/"(created_at|updated_at|cursor)":"[^"]*"/g, "");
        answers.push({
          answer: masked,
          statements: log.statements.map((s) => s.sql),
        });
      }
      expect(answers[0]?.answer).toContain("/users/N");
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
    });

    it("costs one read of the members, however many are tried", async () => {
      const { number } = await createCard();
      const cost = async (ids: number[]) =>
        (
          await countStatements(t, () =>
            addComment(number, ids.map((id) => `[x](/users/${id})`).join(" ")),
          )
        ).total;
      const many = Array.from({ length: 200 }, (_, i) => 500_000 + i);
      expect(await cost(many)).toBe(await cost([500_000]));
    });

    it("a guest calls nobody, as with `@login`", async () => {
      const guest = await addUserWithToken(t.ctx, "linked-guest");
      await ok(
        req(`/projects/${HERE}/members/${guest.user.id}`, {
          method: "PUT",
          body: { role: "guest" },
        }),
      );
      const text = `${link(bob)} @linked-bob`;
      const card = await createCard(text, guest.headers);
      expect(card.body).toBe(text);
      expect(await called(card.number)).toEqual([]);
    });
  });

  describe("an edit calls only who it names itself", () => {
    /** A comment whose link was stored by a server that did not count it. */
    const oldComment = async (text: string) => {
      const { number } = await createCard();
      const { id } = await addComment(number, "placeholder");
      await db.update(comments).set({ body: text }).where(eq(comments.id, id));
      return { number, id };
    };

    it("leaves the people an old text linked alone", async () => {
      const old = `${link(bob)} look`;
      const { number, id } = await oldComment(old);
      await editComment(number, id, `${old}, typo fixed`);
      expect(await called(number)).toEqual([]);
      await editComment(number, id, `${link(carol)} ${old}`);
      expect(await called(number)).toEqual(["linked-carol"]);
    });

    it("does the same for a card's body", async () => {
      const { number } = await createCard("placeholder");
      const old = `${link(bob)} look`;
      await db
        .update(issues)
        .set({ body: old })
        .where(
          and(
            eq(issues.projectId, ids[HERE] as number),
            eq(issues.number, number),
          ),
        );
      await editBody(HERE, number, `${old}!`);
      expect(await called(number)).toEqual([]);
      await editBody(HERE, number, `${old}! ${link(carol)}`);
      expect(await called(number)).toEqual(["linked-carol"]);
    });

    it("calls them once the edit writes their name again", async () => {
      const old = `${link(bob)} look`;
      const linked = await oldComment(old);
      await editComment(linked.number, linked.id, `${old}\n\n${link(bob)}?`);
      expect(await called(linked.number)).toEqual(["linked-bob"]);
      const typed = await oldComment(old);
      await editComment(typed.number, typed.id, `${old}\n\n@linked-bob?`);
      expect(await called(typed.number)).toEqual(["linked-bob"]);
      const unquoted = await oldComment(`> ${old}`);
      await editComment(unquoted.number, unquoted.id, old);
      expect(await called(unquoted.number)).toEqual(["linked-bob"]);
    });

    it("never calls the same person twice for one text", async () => {
      const { number } = await createCard();
      const { id } = await addComment(number, "@linked-bob look");
      await editComment(number, id, "never mind");
      await editComment(number, id, `${link(bob)} after all`);
      expect(await called(number)).toEqual(["linked-bob"]);
    });

    it("stays silent on a card that moved here with its links", async () => {
      const { number, body } = await createCard("@linked-bob look");
      const moved = await ok(
        req(`/projects/${HERE}/issues/${number}/move`, {
          method: "POST",
          body: { to_project: THERE },
        }),
      );
      const there = moved.moved_to.number as number;
      expect(await called(there, THERE)).toEqual([]);
      await editBody(THERE, there, `${body}, typo fixed`);
      expect(await called(there, THERE)).toEqual([]);
    });
  });
});
