import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxKeepCheck } from "../src/services/inbox.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Timestamps in the DB carry µs; keep actions >1ms apart so read
 *  positions minted with ms-precision now() can never tie with them. */
const settle = () => new Promise((r) => setTimeout(r, 5));

type Reminded = {
  number: number;
  unread: boolean;
  pending_spec_review?: boolean;
  open_questions: number;
  spec_review_reminded: boolean;
  questions_reminded: boolean;
};

describe("inboxKeepCheck with reminded reasons T-1001", () => {
  const base = {
    isClosed: false,
    isUnread: false,
    unreadComments: 0,
    specAuthorId: null,
    openQuestions: 0,
    specReminded: false,
    questionsReminded: false,
    userId: 1,
    role: "writer",
    showWeakUnread: true,
    silenced: null,
    mentionsYou: false,
    strongEvents: 0,
  } as const;

  it("drops a row held only by reasons that have reminded", () => {
    expect(
      inboxKeepCheck({ ...base, specAuthorId: 2, specReminded: true }),
    ).toEqual({ keep: false, pendingSpecReview: true, openQuestions: 0 });
    expect(
      inboxKeepCheck({ ...base, openQuestions: 2, questionsReminded: true }),
    ).toEqual({ keep: false, pendingSpecReview: false, openQuestions: 2 });
    expect(
      inboxKeepCheck({
        ...base,
        specAuthorId: 2,
        specReminded: true,
        openQuestions: 1,
        questionsReminded: true,
      }).keep,
    ).toBe(false);
  });

  it("keeps a reason that has not reminded yet beside one that has", () => {
    expect(
      inboxKeepCheck({
        ...base,
        specAuthorId: 2,
        specReminded: true,
        openQuestions: 1,
      }).keep,
    ).toBe(true);
  });

  it("keeps the row for whatever else holds it", () => {
    const quiet = {
      ...base,
      specAuthorId: 2,
      specReminded: true,
      openQuestions: 1,
      questionsReminded: true,
    };
    expect(
      inboxKeepCheck({ ...quiet, isUnread: true, unreadComments: 1 }),
    ).toEqual({ keep: true, pendingSpecReview: true, openQuestions: 1 });
    expect(inboxKeepCheck({ ...quiet, mentionsYou: true }).keep).toBe(true);
    expect(
      inboxKeepCheck({ ...quiet, isUnread: true, strongEvents: 1 }).keep,
    ).toBe(true);
    // Weak news still needs the toggle once the pending reasons are quiet.
    expect(inboxKeepCheck({ ...quiet, isUnread: true }).keep).toBe(true);
    expect(
      inboxKeepCheck({ ...quiet, isUnread: true, showWeakUnread: false }).keep,
    ).toBe(false);
  });

  it("lets a spec that has not reminded through the weak-unread filter", () => {
    expect(
      inboxKeepCheck({
        ...base,
        isUnread: true,
        specAuthorId: 2,
        showWeakUnread: false,
      }).keep,
    ).toBe(true);
  });

  it("leaves the mute gate where it was", () => {
    const muted = {
      ...base,
      isUnread: true,
      unreadComments: 1,
      specAuthorId: 2,
      silenced: "forever" as const,
    };
    expect(inboxKeepCheck(muted).keep).toBe(false);
    expect(inboxKeepCheck({ ...muted, mentionsYou: true }).keep).toBe(true);
  });
});

