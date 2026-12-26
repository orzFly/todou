import { type InboxItem, type InboxPage, MemberRole } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AccessibleProjectRow,
  accessibleProjectRows,
  routeInfoOf,
} from "../src/services/access.ts";
import { visibleProjects } from "../src/services/cross-references.ts";
import { inboxKeepCheck, inboxRowState } from "../src/services/inbox.ts";
import { readPrefs } from "../src/services/prefs.ts";
import {
  addUserWithToken,
  countStatements,
  makeTestApp,
  type TestApp,
} from "./helpers.ts";
import { createTestDatabase, type TestDatabase } from "./postgres-database.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Timestamps in the DB carry µs; keep actions >1ms apart so read
 *  positions minted with ms-precision now() can never tie with them. */
const settle = () => new Promise((r) => setTimeout(r, 5));

/**
 * An open question and a spec awaiting review hold a card in the inbox of
 * whoever may answer or review it, and of nobody else (T-1094).
 */
const ACTS: Record<MemberRole, boolean> = {
  guest: false,
  reader: false,
  reporter: false,
  writer: true,
  admin: true,
};

describe("inboxKeepCheck by role T-1094", () => {
  const base = {
    isClosed: false,
    isUnread: false,
    unreadComments: 0,
    specAuthorId: null,
    openQuestions: 0,
    specReminded: false,
    questionsReminded: false,
    userId: 1,
    showWeakUnread: true,
    silenced: null,
    mentionsYou: false,
    strongEvents: 0,
  } as const;

  it.each(MemberRole.options)(
    "holds a read card for a %s only when it is theirs to act on",
    (role) => {
      const acts = ACTS[role];
      expect(inboxKeepCheck({ ...base, role, openQuestions: 2 })).toEqual({
        keep: acts,
        pendingSpecReview: false,
        openQuestions: acts ? 2 : 0,
      });
      expect(inboxKeepCheck({ ...base, role, specAuthorId: 2 })).toEqual({
        keep: acts,
        pendingSpecReview: acts,
        openQuestions: 0,
      });
    },
  );

  it.each(MemberRole.options)(
    "keeps a card with news for a %s whatever it waits for",
    (role) => {
      const waiting = { ...base, role, openQuestions: 1, specAuthorId: 2 };
      expect(
        inboxKeepCheck({ ...waiting, isUnread: true, unreadComments: 1 }).keep,
      ).toBe(true);
      expect(inboxKeepCheck({ ...waiting, mentionsYou: true }).keep).toBe(true);
      expect(
        inboxKeepCheck({ ...waiting, isUnread: true, strongEvents: 1 }).keep,
      ).toBe(true);
    },
  );

  it.each(MemberRole.options)(
    "lets show_weak_unread hide a pushed spec from a %s who cannot review it",
    (role) => {
      expect(
        inboxKeepCheck({
          ...base,
          role,
          isUnread: true,
          specAuthorId: 2,
          showWeakUnread: false,
        }).keep,
      ).toBe(ACTS[role]);
    },
  );
});

/** Against PostgreSQL as well when TODOU_TEST_POSTGRES_URL names one: the
 *  candidate scan is narrowed by role, down to an empty list of projects. */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;
const DRIVERS: [string, string | undefined][] = [["pglite", undefined]];
if (PG_URL) DRIVERS.push(["postgres", PG_URL]);

describe.each(DRIVERS)(
  "the inbox of each role on %s T-1094",
  (_, systemUrl) => {
    let t: TestApp;
    let database: TestDatabase | undefined;
    let cookie: string;
    const SLUG = "inbox-roles";
    const BASE = `/api/projects/${SLUG}`;
    type Person = Awaited<ReturnType<typeof addUserWithToken>>;
    type Headers = Record<string, string>;
    let asker: Person;
    /** An agent holds no more than its owner does, so theirs is an admin. */
    let owner: Person;

    const send = async (
      method: string,
      path: string,
      who: Headers,
      body: unknown,
      status: number,
    ) => {
      const res = await t.app.request(path, {
        method,
        headers: { "content-type": "application/json", ...who },
        body: JSON.stringify(body),
      });
      expect([path, res.status]).toEqual([path, status]);
      return res;
    };

    const setRole = (person: Person, role: MemberRole) =>
      send(
        "PUT",
        `${BASE}/members/${person.user.id}`,
        { cookie },
        { role },
        204,
      );

    /** A member holding `role`, whose frontier is behind every card to come. */
    const join = async (
      login: string,
      role: MemberRole,
      opts?: Parameters<typeof addUserWithToken>[2],
    ): Promise<Person> => {
      const person = await addUserWithToken(t.ctx, login, opts);
      await setRole(person, role);
      await inboxOf(person);
      await settle();
      return person;
    };

    const inboxOf = async (person: Person): Promise<InboxPage> => {
      const res = await t.app.request("/api/me/inbox", {
        headers: person.headers,
      });
      expect(res.status).toBe(200);
      return json(res);
    };

    const numbersIn = (page: InboxPage) =>
      page.items.map((item: InboxItem) => item.number).sort((a, b) => a - b);

    const open = async (who: Headers, title: string): Promise<number> =>
      (await json(await send("POST", `${BASE}/issues`, who, { title }, 201)))
        .number;

    const say = async (number: number, who: Headers, body: string) => {
      await settle();
      await send(
        "POST",
        `${BASE}/issues/${number}/comments`,
        who,
        { body },
        201,
      );
    };

    const ask = async (number: number, who: Headers): Promise<number> => {
      await settle();
      const component = {
        type: "questions",
        questions: [
          { question: "Which?", options: [{ label: "a" }, { label: "b" }] },
        ],
      };
      const res = await send(
        "POST",
        `${BASE}/issues/${number}/comments`,
        who,
        { body: "which?", component },
        201,
      );
      return (await json(res)).id;
    };

    const push = async (number: number, who: Headers) => {
      await settle();
      await send(
        "POST",
        `${BASE}/issues/${number}/spec/push`,
        who,
        { files: [{ path: "design.md", body: "# v1" }], message: "v1" },
        200,
      );
    };

    /** Two cards by `author`: one asks a question, one waits for a review. */
    const waitingCards = async (author: Headers) => {
      const question = await open(author, "asks something");
      await ask(question, asker.headers);
      const spec = await open(author, "has a spec");
      await push(spec, asker.headers);
      await settle();
      return { question, spec };
    };

    /** What the judgement of one card says, for the person as they stand now. */
    const rowOf = async (person: Person, number: number) => {
      const project = (
        await accessibleProjectRows(t.ctx, person.user, {
          cardScoped: "filter",
        })
      ).find((p): p is AccessibleProjectRow => p.slug === SLUG);
      if (!project) throw new Error(`${person.user.login} cannot see ${SLUG}`);
      return inboxRowState(
        t.ctx.router.system(),
        await t.ctx.router.forProject(routeInfoOf(project)),
        project,
        person.user,
        number,
        await readPrefs(t.ctx.router.system(), person.user.id),
        await visibleProjects(t.ctx, person.user),
      );
    };

    /** The list, its count and the single-card judgement, which must agree. */
    const expectHeld = async (
      person: Person,
      held: number[],
      out: number[],
    ) => {
      const page = await inboxOf(person);
      expect(numbersIn(page)).toEqual([...held].sort((a, b) => a - b));
      expect(page.unread_counts).toEqual(
        held.length === 0 ? {} : { [SLUG]: held.length },
      );
      for (const number of held) {
        const row = await rowOf(person, number);
        const item = page.items.find((i: InboxItem) => i.number === number);
        expect(row).toMatchObject({
          unread: item?.unread,
          unread_comments: item?.unread_comments,
          pending_spec_review: item?.pending_spec_review,
          open_questions: item?.open_questions,
        });
      }
      for (const number of out) expect(await rowOf(person, number)).toBeNull();
    };

    /** The three ways a person reads: one card, some cards, everything. */
    const READS: [
      string,
      (who: Headers, numbers: number[]) => Promise<void>,
    ][] = [
      [
        "one at a time",
        async (who, numbers) => {
          for (const number of numbers) {
            await send("PUT", `${BASE}/issues/${number}/read`, who, {}, 204);
          }
        },
      ],
      [
        "as a selection",
        async (who, numbers) => {
          await send("PUT", `${BASE}/issues/read`, who, { numbers }, 204);
        },
      ],
      [
        "with Mark all read",
        async (who) => {
          await send("PUT", "/api/me/read", who, {}, 200);
        },
      ],
    ];

    beforeAll(async () => {
      if (systemUrl) {
        database = await createTestDatabase(systemUrl, "inbox-roles");
      }
      t = await makeTestApp("shared", { systemUrl: database?.url });
      cookie = await t.login();
      await send(
        "POST",
        "/api/projects",
        { cookie },
        { slug: SLUG, name: "Inbox roles" },
        201,
      );
      asker = await join("roles-asker", "writer");
      owner = await join("roles-owner", "admin");
    });

    afterAll(async () => {
      await t?.cleanup();
      await database?.drop();
    });

    const MEMBERS: [string, MemberRole, "human" | "machine"][] =
      MemberRole.options.flatMap((role) => [
        [`a ${role}`, role, "human"] as [string, MemberRole, "human"],
        [`an agent as ${role}`, role, "machine"] as [
          string,
          MemberRole,
          "machine",
        ],
      ]);

    describe.each(READS)("having read the cards %s", (how, read) => {
      it.each(MEMBERS)("%s", async (name, role, kind) => {
        const person = await join(
          `${name} ${how}`.replaceAll(" ", "-").toLowerCase(),
          role,
          { kind, ...(kind === "machine" ? { ownerId: owner.user.id } : {}) },
        );
        // A guest sees the cards it opened and no others, so for one of those
        // the cards have to be its own.
        const cards = await waitingCards(
          role === "guest" ? person.headers : asker.headers,
        );
        const both = [cards.question, cards.spec];
        const before = await inboxOf(person);
        expect(numbersIn(before)).toEqual(both.sort((a, b) => a - b));
        expect(
          before.items.find((i: InboxItem) => i.number === cards.spec)
            ?.pending_spec_review,
        ).toBe(ACTS[role]);

        await settle();
        await read(person.headers, both);
        await expectHeld(
          person,
          ACTS[role] ? both : [],
          ACTS[role] ? [] : both,
        );

        // News brings it back for anyone, still saying what the card waits for.
        await say(cards.question, asker.headers, "any thoughts?");
        const after = await inboxOf(person);
        expect(
          after.items.find((i: InboxItem) => i.number === cards.question),
        ).toMatchObject({ unread_comments: 1, open_questions: 1 });

        await send(
          "DELETE",
          `${BASE}/issues/${cards.question}`,
          { cookie },
          {},
          204,
        );
        await send(
          "DELETE",
          `${BASE}/issues/${cards.spec}`,
          { cookie },
          {},
          204,
        );
      });
    });

    it("lets go of a question its own reporter asked", async () => {
      const reporter = await join("roles-asking-reporter", "reporter");
      const number = await open(reporter.headers, "mine to ask");
      await ask(number, reporter.headers);
      await expectHeld(reporter, [], [number]);
      await send("DELETE", `${BASE}/issues/${number}`, { cookie }, {}, 204);
    });

    it("follows the role the person has now", async () => {
      const person = await join("roles-moving", "reader");
      const { question, spec } = await waitingCards(asker.headers);
      await send(
        "PUT",
        `${BASE}/issues/read`,
        person.headers,
        { numbers: [question, spec] },
        204,
      );
      await expectHeld(person, [], [question, spec]);
      await setRole(person, "writer");
      await expectHeld(person, [question, spec], []);
      await setRole(person, "reporter");
      await expectHeld(person, [], [question, spec]);
      for (const number of [question, spec]) {
        await send("DELETE", `${BASE}/issues/${number}`, { cookie }, {}, 204);
      }
    });

    it("reads none of the waiting cards for someone who can act on none", async () => {
      const reader = await join("roles-idle-reader", "reader");
      const writer = await join("roles-idle-writer", "writer");
      const cost = async (person: Person) =>
        (await countStatements(t, async () => void (await inboxOf(person))))
          .total;
      // What an inbox with nothing to look at costs, before there is a card.
      const idle = await cost(reader);
      const { question, spec } = await waitingCards(asker.headers);
      for (const person of [reader, writer]) {
        await send("PUT", "/api/me/read", person.headers, {}, 200);
      }
      expect(await cost(reader)).toBe(idle);
      expect(await cost(writer)).toBeGreaterThan(idle);
      for (const number of [question, spec]) {
        await send("DELETE", `${BASE}/issues/${number}`, { cookie }, {}, 204);
      }
    });
  },
);