describe("remind once T-1001", () => {
  let t: TestApp;
  let cookie: string;
  let bob: Awaited<ReturnType<typeof addUserWithToken>>;
  let aliceLogin: string;
  const SLUG = "remind";
  const alice = () => ({ "content-type": "application/json", cookie });
  const bobH = () => ({ "content-type": "application/json", ...bob.headers });

  const statusIds = new Map<string, number>();
  async function statusId(name: string): Promise<number> {
    const cached = statusIds.get(name);
    if (cached !== undefined) return cached;
    const rows = await json(
      await t.app.request(`/api/projects/${SLUG}/statuses`, {
        headers: { cookie },
      }),
    );
    const row = rows.find((s: { name: string }) => s.name === name);
    if (!row) throw new Error(`no status ${name}`);
    statusIds.set(name, row.id);
    return row.id;
  }

  async function createIn(status: string, title: string): Promise<number> {
    const res = await t.app.request(`/api/projects/${SLUG}/issues`, {
      method: "POST",
      headers: alice(),
      body: JSON.stringify({ title, status_id: await statusId(status) }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).number;
  }

  async function moveTo(number: number, status: string): Promise<void> {
    await settle();
    const res = await t.app.request(`/api/projects/${SLUG}/issues/${number}`, {
      method: "PATCH",
      headers: alice(),
      body: JSON.stringify({ status_id: await statusId(status) }),
    });
    expect(res.status).toBe(200);
  }

  async function pushSpec(
    number: number,
    who: Record<string, string>,
    message = "v1",
  ): Promise<void> {
    await settle();
    const res = await t.app.request(
      `/api/projects/${SLUG}/issues/${number}/spec/push`,
      {
        method: "POST",
        headers: who,
        body: JSON.stringify({
          files: [{ path: "design.md", body: `# ${message}` }],
          message,
        }),
      },
    );
    expect(res.status).toBe(200);
  }

  async function comment(
    number: number,
    who: Record<string, string>,
    body: string,
    component?: unknown,
  ): Promise<number> {
    await settle();
    const res = await t.app.request(
      `/api/projects/${SLUG}/issues/${number}/comments`,
      {
        method: "POST",
        headers: who,
        body: JSON.stringify(component ? { body, component } : { body }),
      },
    );
    expect(res.status).toBe(201);
    return (await json(res)).id;
  }

  const ask = (number: number, who: Record<string, string>) =>
    comment(number, who, "which way?", {
      type: "questions",
      questions: [
        {
          question: "Pick one",
          options: [{ label: "left" }, { label: "right" }],
        },
      ],
    });

  async function markRead(number: number): Promise<void> {
    await settle();
    const res = await t.app.request(
      `/api/projects/${SLUG}/issues/${number}/read`,
      { method: "PUT", headers: bobH(), body: "{}" },
    );
    expect(res.status).toBe(204);
    await settle();
  }

  async function setStatusRemind(name: string, on: boolean): Promise<void> {
    const res = await t.app.request(
      `/api/projects/${SLUG}/statuses/${await statusId(name)}`,
      {
        method: "PATCH",
        headers: alice(),
        body: JSON.stringify({ remind_once: on }),
      },
    );
    expect(res.status).toBe(200);
  }

  async function setWeakUnread(on: boolean): Promise<void> {
    const res = await t.app.request("/api/me/prefs", {
      method: "PATCH",
      headers: bobH(),
      body: JSON.stringify({ show_weak_unread: on }),
    });
    expect(res.status).toBe(200);
  }

  /** Bob's project-list row for this card. */
  async function listed(number: number): Promise<Reminded> {
    const page = await json(
      await t.app.request(`/api/projects/${SLUG}/issues?limit=100`, {
        headers: bob.headers,
      }),
    );
    const row = page.items.find((i: Reminded) => i.number === number);
    if (!row) throw new Error(`card ${number} missing from the list`);
    return row;
  }

  /** Bob's row for this card on alice's page. */
  async function onUserPage(number: number): Promise<Reminded> {
    const page = await json(
      await t.app.request(`/api/users/${aliceLogin}/issues?limit=100`, {
        headers: bob.headers,
      }),
    );
    const row = page.items.find(
      (i: Reminded & { project: { slug: string } }) =>
        i.project.slug === SLUG && i.number === number,
    );
    if (!row) throw new Error(`card ${number} missing from the user page`);
    return row;
  }

  async function inbox(): Promise<{
    items: (Reminded & { project: { slug: string } })[];
    unread_counts: Record<string, number>;
  }> {
    const res = await t.app.request("/api/me/inbox", { headers: bob.headers });
    expect(res.status).toBe(200);
    return json(res);
  }

  async function inboxRow(number: number): Promise<Reminded | undefined> {
    return (await inbox()).items.find(
      (i) => i.project.slug === SLUG && i.number === number,
    );
  }

  const reminded = (row: Reminded) => ({
    spec: row.spec_review_reminded,
    questions: row.questions_reminded,
  });

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    aliceLogin = (
      await json(await t.app.request("/api/me", { headers: { cookie } }))
    ).login;
    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: alice(),
      body: JSON.stringify({ slug: SLUG, name: "Remind once" }),
    });
    expect(created.status).toBe(201);
    bob = await addUserWithToken(t.ctx, "remind-bob");
    const member = await t.app.request(
      `/api/projects/${SLUG}/members/${bob.user.id}`,
      {
        method: "PUT",
        headers: alice(),
        body: JSON.stringify({ role: "writer" }),
      },
    );
    expect(member.status).toBe(204);
    // A closed status that reminds once: the switch must do nothing there.
    const shelved = await t.app.request(`/api/projects/${SLUG}/statuses`, {
      method: "POST",
      headers: alice(),
      body: JSON.stringify({
        name: "Shelved",
        category: "closed",
        remind_once: true,
      }),
    });
    expect(shelved.status).toBe(201);
    // Mints bob's frontier before any fixture exists.
    await inbox();
    await settle();
  });

  afterAll(async () => t.cleanup());

  describe("lists", () => {
    it("reminds of a spec until bob reads past it, again for a new version", async () => {
      const n = await createIn("Backlog", "spec in Backlog");
      await pushSpec(n, alice());
      expect(reminded(await listed(n))).toEqual({
        spec: false,
        questions: false,
      });

      await markRead(n);
      expect(reminded(await listed(n))).toEqual({
        spec: true,
        questions: false,
      });
      expect(reminded(await onUserPage(n))).toEqual({
        spec: true,
        questions: false,
      });

      await pushSpec(n, alice(), "v2");
      expect((await listed(n)).spec_review_reminded).toBe(false);
      expect((await onUserPage(n)).spec_review_reminded).toBe(false);
    });

    it("counts bob's own version as having reminded bob", async () => {
      const n = await createIn("Backlog", "bob's spec");
      await pushSpec(n, bobH());
      expect((await listed(n)).spec_review_reminded).toBe(true);
      await moveTo(n, "Todo");
      expect((await listed(n)).spec_review_reminded).toBe(false);
    });

    it("follows the card's status in and out", async () => {
      const n = await createIn("Backlog", "spec that moves");
      await pushSpec(n, alice());
      await markRead(n);
      expect((await listed(n)).spec_review_reminded).toBe(true);

      await moveTo(n, "Todo");
      expect((await listed(n)).spec_review_reminded).toBe(false);
      await moveTo(n, "Backlog");
      expect((await listed(n)).spec_review_reminded).toBe(true);
    });

    it("reminds of each new question, and never of bob's own", async () => {
      const n = await createIn("Backlog", "asked in Backlog");
      await ask(n, alice());
      expect((await listed(n)).questions_reminded).toBe(false);

      await markRead(n);
      expect(reminded(await listed(n))).toEqual({
        spec: false,
        questions: true,
      });
      expect((await onUserPage(n)).questions_reminded).toBe(true);

      await ask(n, alice());
      expect((await listed(n)).questions_reminded).toBe(false);
      await markRead(n);
      expect((await listed(n)).questions_reminded).toBe(true);

      const own = await createIn("Backlog", "bob asks");
      await ask(own, bobH());
      const row = await listed(own);
      expect(row.open_questions).toBe(1);
      expect(row.questions_reminded).toBe(true);
    });

    it("counts an answered question as no longer reminding", async () => {
      const n = await createIn("Backlog", "answered then asked");
      await ask(n, alice());
      await markRead(n);
      const second = await ask(n, alice());
      expect((await listed(n)).questions_reminded).toBe(false);
      // The unread question is the newer one: once it is settled, only the
      // read one is left.
      await settle();
      const answered = await t.app.request(
        `/api/projects/${SLUG}/issues/${n}/comments/${second}/answers`,
        {
          method: "POST",
          headers: alice(),
          body: JSON.stringify({ answers: [{ key: "q1", selected: [0] }] }),
        },
      );
      expect(answered.status).toBe(201);
      const row = await listed(n);
      expect(row.open_questions).toBe(1);
      expect(row.questions_reminded).toBe(true);
    });

    it("never reports a reminder on a closed status", async () => {
      const n = await createIn("Backlog", "spec, then shelved");
      await pushSpec(n, alice());
      await ask(n, alice());
      await markRead(n);
      expect(reminded(await listed(n))).toEqual({
        spec: true,
        questions: true,
      });
      await moveTo(n, "Shelved");
      expect(reminded(await listed(n))).toEqual({
        spec: false,
        questions: false,
      });
    });
  });

  describe("inbox", () => {
    it("keeps a spec row until bob reads it, and again for a new version", async () => {
      const n = await createIn("Backlog", "inbox spec");
      await pushSpec(n, alice());
      const before = await inbox();
      const row = before.items.find(
        (i) => i.project.slug === SLUG && i.number === n,
      );
      expect(row).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: false,
      });

      await markRead(n);
      const after = await inbox();
      expect(
        after.items.find((i) => i.project.slug === SLUG && i.number === n),
      ).toBeUndefined();
      expect(after.unread_counts[SLUG] ?? 0).toBe(
        (before.unread_counts[SLUG] ?? 0) - 1,
      );

      await pushSpec(n, alice(), "v2");
      expect(await inboxRow(n)).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: false,
      });
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();
    });

    it("brings the spec back when the card leaves the status or the status stops reminding", async () => {
      const n = await createIn("Backlog", "inbox spec that moves");
      await pushSpec(n, alice());
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();

      await moveTo(n, "Todo");
      // Read past the move itself, so only the spec can hold the row.
      await markRead(n);
      expect(await inboxRow(n)).toMatchObject({
        unread: false,
        pending_spec_review: true,
        spec_review_reminded: false,
      });

      await moveTo(n, "Backlog");
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();

      await setStatusRemind("Backlog", false);
      try {
        expect(await inboxRow(n)).toMatchObject({
          unread: false,
          pending_spec_review: true,
          spec_review_reminded: false,
        });
      } finally {
        await setStatusRemind("Backlog", true);
      }
      expect(await inboxRow(n)).toBeUndefined();
    });

    it("does the same for questions", async () => {
      const n = await createIn("Backlog", "inbox question");
      await ask(n, alice());
      expect(await inboxRow(n)).toMatchObject({
        open_questions: 1,
        questions_reminded: false,
      });
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();

      await ask(n, alice());
      expect(await inboxRow(n)).toMatchObject({
        open_questions: 2,
        questions_reminded: false,
      });
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();

      await moveTo(n, "Todo");
      await markRead(n);
      expect(await inboxRow(n)).toMatchObject({
        unread: false,
        open_questions: 2,
        questions_reminded: false,
      });
      await moveTo(n, "Backlog");
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();

      await setStatusRemind("Backlog", false);
      try {
        expect(await inboxRow(n)).toMatchObject({
          open_questions: 2,
          questions_reminded: false,
        });
      } finally {
        await setStatusRemind("Backlog", true);
      }
    });

    it("draws a reminded spec on a row something else holds", async () => {
      const n = await createIn("Backlog", "read, then commented");
      await pushSpec(n, alice());
      await ask(n, alice());
      await markRead(n);
      await comment(n, alice(), "meanwhile");
      expect(await inboxRow(n)).toMatchObject({
        unread: true,
        pending_spec_review: true,
        spec_review_reminded: true,
        open_questions: 1,
        questions_reminded: true,
      });
      await markRead(n);
    });

    it("lets Mark all read retire the reminder, and its undo bring it back", async () => {
      const n = await createIn("Backlog", "swept");
      await pushSpec(n, alice());
      expect(await inboxRow(n)).toBeDefined();

      await settle();
      const swept = await t.app.request("/api/me/read", {
        method: "PUT",
        headers: bobH(),
        body: "{}",
      });
      expect(swept.status).toBe(200);
      const { undo } = await json(swept);
      expect(await inboxRow(n)).toBeUndefined();

      const undone = await t.app.request("/api/me/read/undo", {
        method: "POST",
        headers: bobH(),
        body: JSON.stringify({ undo }),
      });
      expect(undone.status).toBe(204);
      expect(await inboxRow(n)).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: false,
      });
      await markRead(n);
    });

    it("keeps a spec that has not reminded with weak unread hidden", async () => {
      await setWeakUnread(false);
      try {
        const n = await createIn("Backlog", "weak off");
        // The card itself is the first unread comment (T-151); read past it
        // so the push's event is the only news.
        await markRead(n);
        await pushSpec(n, alice());
        expect(await inboxRow(n)).toMatchObject({
          unread: true,
          pending_spec_review: true,
          spec_review_reminded: false,
        });
        await markRead(n);
        expect(await inboxRow(n)).toBeUndefined();
      } finally {
        await setWeakUnread(true);
      }
    });

    it("leaves a closed card to T-111", async () => {
      const n = await createIn("Backlog", "closed with a spec");
      await pushSpec(n, alice());
      await moveTo(n, "Shelved");
      await markRead(n);
      expect(await inboxRow(n)).toBeUndefined();
      await comment(n, alice(), "one more");
      expect(await inboxRow(n)).toMatchObject({
        unread: true,
        pending_spec_review: false,
        spec_review_reminded: false,
      });
      await markRead(n);
    });
  });
});
