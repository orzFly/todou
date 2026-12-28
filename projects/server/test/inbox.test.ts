import type { InboxRowState } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AccessibleProjectRow,
  accessibleProjectRows,
  routeInfoOf,
} from "../src/services/access.ts";
import { visibleProjects } from "../src/services/cross-references.ts";
import { groupInbox, inboxRowState } from "../src/services/inbox.ts";
import { readPrefs } from "../src/services/prefs.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Timestamps in the DB carry µs; keep actions >1ms apart so read
 *  positions minted with ms-precision now() can never tie with them. */
const settle = () => new Promise((r) => setTimeout(r, 5));

const PA = "inbox-a";
const PB = "inbox-b";

describe("cross-project inbox T-97", () => {
  let t: TestApp;
  let cookie: string;
  let bob: Awaited<ReturnType<typeof addUserWithToken>>;
  const headers = () => ({ "content-type": "application/json", cookie });

  const inbox = async (
    qs = "",
    who?: Record<string, string>,
  ): Promise<Response> =>
    t.app.request(`/api/me/inbox${qs}`, { headers: who ?? { cookie } });

  const items = async (qs = "", who?: Record<string, string>) => {
    const res = await inbox(qs, who);
    expect(res.status).toBe(200);
    return json(res);
  };

  type Row = {
    number: number;
    project: {
      slug: string;
      viewer_role?: string;
      ref_prefix?: string | null;
    };
    unread?: boolean;
    unread_comments?: number;
    mentions_you?: boolean;
  };

  const rowOf = (page: { items: Row[] }, slug: string, number: number) =>
    page.items.find((i: Row) => i.project.slug === slug && i.number === number);

  async function createIssueAs(
    slug: string,
    who: Record<string, string>,
    title: string,
  ): Promise<number> {
    const res = await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json", ...who },
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).number;
  }

  async function createIssue(slug: string, title: string): Promise<number> {
    return createIssueAs(slug, headers(), title);
  }

  async function comment(
    slug: string,
    number: number,
    who: Record<string, string>,
    body: string,
    component?: unknown,
  ): Promise<Response> {
    return t.app.request(`/api/projects/${slug}/issues/${number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", ...who },
      body: JSON.stringify(component ? { body, component } : { body }),
    });
  }

  async function markRead(slug: string, number: number): Promise<void> {
    await settle();
    const res = await t.app.request(
      `/api/projects/${slug}/issues/${number}/read`,
      { method: "PUT", headers: headers(), body: "{}" },
    );
    expect(res.status).toBe(204);
  }

  type Category = "open" | "closed";
  const statusIds = new Map<string, number>();

  /**
   * First status of `category` in the project that does not remind once,
   * memoized per project. Backlog comes first and reminds once (T-1001),
   * which would retire the pending reasons these tests reopen cards to see.
   */
  async function statusOf(slug: string, category: Category): Promise<number> {
    const key = `${slug}:${category}`;
    const cached = statusIds.get(key);
    if (cached !== undefined) return cached;
    const rows = await json(
      await t.app.request(`/api/projects/${slug}/statuses`, {
        headers: { cookie },
      }),
    );
    const id = rows.find(
      (s: { category: string; remind_once: boolean }) =>
        s.category === category && !s.remind_once,
    ).id as number;
    statusIds.set(key, id);
    return id;
  }

  async function setStatus(
    slug: string,
    number: number,
    category: Category,
  ): Promise<void> {
    const res = await t.app.request(`/api/projects/${slug}/issues/${number}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ status_id: await statusOf(slug, category) }),
    });
    expect(res.status).toBe(200);
  }

  async function pushSpec(
    slug: string,
    number: number,
    who: Record<string, string>,
    message = "v1",
  ): Promise<void> {
    const res = await t.app.request(
      `/api/projects/${slug}/issues/${number}/spec/push`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...who },
        body: JSON.stringify({
          files: [{ path: "design.md", body: `# ${message}` }],
          message,
        }),
      },
    );
    expect(res.status).toBe(200);
  }

  async function ask(
    slug: string,
    number: number,
    who: Record<string, string>,
    body: string,
  ): Promise<number> {
    const res = await comment(slug, number, who, body, {
      type: "questions",
      questions: [
        {
          question: "Pick one",
          options: [{ label: "left" }, { label: "right" }],
        },
      ],
    });
    expect(res.status).toBe(201);
    return (await json(res)).id;
  }

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    for (const [slug, name] of [
      [PA, "Inbox A"],
      [PB, "Inbox B"],
    ] as const) {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name }),
      });
      expect(res.status).toBe(201);
    }
    bob = await addUserWithToken(t.ctx, "inbox-bob");
    for (const slug of [PA, PB]) {
      const res = await t.app.request(
        `/api/projects/${slug}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(res.status).toBe(204);
    }
    // First call mints both frontiers: history up to here never counts.
    const page = await items();
    expect(page.items).toEqual([]);
    expect(page.truncated).toBe(false);
    expect(page.unread_counts).toEqual({});
    await settle();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("collects foreign comments across projects, sorted by recency", async () => {
    const a1 = await createIssue(PA, "strong unread in A");
    const b1 = await createIssue(PB, "strong unread in B");
    await comment(PA, a1, bob.headers, "first");
    await settle();
    await comment(PB, b1, bob.headers, "second");

    const page = await items();
    const rowA = rowOf(page, PA, a1);
    const rowB = rowOf(page, PB, b1);
    expect(rowA).toMatchObject({
      unread: true,
      unread_comments: 1,
      pending_spec_review: false,
      project: { slug: PA, name: "Inbox A" },
    });
    expect(rowB).toMatchObject({ unread: true, unread_comments: 1 });
    // B's comment is newer, so B sorts first.
    expect(page.items.indexOf(rowB)).toBeLessThan(page.items.indexOf(rowA));
    expect(page.unread_counts).toEqual({ [PA]: 1, [PB]: 1 });
    expect(page.truncated).toBe(false);
    const counts = Object.values(page.unread_counts) as number[];
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(page.items.length);

    await markRead(PA, a1);
    await markRead(PB, b1);
  });

  it("omits projects with no inbox rows from unread_counts", async () => {
    const n = await createIssue(PA, "only A is active");
    await comment(PA, n, bob.headers, "for A");

    const page = await items();
    expect(page.unread_counts[PA]).toBe(1);
    expect(PB in page.unread_counts).toBe(false);

    await markRead(PA, n);
  });

  it("my own activity never lands in my inbox", async () => {
    const n = await createIssue(PA, "talking to myself");
    await comment(PA, n, headers(), "note to self");
    expect(rowOf(await items(), PA, n)).toBeUndefined();
  });

  it("event-only activity shows as weak unread; the toggle hides it", async () => {
    const n = await createIssue(PA, "weak unread");
    await settle();
    const res = await t.app.request(`/api/projects/${PA}/issues/${n}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...bob.headers },
      body: JSON.stringify({ title: "weak unread (retitled)" }),
    });
    expect(res.status).toBe(200);

    const row = rowOf(await items(), PA, n);
    expect(row).toMatchObject({ unread: true, unread_comments: 0 });

    const off = await t.app.request("/api/me/prefs", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ show_weak_unread: false }),
    });
    expect(off.status).toBe(200);
    expect(rowOf(await items(), PA, n)).toBeUndefined();

    // Strong unread survives the toggle.
    const strong = await createIssue(PA, "still strong");
    await comment(PA, strong, bob.headers, "loud");
    expect(rowOf(await items(), PA, strong)).toBeDefined();

    const on = await t.app.request("/api/me/prefs", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ show_weak_unread: true }),
    });
    expect(on.status).toBe(200);
    expect(rowOf(await items(), PA, n)).toBeDefined();

    await markRead(PA, n);
    await markRead(PA, strong);
  });

  it("a card someone else opened outlives the weak toggle (T-151)", async () => {
    const n = await createIssueAs(PA, bob.headers, "bob's brand-new card");

    const off = await t.app.request("/api/me/prefs", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ show_weak_unread: false }),
    });
    expect(off.status).toBe(200);
    // Nobody has replied yet — the top post is the single unread comment,
    // and that is what keeps the row out of the weak-unread bucket.
    expect(rowOf(await items(), PA, n)).toMatchObject({
      unread: true,
      unread_comments: 1,
    });

    await markRead(PA, n);
    expect(rowOf(await items(), PA, n)).toBeUndefined();

    const on = await t.app.request("/api/me/prefs", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ show_weak_unread: true }),
    });
    expect(on.status).toBe(200);
    expect(rowOf(await items(), PA, n)).toBeUndefined();
  });

  it("per-issue read position beats the frontier", async () => {
    const n = await createIssue(PB, "read then poked again");
    await comment(PB, n, bob.headers, "one");
    await markRead(PB, n);
    expect(rowOf(await items(), PB, n)).toBeUndefined();

    await comment(PB, n, bob.headers, "two");
    const row = rowOf(await items(), PB, n);
    expect(row).toMatchObject({ unread: true, unread_comments: 1 });
    await markRead(PB, n);
  });

  it("closed issues with unread activity still show", async () => {
    const n = await createIssue(PA, "closed but unread");
    await comment(PA, n, bob.headers, "closing note");
    await setStatus(PA, n, "closed");

    const row = rowOf(await items(), PA, n);
    expect(row).toMatchObject({ unread: true, status: { category: "closed" } });
    await markRead(PA, n);
  });

  it("specs pushed by others await my review; my own never do", async () => {
    const n = await createIssue(PA, "spec by bob");
    await pushSpec(PA, n, bob.headers);

    let row = rowOf(await items(), PA, n);
    expect(row).toMatchObject({ pending_spec_review: true });

    // Bob pushed it, so bob's own inbox must not call it pending — and
    // with nothing else foreign to bob on this issue, it's absent.
    const bobPage = await items("", bob.headers);
    expect(rowOf(bobPage, PA, n)).toBeUndefined();

    // A verdict clears the pending state (approve; the review event is
    // mine, so no new unread either).
    const review = await t.app.request(
      `/api/projects/${PA}/issues/${n}/spec/reviews`,
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ version: 1, verdict: "approve" }),
      },
    );
    expect(review.status).toBe(201);
    await markRead(PA, n);
    row = rowOf(await items(), PA, n);
    expect(row).toBeUndefined();
  });

  it("open questions pull an issue in until answered", async () => {
    const n = await createIssue(PB, "question for alice");
    const commentId = await ask(PB, n, bob.headers, "which way?");

    let row = rowOf(await items(), PB, n);
    expect(row).toMatchObject({ open_questions: 1 });

    const answer = await t.app.request(
      `/api/projects/${PB}/issues/${n}/comments/${commentId}/answers`,
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ answers: [{ key: "q1", selected: [0] }] }),
      },
    );
    expect(answer.status).toBe(201);
    await markRead(PB, n);
    row = rowOf(await items(), PB, n);
    expect(row).toBeUndefined();
  });

  it("closing an issue retires a spec waiting for my review (T-111)", async () => {
    const n = await createIssue(PA, "spec then closed");
    await pushSpec(PA, n, bob.headers);
    expect(rowOf(await items(), PA, n)).toMatchObject({
      pending_spec_review: true,
    });

    await setStatus(PA, n, "closed");
    // Reading clears the unread left by bob's push; the pending review is
    // then the only reason left, and closing has retired it.
    await markRead(PA, n);
    expect(rowOf(await items(), PA, n)).toBeUndefined();

    // The exception: a genuinely new comment brings the issue back — but it
    // no longer claims to be waiting for a review.
    await comment(PA, n, bob.headers, "one more thought");
    expect(rowOf(await items(), PA, n)).toMatchObject({
      unread: true,
      unread_comments: 1,
      pending_spec_review: false,
    });
    await markRead(PA, n);

    // Still unreviewed on the issue itself — only its claim on the inbox
    // went away, and reopening restores it.
    await setStatus(PA, n, "open");
    expect(rowOf(await items(), PA, n)).toMatchObject({
      pending_spec_review: true,
    });
    await setStatus(PA, n, "closed");
    await markRead(PA, n);
  });

  it("closing an issue retires its open questions (T-111)", async () => {
    const n = await createIssue(PB, "question then closed");
    await ask(PB, n, bob.headers, "still relevant?");
    expect(rowOf(await items(), PB, n)).toMatchObject({ open_questions: 1 });

    await setStatus(PB, n, "closed");
    await markRead(PB, n);
    expect(rowOf(await items(), PB, n)).toBeUndefined();

    // Unanswered all along: the row reports the question truthfully when a
    // new comment pulls the issue back in, it just cannot pull on its own.
    await comment(PB, n, bob.headers, "ping");
    expect(rowOf(await items(), PB, n)).toMatchObject({
      open_questions: 1,
      unread_comments: 1,
    });
    await markRead(PB, n);
    expect(rowOf(await items(), PB, n)).toBeUndefined();
  });

  it("a closed issue's pending rows stay gone with weak unread on (T-111)", async () => {
    // show_weak_unread defaults to on, but the toggle must not resurrect
    // what closing retired: with the spec/question reasons neutralized,
    // there has to be real unread activity behind every closed row.
    const n = await createIssue(PA, "closed, weak toggle on");
    await pushSpec(PA, n, bob.headers);
    await ask(PA, n, bob.headers, "worth finishing?");
    await setStatus(PA, n, "closed");
    await markRead(PA, n);

    for (const on of [true, false, true]) {
      const res = await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ show_weak_unread: on }),
      });
      expect(res.status).toBe(200);
      expect(rowOf(await items(), PA, n)).toBeUndefined();
    }
  });

  it("scopes to explicit projects and 404s on unknown or foreign slugs", async () => {
    const a = await createIssue(PA, "scoped A");
    const b = await createIssue(PB, "scoped B");
    await comment(PA, a, bob.headers, "ping");
    await comment(PB, b, bob.headers, "ping");

    const scoped = await items(`?projects=${PA}`);
    expect(rowOf(scoped, PA, a)).toBeDefined();
    expect(rowOf(scoped, PB, b)).toBeUndefined();

    expect((await inbox("?projects=nope")).status).toBe(404);

    // A project the caller is no member of is indistinguishable from a
    // missing one — checked as a plain user, since the cookie account is
    // the instance admin and legitimately sees everything.
    const carol = await addUserWithToken(t.ctx, "inbox-carol");
    expect((await inbox(`?projects=${PA}`, carol.headers)).status).toBe(404);
    expect((await inbox("?projects=nope", carol.headers)).status).toBe(404);

    await markRead(PA, a);
    await markRead(PB, b);
  });

  it("sends what waits on the reader past the limit, and the newest of the rest (T-1193)", async () => {
    const asked = await createIssue(PB, "asked long ago");
    await ask(PB, asked, bob.headers, "Which?");
    await settle();
    const pushed = await createIssue(PB, "pushed long ago");
    await pushSpec(PB, pushed, bob.headers);
    const news: number[] = [];
    for (let i = 0; i < 3; i++) {
      await settle();
      const n = await createIssue(PB, `news ${i}`);
      await comment(PB, n, bob.headers, "news");
      news.unshift(n);
    }
    const cut = async (limit: number) => {
      const page = await items(`?limit=${limit}&projects=${PB}`);
      return {
        rows: page.items.map((i: { number: number }) => i.number),
        truncated: page.truncated,
        // What the page cannot say itself, it says of a project cut short.
        told: PB in page.unread_comments_by_reason,
        count: page.unread_counts[PB],
      };
    };
    const short = { truncated: true, told: true, count: 5 };
    expect(await cut(3)).toEqual({
      ...short,
      rows: [news[0], pushed, asked],
    });
    expect(await cut(1)).toEqual({ ...short, rows: [pushed, asked] });
    expect(await cut(5)).toEqual({
      truncated: false,
      told: false,
      count: 5,
      rows: [...news, pushed, asked],
    });
    // Over the limit by what waits alone, and nothing left out.
    for (const n of news) await markRead(PB, n);
    expect(await cut(1)).toEqual({
      truncated: false,
      told: false,
      count: 2,
      rows: [pushed, asked],
    });
    for (const n of [asked, pushed]) await setStatus(PB, n, "closed");
    for (const n of [asked, pushed]) await markRead(PB, n);
  });

  it("counts before the per-project limit and derives truncation from counts", async () => {
    const nums: number[] = [];
    for (let i = 0; i < 3; i++) {
      const n = await createIssue(PB, `bulk ${i}`);
      await comment(PB, n, bob.headers, `noise ${i}`);
      await settle();
      nums.push(n);
    }

    const page = await items("?limit=2");
    const pbRows = page.items.filter(
      (i: { project: { slug: string } }) => i.project.slug === PB,
    );
    expect(pbRows).toHaveLength(2);
    expect(page.unread_counts[PB]).toBe(3);
    const limitedCounts = Object.values(page.unread_counts) as number[];
    expect(page.truncated).toBe(limitedCounts.some((n) => n > 2));
    expect(page.truncated).toBe(true);
    // Newest two of the three survive the cut.
    expect(pbRows.map((r: { number: number }) => r.number)).toEqual([
      nums[2],
      nums[1],
    ]);

    const full = await items();
    expect(full.truncated).toBe(false);
    expect(full.unread_counts[PB]).toBe(3);
    // What the three have unread together, the one cut off among them (T-1140).
    const said = full.items
      .filter((i: { project: { slug: string } }) => i.project.slug === PB)
      .reduce(
        (sum: number, i: { unread_comments: number }) =>
          sum + i.unread_comments,
        0,
      );
    expect(said).toBe(3);
    expect(page.unread_comment_counts[PB]).toBe(said);
    expect(full.unread_comment_counts[PB]).toBe(said);
    const fullCounts = Object.values(full.unread_counts) as number[];
    expect(fullCounts.reduce((sum, n) => sum + n, 0)).toBe(full.items.length);
    expect(full.truncated).toBe(fullCounts.some((n) => n > 50));
    // Read up to when this was read (T-1158), and no further.
    await settle();
    await comment(PB, nums[0] as number, bob.headers, "since");
    await settle();
    const swept = await t.app.request("/api/me/read", {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ projects: [PB], up_to: full.as_of[PB] }),
    });
    expect(swept.status).toBe(200);
    const after = await items();
    expect(after.unread_counts[PB]).toBe(1);
    expect(after.unread_comment_counts[PB]).toBe(1);
    for (const n of nums) await markRead(PB, n);
    expect((await items()).as_of[PB]).toBeUndefined();
  });

  describe("a mention is a reason of its own (T-373)", () => {
    const PM = "inbox-mention";

    beforeAll(async () => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug: PM, name: "Inbox Mention" }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${PM}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);
      // Mints bob's frontier before any fixture exists.
      await items("", bob.headers);
      // These fixtures are judged through BOB's eyes, and the point of the
      // first two is that a mention survives his weak-unread toggle — so
      // his toggle has to actually be off, not sitting on the default.
      const weak = await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ show_weak_unread: false }),
      });
      expect(weak.status).toBe(200);
      await settle();
    });

    it("keeps a mention-only card with weak unread off, flagged", async () => {
      // Bob's own card, read, then edited by alice to carry @bob: no new
      // comment, no event — the row is the only witness.
      const n = await createIssueAs(PM, bob.headers, "mention only");
      await settle();
      await markReadAs(PM, n, bob.headers);

      const res = await t.app.request(`/api/projects/${PM}/issues/${n}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ body: "now with @inbox-bob inside" }),
      });
      expect(res.status).toBe(200);
      await settle();

      const weakOff = await items("", bob.headers);
      const row = rowOf(weakOff, PM, n);
      expect(row).toBeDefined();
      expect(row?.mentions_you).toBe(true);
      // A mention is not a comment.
      expect(row?.unread_comments).toBe(0);
    });

    it("never flags a self-mention, though the row is recorded (T-576)", async () => {
      // Bob's own card, read, then bob edits @bob into it: with weak unread
      // off, the mention row is the only thing that could bring it back.
      const n = await createIssueAs(PM, bob.headers, "self mention");
      await settle();
      await markReadAs(PM, n, bob.headers);
      const res = await t.app.request(`/api/projects/${PM}/issues/${n}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ body: "note to @inbox-bob" }),
      });
      expect(res.status).toBe(200);
      await settle();
      expect(rowOf(await items("", bob.headers), PM, n)).toBeUndefined();
    });

    it("keeps the row after the card closes, where questions do not", async () => {
      const n = await createIssueAs(PM, bob.headers, "closed with mention");
      const asked = await createIssueAs(
        PM,
        bob.headers,
        "closed with question",
      );
      await ask(PM, asked, headers(), "which half?");
      await setStatus(PM, asked, "closed");
      // Read past everything, including the close event itself: the card's
      // only would-be reason is the pending question T-111 retires on close.
      await markReadAs(PM, asked, bob.headers);
      await setStatus(PM, n, "closed");
      const res = await t.app.request(`/api/projects/${PM}/issues/${n}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ body: "hey @inbox-bob" }),
      });
      expect(res.status).toBe(200);
      await settle();

      const page = await items("", bob.headers);
      expect(rowOf(page, PM, n)).toBeDefined();
      // T-111's retirement of pending reasons is untouched.
      expect(rowOf(page, PM, asked)).toBeUndefined();
    });

    it("a mention on a muted card still reaches the inbox", async () => {
      const n = await createIssueAs(PM, bob.headers, "muted but mentioned");
      const mute = await t.app.request(`/api/projects/${PM}/issues/${n}/mute`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ mode: "forever" }),
      });
      expect(mute.status).toBe(204);
      await settle();

      const res = await t.app.request(`/api/projects/${PM}/issues/${n}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ body: "still @inbox-bob here" }),
      });
      expect(res.status).toBe(200);
      await settle();

      const page = await items("", bob.headers);
      const row = rowOf(page, PM, n);
      expect(row).toBeDefined();
      expect(row?.mentions_you).toBe(true);
    });

    afterAll(async () => {
      // Hand bob's toggle back: later describes read his real prefs.
      await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ show_weak_unread: true }),
      });
    });

    /** markRead scoped to this describe's helper shape. */
    async function markReadAs(
      slug: string,
      number: number,
      who: Record<string, string>,
    ) {
      await settle();
      const res = await t.app.request(
        `/api/projects/${slug}/issues/${number}/read`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", ...who },
          body: "{}",
        },
      );
      expect(res.status).toBe(204);
    }
  });
  // The SSE path judges one card at a time (T-273) while the list scans a
  // project. Two fetches, one rule — so the test that matters is not what
  // either answers, but that they never disagree. Since T-275 the single
  // path returns the whole row rather than a boolean, and clients compare it
  // field by field against the list's, so the agreement is checked field by
  // field too: a mismatch on any one of them reads as a badge that refuses
  // to move, or as a refetch on every event.
  describe("inboxRowState agrees with the list, field for field (T-275)", () => {
    // Its own project: an unreviewed spec is in everyone's inbox regardless
    // of read state, so these fixtures would follow later tests around.
    const PC = "inbox-judge";
    let project: AccessibleProjectRow;

    async function markReadAs(
      slug: string,
      number: number,
      who: Record<string, string>,
    ): Promise<void> {
      await settle();
      const res = await t.app.request(
        `/api/projects/${slug}/issues/${number}/read`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", ...who },
          body: "{}",
        },
      );
      expect(res.status).toBe(204);
    }

    async function setWeakUnread(on: boolean): Promise<void> {
      const res = await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ show_weak_unread: on }),
      });
      expect(res.status).toBe(200);
    }

    /** The nine deciding fields of the list's row, or null when it has none. */
    function listFingerprint(
      page: {
        items: {
          number: number;
          project: { slug: string };
          updated_at: string;
          unread: boolean;
          unread_comments: number;
          pending_spec_review: boolean;
          open_questions: number;
          mentions_you: boolean;
          unblocked: boolean;
          spec_review_reminded: boolean;
          questions_reminded: boolean;
        }[];
      },
      number: number,
    ): InboxRowState | null {
      const row = page.items.find(
        (i) => i.project.slug === PC && i.number === number,
      );
      if (row === undefined) return null;
      return {
        updated_at: row.updated_at,
        unread: row.unread,
        unread_comments: row.unread_comments,
        pending_spec_review: row.pending_spec_review,
        open_questions: row.open_questions,
        mentions_you: row.mentions_you,
        unblocked: row.unblocked,
        spec_review_reminded: row.spec_review_reminded,
        questions_reminded: row.questions_reminded,
      };
    }

    /** Both paths' row for each card, for bob, as they stand right now. */
    async function fingerprints(
      numbers: number[],
    ): Promise<
      Record<
        number,
        { list: InboxRowState | null; single: InboxRowState | null }
      >
    > {
      const page = await items("", bob.headers);
      const db = await t.ctx.router.forProject(routeInfoOf(project));
      const prefs = await readPrefs(t.ctx.router.system(), bob.user.id);
      const visible = await visibleProjects(t.ctx, bob.user);
      const out: Record<
        number,
        { list: InboxRowState | null; single: InboxRowState | null }
      > = {};
      for (const n of numbers) {
        out[n] = {
          list: listFingerprint(page, n),
          single: await inboxRowState(
            t.ctx.router.system(),
            db,
            project,
            bob.user,
            n,
            prefs,
            visible,
          ),
        };
      }
      return out;
    }

    /** Every card's two answers agree, and presence is what was expected. */
    async function expectAgreement(
      expected: Record<number, boolean>,
    ): Promise<
      Record<
        number,
        { list: InboxRowState | null; single: InboxRowState | null }
      >
    > {
      const seen = await fingerprints(Object.keys(expected).map(Number));
      for (const [key, present] of Object.entries(expected)) {
        const number = Number(key);
        const { list, single } = seen[number] as {
          list: InboxRowState | null;
          single: InboxRowState | null;
        };
        expect({ number, single }).toEqual({ number, single: list });
        expect({ number, present: single !== null }).toEqual({
          number,
          present,
        });
      }
      return seen;
    }

    beforeAll(async () => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug: PC, name: "Inbox Judge" }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${PC}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);

      // Mints bob's frontier here before any fixture exists; without it
      // every card below would be dated before his epoch and read on
      // arrival.
      await items("", bob.headers);
      await settle();

      const rows = await accessibleProjectRows(t.ctx, bob.user);
      const row = rows.find((r) => r.slug === PC);
      if (!row) throw new Error(`bob cannot read ${PC}`);
      project = row;
    });

    it("covers every reason a card is in or out", async () => {
      // Alice is the foreign actor here; bob is the reader being judged.
      const unreadComment = await createIssue(PC, "alice wrote to bob");
      await comment(PC, unreadComment, headers(), "for bob");

      const ownActivity = await createIssueAs(PC, bob.headers, "bob's own");
      await comment(PC, ownActivity, bob.headers, "note to self");

      const closedQuestion = await createIssue(PC, "asked, then closed");
      await ask(PC, closedQuestion, headers(), "still worth it?");
      await setStatus(PC, closedQuestion, "closed");
      await markReadAs(PC, closedQuestion, bob.headers);

      const specForBob = await createIssue(PC, "spec awaiting bob");
      await pushSpec(PC, specForBob, headers());

      const specByBob = await createIssueAs(PC, bob.headers, "bob's own spec");
      await pushSpec(PC, specByBob, bob.headers);

      const trashed = await createIssue(PC, "unread, then deleted");
      await comment(PC, trashed, headers(), "about to vanish");
      const gone = await t.app.request(
        `/api/projects/${PC}/issues/${trashed}`,
        { method: "DELETE", headers: headers() },
      );
      expect(gone.status).toBe(204);

      const seen = await expectAgreement({
        [unreadComment]: true,
        [ownActivity]: false,
        [closedQuestion]: false,
        [specForBob]: true,
        [specByBob]: false,
        [trashed]: false,
      });

      // Agreement alone would also hold if both paths reported zeroes, so
      // the two reasons a row exists are pinned to their actual values.
      expect(seen[unreadComment]?.single).toMatchObject({
        unread: true,
        // The card opened by someone else counts as the first of them
        // (T-151), and the comment on it as the second.
        unread_comments: 2,
        pending_spec_review: false,
        open_questions: 0,
      });
      expect(seen[specForBob]?.single).toMatchObject({
        pending_spec_review: true,
      });

      await markReadAs(PC, unreadComment, bob.headers);
      await markReadAs(PC, specForBob, bob.headers);
    });

    // Reminding once (T-1001) is the one reason the list computes with a
    // query of its own, so both paths are compared before the read, after
    // it, with something else holding the row, and after a new version.
    it("agrees on a spec in a status that reminds once (T-1001)", async () => {
      const statusRows = (await json(
        await t.app.request(`/api/projects/${PC}/statuses`, {
          headers: { cookie },
        }),
      )) as { id: number; name: string; remind_once: boolean }[];
      const backlog = statusRows.find((s) => s.name === "Backlog");
      expect(backlog?.remind_once).toBe(true);

      const card = await createIssue(PC, "spec waiting in Backlog");
      const moved = await t.app.request(`/api/projects/${PC}/issues/${card}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ status_id: backlog?.id }),
      });
      expect(moved.status).toBe(200);
      await pushSpec(PC, card, headers());

      const before = await expectAgreement({ [card]: true });
      expect(before[card]?.single).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: false,
      });

      await markReadAs(PC, card, bob.headers);
      await expectAgreement({ [card]: false });

      await settle();
      expect((await comment(PC, card, headers(), "meanwhile")).status).toBe(
        201,
      );
      const held = await expectAgreement({ [card]: true });
      expect(held[card]?.single).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: true,
      });

      await pushSpec(PC, card, headers(), "v2");
      const again = await expectAgreement({ [card]: true });
      expect(again[card]?.single).toMatchObject({
        pending_spec_review: true,
        spec_review_reminded: false,
      });

      await markReadAs(PC, card, bob.headers);
    });

    // The one place the fingerprint's fields do not come from one source:
    // `pending_spec_review` is the keep-check's value, `open_questions` is
    // the raw column, because that is what the list's InboxItem carries.
    // A closed card with both an unreviewed foreign spec and unanswered
    // questions is where the two spellings visibly differ, so an
    // implementation that zeroed both would pass every other case here.
    it("keeps open_questions raw on a closed card that stays in", async () => {
      const closed = await createIssue(PC, "closed, asked, then answered to");
      await ask(PC, closed, headers(), "still open?");
      await pushSpec(PC, closed, headers());
      await setStatus(PC, closed, "closed");
      await markReadAs(PC, closed, bob.headers);
      // A foreign comment after the read position is the only reason a
      // closed card is still in the inbox (T-111).
      await settle();
      expect((await comment(PC, closed, headers(), "one more")).status).toBe(
        201,
      );

      const seen = await expectAgreement({ [closed]: true });
      expect(seen[closed]?.single).toMatchObject({
        unread: true,
        unread_comments: 1,
        // Retired by closing, so the reader is not sent to review it.
        pending_spec_review: false,
        // Still on the row, and still what the list reports.
        open_questions: 1,
      });

      await markReadAs(PC, closed, bob.headers);
    });

    // The premise of the "mark stale, do not refetch" branch: content edits
    // move `updated_at` and unpaired timeline entries do not, so the client
    // can tell "the row's card changed" from "nothing about the row changed".
    it("moves updated_at on a label change but not on a comment edit", async () => {
      const card = await createIssue(PC, "watch its updated_at");
      const commentId = (await json(
        await comment(PC, card, headers(), "first"),
      )) as { id: number };
      await settle();

      const before = await expectAgreement({ [card]: true });
      const label = (await json(
        await t.app.request(`/api/projects/${PC}/labels`, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ name: "watched", color: "#336699" }),
        }),
      )) as { id: number };
      await settle();
      const labelled = await t.app.request(
        `/api/projects/${PC}/issues/${card}`,
        {
          method: "PATCH",
          headers: headers(),
          body: JSON.stringify({ label_ids: [label.id] }),
        },
      );
      expect(labelled.status).toBe(200);

      const afterLabel = await expectAgreement({ [card]: true });
      expect(afterLabel[card]?.single?.updated_at).not.toBe(
        before[card]?.single?.updated_at,
      );

      await settle();
      const edited = await t.app.request(
        `/api/projects/${PC}/issues/${card}/comments/${commentId.id}`,
        {
          method: "PATCH",
          headers: headers(),
          body: JSON.stringify({ body: "first, revised" }),
        },
      );
      expect(edited.status).toBe(200);

      const afterEdit = await expectAgreement({ [card]: true });
      expect(afterEdit[card]?.single?.updated_at).toBe(
        afterLabel[card]?.single?.updated_at,
      );

      await markReadAs(PC, card, bob.headers);
    });

    it("follows show_weak_unread on an open and a closed card", async () => {
      // Event-only news on a card bob has already read: the weak-unread
      // state the toggle governs. The closed one is the same shape after
      // T-111 has retired its other reasons — measured semantics, not a bug.
      const open = await createIssue(PC, "read, then retitled");
      const closed = await createIssue(PC, "read, then closed");
      await markReadAs(PC, open, bob.headers);
      await markReadAs(PC, closed, bob.headers);
      await settle();

      const retitle = await t.app.request(
        `/api/projects/${PC}/issues/${open}`,
        {
          method: "PATCH",
          headers: headers(),
          body: JSON.stringify({ title: "read, then retitled (again)" }),
        },
      );
      expect(retitle.status).toBe(200);
      await setStatus(PC, closed, "closed");

      for (const on of [true, false, true]) {
        await setWeakUnread(on);
        await expectAgreement({ [open]: on, [closed]: on });
      }

      await setWeakUnread(true);
      await markReadAs(PC, open, bob.headers);
      await markReadAs(PC, closed, bob.headers);
    });

    it("says null for a number nobody ever used", async () => {
      const db = await t.ctx.router.forProject(routeInfoOf(project));
      const prefs = await readPrefs(t.ctx.router.system(), bob.user.id);
      const visible = await visibleProjects(t.ctx, bob.user);
      expect(
        await inboxRowState(
          t.ctx.router.system(),
          db,
          project,
          bob.user,
          999_999,
          prefs,
          visible,
        ),
      ).toBeNull();
    });
  });

  // With weak unread hidden, discovery skips the event scan (T-278). That is
  // derived from `inboxKeepCheck`, not enforced by it: the day a new keep
  // reason depends on an event, the trimmed path starts losing rows and
  // nothing says so. So what is pinned here is not which cards are in the
  // page — it is that the two discovery paths cannot disagree. Add such a
  // reason (T-279 is next door) and this test goes red, instead of a badge
  // that quietly stops lighting up.
  describe("trimming discovers the same page (T-278)", () => {
    const PT = "inbox-trim";
    let project: AccessibleProjectRow;

    /**
     * The page one discovery path produces. `showWeakUnread` stays false —
     * the trimmed setting — while `includeEventScan` varies, which is a safe
     * combination by construction: a wider candidate set, the same rules.
     */
    async function page(includeEventScan: boolean, limit: number) {
      const db = await t.ctx.router.forProject(routeInfoOf(project));
      const visible = await visibleProjects(t.ctx, bob.user);
      // When each was read is all that two of them may differ in.
      const { asOf: _, ...read } = await groupInbox(
        t.ctx,
        db,
        [project],
        bob.user,
        limit,
        false,
        includeEventScan,
        visible,
        new Set<number>(),
      );
      return read;
    }

    beforeAll(async () => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug: PT, name: "Inbox Trim" }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${PT}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);

      // Mints bob's frontier before any fixture exists, as above.
      await items("", bob.headers);
      await settle();

      const rows = await accessibleProjectRows(t.ctx, bob.user);
      const row = rows.find((r) => r.slug === PT);
      if (!row) throw new Error(`bob cannot read ${PT}`);
      project = row;
    });

    it("agrees on rows, counters, order and counts across limits", async () => {
      // One card per reason a card stays, so an equal comparison is a
      // comparison of something. Alice is the foreign actor, bob the reader.
      const foreignComment = await createIssueAs(PT, bob.headers, "bob asked");
      await comment(PT, foreignComment, headers(), "alice answered");
      await settle();

      const foreignOpened = await createIssue(PT, "alice opened this"); // T-151
      await settle();

      const specCard = await createIssueAs(PT, bob.headers, "bob's card");
      await pushSpec(PT, specCard, headers());
      await settle();

      const questionCard = await createIssueAs(PT, bob.headers, "bob's other");
      await ask(PT, questionCard, headers(), "which one?");
      await settle();

      const closedLoud = await createIssueAs(PT, bob.headers, "closed, loud");
      await setStatus(PT, closedLoud, "closed");
      await comment(PT, closedLoud, headers(), "one more thing");
      await settle();

      // Cards whose only news is an event: bob's own, retitled by alice. The
      // trimmed path never turns them up; the wide path turns them up and
      // drops them at the keep-check. Both pages must come out without them.
      for (let i = 0; i < 3; i++) {
        const n = await createIssueAs(PT, bob.headers, `event only ${i}`);
        const res = await t.app.request(`/api/projects/${PT}/issues/${n}`, {
          method: "PATCH",
          headers: headers(),
          body: JSON.stringify({ title: `event only ${i}, retitled` }),
        });
        expect(res.status).toBe(200);
      }
      await settle();

      async function datedAt(number: number): Promise<string> {
        const row = (await page(false, 50)).items.find(
          (i) => i.number === number,
        );
        if (!row) throw new Error(`card ${number} left the trimmed page`);
        return row.last_activity_at;
      }
      const beforeRef = await datedAt(foreignComment);

      // A `referenced` event is the one kind of foreign news that lands on a
      // card without touching its `updated_at` (services/resolve-pass.ts), so
      // nothing but the event scan can date it. It is what keeps the
      // comparison below from being a tautology.
      await comment(PT, foreignOpened, headers(), `see #${foreignComment}`);
      await settle();

      // The assertion of this test, first so that it is the one a broken
      // derivation reports: one generous limit and one that cuts. Order
      // inside a slice comes from `last_activity_at`, so the truncating run
      // is where a timestamp the trimmed path failed to find surfaces as a
      // different row being dropped.
      for (const limit of [50, 2]) {
        expect(await page(false, limit)).toEqual(await page(true, limit));
      }
      expect((await page(false, 2)).counts.get(PT)).toBeGreaterThan(2);

      // The rest only establishes that the pages compared above had the
      // fixtures in them. Update these if a keep reason changes; the loop
      // above is the one that must not be relaxed.
      expect(
        (await page(true, 50)).items.map((i) => i.number).sort((a, b) => a - b),
      ).toEqual(
        [
          foreignComment,
          foreignOpened,
          specCard,
          questionCard,
          closedLoud,
        ].sort((a, b) => a - b),
      );
      expect((await datedAt(foreignComment)).localeCompare(beforeRef)).toBe(1);
    });
  });

  it("works for machine accounts without special casing", async () => {
    const agent = await addUserWithToken(t.ctx, "inbox-agent", {
      kind: "machine",
      ownerId: bob.user.id,
    });
    const member = await t.app.request(
      `/api/projects/${PA}/members/${agent.user.id}`,
      {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({ role: "reader" }),
      },
    );
    expect(member.status).toBe(204);

    const page = await items("", agent.headers);
    expect(page.items).toEqual([]);

    const n = await createIssue(PA, "for the agent");
    await comment(PA, n, headers(), "alice speaking");
    const after = await items("", agent.headers);
    expect(rowOf(after, PA, n)).toBeDefined();
  });

  it("names each row's project with its icon", async () => {
    const form = new FormData();
    form.set(
      "file",
      new File(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])],
        "icon.png",
        { type: "image/png" },
      ),
    );
    const uploaded = await t.app.request(`/api/projects/${PA}/icon`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(uploaded.status).toBe(200);
    const { icon_url } = await json(uploaded);

    const n = await createIssue(PA, "project icon in inbox");
    await comment(PA, n, bob.headers, "ping");
    await settle();

    expect(rowOf(await items(), PA, n)?.project).toMatchObject({ icon_url });
    await markRead(PA, n);
  });

  it("says what the caller is in each row's project (T-1088)", async () => {
    const reader = await addUserWithToken(t.ctx, "inbox-reader");
    const member = await t.app.request(
      `/api/projects/${PA}/members/${reader.user.id}`,
      {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({ role: "reader" }),
      },
    );
    expect(member.status).toBe(204);
    await items("", reader.headers);
    const n = await createIssue(PA, "whose row is it");
    await comment(PA, n, headers(), "for both of them");
    await comment(PA, n, bob.headers, "and for the admin");
    await settle();

    const roleIn = async (query: string, as?: Record<string, string>) =>
      rowOf(await items(query, as), PA, n)?.project.viewer_role;
    expect(await roleIn("", bob.headers)).toBe("writer");
    expect(await roleIn("", reader.headers)).toBe("reader");
    // An instance admin is one everywhere.
    expect(await roleIn("")).toBe("admin");
    // The other way in: projects named in the request.
    expect(await roleIn(`?projects=${PA}`, reader.headers)).toBe("reader");
    await markRead(PA, n);
  });

  it("says how each row's number is written, project by project (T-1091)", async () => {
    const a = await createIssue(PA, "a number with a prefix");
    const b = await createIssue(PB, "a number without one");
    await comment(PA, a, bob.headers, "ping");
    await comment(PB, b, bob.headers, "ping");
    await settle();
    const setPrefix = async (prefix: string | null) => {
      const res = await t.app.request(`/api/projects/${PA}/references/format`, {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({ prefix }),
      });
      expect(res.status).toBe(200);
    };
    const said = async () => {
      const page = await items();
      return [
        rowOf(page, PA, a)?.project.ref_prefix,
        rowOf(page, PB, b)?.project.ref_prefix,
      ];
    };

    expect(await said()).toEqual([null, null]);
    await setPrefix("INA");
    expect(await said()).toEqual(["INA", null]);
    // The newest wins, and taking it away is said as well.
    await setPrefix("INB");
    expect(await said()).toEqual(["INB", null]);
    await setPrefix(null);
    expect(await said()).toEqual([null, null]);
    await markRead(PA, a);
    await markRead(PB, b);
  });

  it("scopes by project id and by a slug the project has retired", async () => {
    const seat = async (slug: string) => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name: slug }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${slug}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);
      return (await json(created)).id as number;
    };
    const byIdSlug = "inbox-by-id";
    const retired = "inbox-retired";
    const current = "inbox-retired-now";
    const outside = "inbox-outside";
    const byId = await seat(byIdSlug);
    await seat(retired);
    await seat(outside);
    const renamed = await t.app.request(`/api/projects/${retired}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ slug: current }),
    });
    expect(renamed.status).toBe(200);
    // Mints a frontier in each new project before any activity exists, the
    // same bootstrap beforeAll does for PA and PB.
    await items();
    await settle();

    const rows: [string, number][] = [];
    for (const slug of [byIdSlug, current, outside]) {
      const number = await createIssue(slug, `needs attention in ${slug}`);
      expect((await comment(slug, number, bob.headers, "ping")).status).toBe(
        201,
      );
      rows.push([slug, number]);
    }
    await settle();

    // One ref off the first rung of the ladder and one off the third, in a
    // single query.
    const page = await items(`?projects=${byId},${retired}`);
    expect(rowOf(page, byIdSlug, rows[0]?.[1] as number)).toBeDefined();
    expect(rowOf(page, current, rows[1]?.[1] as number)).toBeDefined();
    expect(rowOf(page, outside, rows[2]?.[1] as number)).toBeUndefined();

    for (const [slug, number] of rows) await markRead(slug, number);
  });

  describe("spec withdrawal inbox regressions (T-428)", () => {
    const PW = "inbox-withdraw";
    let ownerLogin: string;

    const weakUnread = async (on: boolean) => {
      const res = await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ show_weak_unread: on }),
      });
      expect(res.status).toBe(200);
    };

    const withdraw = async (number: number) => {
      await settle();
      const res = await t.app.request(
        `/api/projects/${PW}/issues/${number}/spec/withdraw`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...bob.headers },
          body: JSON.stringify({
            version: 1,
            reason: `Reworking @${ownerLogin}`,
          }),
        },
      );
      expect(res.status).toBe(200);
      expect(await json(res)).toMatchObject({ review_status: "withdrawn" });
    };

    const listRow = async (number: number) => {
      const res = await t.app.request(
        `/api/projects/${PW}/issues?numbers=${number}`,
        { headers: headers() },
      );
      expect(res.status).toBe(200);
      return (await json(res)).items[0];
    };

    beforeAll(async () => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug: PW, name: "Withdrawal inbox" }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${PW}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);
      const me = await t.app.request("/api/me", { headers: headers() });
      expect(me.status).toBe(200);
      ownerLogin = (await json(me)).login;
      await items();
      await settle();
    });

    it.each([false, true])(
      "withdrawal clears pending review with weak unread %s (T-428)",
      async (showWeakUnread) => {
        await weakUnread(showWeakUnread);
        try {
          const number = await createIssue(PW, "withdraw pending review");
          await pushSpec(PW, number, bob.headers);
          await markRead(PW, number);
          expect(rowOf(await items(), PW, number)).toMatchObject({
            unread: false,
            unread_comments: 0,
            pending_spec_review: true,
          });

          await withdraw(number);
          const row = rowOf(await items(), PW, number);
          if (showWeakUnread) {
            expect(row).toMatchObject({
              unread: true,
              unread_comments: 0,
              pending_spec_review: false,
              mentions_you: false,
            });
          } else {
            expect(row).toBeUndefined();
          }
          expect(await listRow(number)).toMatchObject({
            unread: true,
            unread_comments: 0,
            spec_review_status: "withdrawn",
          });
          await markRead(PW, number);
          expect(rowOf(await items(), PW, number)).toBeUndefined();
        } finally {
          await weakUnread(true);
        }
      },
    );

    it.each(["comment", "mention", "question", "strong event"] as const)(
      "withdrawal preserves an unrelated %s with weak unread off (T-428)",
      async (reason) => {
        await weakUnread(false);
        try {
          const number = await createIssue(PW, `withdraw with ${reason}`);
          await pushSpec(PW, number, bob.headers);
          await markRead(PW, number);
          if (reason === "question") {
            await ask(PW, number, bob.headers, "Which direction?");
            // The pending question must survive without an unread comment.
            await markRead(PW, number);
          } else if (reason === "strong event") {
            const blocker = await createIssue(PW, "withdrawal blocker");
            const blocked = await t.app.request(
              `/api/projects/${PW}/issues/${number}/blocked-by`,
              {
                method: "POST",
                headers: headers(),
                body: JSON.stringify({ ref: `#${blocker}` }),
              },
            );
            expect(blocked.status).toBe(200);
            await markRead(PW, number);
            await settle();
            const closed = await t.app.request(
              `/api/projects/${PW}/issues/${blocker}`,
              {
                method: "PATCH",
                headers: { "content-type": "application/json", ...bob.headers },
                body: JSON.stringify({
                  status_id: await statusOf(PW, "closed"),
                }),
              },
            );
            expect(closed.status).toBe(200);
          } else {
            if (reason === "mention") {
              const muted = await t.app.request(
                `/api/projects/${PW}/issues/${number}/mute`,
                {
                  method: "PUT",
                  headers: headers(),
                  body: JSON.stringify({ mode: "forever" }),
                },
              );
              expect(muted.status).toBe(204);
            }
            const posted = await comment(
              PW,
              number,
              bob.headers,
              reason === "mention"
                ? `Please look @${ownerLogin}`
                : "Still relevant",
            );
            expect(posted.status).toBe(201);
          }
          const expected = {
            unread_comments:
              reason === "comment" || reason === "mention" ? 1 : 0,
            open_questions: reason === "question" ? 1 : 0,
            mentions_you: reason === "mention",
          };
          expect(rowOf(await items(), PW, number)).toMatchObject({
            ...expected,
            pending_spec_review: true,
          });
          await withdraw(number);
          expect(rowOf(await items(), PW, number)).toMatchObject({
            ...expected,
            unread: true,
            pending_spec_review: false,
          });
          await setStatus(PW, number, "closed");
          await markRead(PW, number);
        } finally {
          await weakUnread(true);
        }
      },
    );

    it.each(["forever", "until_activity", "project"] as const)(
      "withdrawal respects the %s mute (T-428)",
      async (mode) => {
        const number = await createIssue(PW, `withdraw muted ${mode}`);
        await pushSpec(PW, number, bob.headers);
        await markRead(PW, number);
        const mutePath =
          mode === "project"
            ? `/api/projects/${PW}/mute`
            : `/api/projects/${PW}/issues/${number}/mute`;
        const muted = await t.app.request(mutePath, {
          method: "PUT",
          headers: headers(),
          ...(mode === "project" ? {} : { body: JSON.stringify({ mode }) }),
        });
        expect(muted.status).toBe(204);
        try {
          expect(rowOf(await items(), PW, number)).toBeUndefined();
          await withdraw(number);
          const row = rowOf(await items(), PW, number);
          if (mode === "until_activity") {
            expect(row).toMatchObject({
              unread: true,
              unread_comments: 0,
              pending_spec_review: false,
            });
          } else {
            expect(row).toBeUndefined();
          }
          expect(await listRow(number)).toMatchObject({
            unread: true,
            unread_comments: 0,
            muted: mode === "until_activity" ? null : mode,
          });
        } finally {
          expect(
            (
              await t.app.request(mutePath, {
                method: "DELETE",
                headers: headers(),
              })
            ).status,
          ).toBe(204);
          await markRead(PW, number);
        }
      },
    );

    it.each([false, true])(
      "withdrawal on a closed issue follows weak unread %s without restoring pending work (T-428)",
      async (showWeakUnread) => {
        await weakUnread(showWeakUnread);
        try {
          const number = await createIssue(PW, "withdraw closed spec");
          await pushSpec(PW, number, bob.headers);
          await ask(PW, number, bob.headers, "Retired question");
          await setStatus(PW, number, "closed");
          await markRead(PW, number);
          expect(rowOf(await items(), PW, number)).toBeUndefined();
          await withdraw(number);
          const row = rowOf(await items(), PW, number);
          if (showWeakUnread) {
            expect(row).toMatchObject({
              unread: true,
              unread_comments: 0,
              pending_spec_review: false,
              open_questions: 1,
              status: { category: "closed" },
            });
          } else {
            expect(row).toBeUndefined();
          }
          await markRead(PW, number);
          expect(rowOf(await items(), PW, number)).toBeUndefined();
        } finally {
          await weakUnread(true);
        }
      },
    );
  });

  describe("unblocked waits for the last blocker to clear (T-935)", () => {
    // Its own project, so the cards below follow no other test around. The
    // owner blocks, ships and reopens; bob is the reader being judged.
    const PU = "inbox-unblock";
    let project: AccessibleProjectRow;
    let ownerLogin: string;

    async function blockBy(number: number, blocker: number): Promise<void> {
      const res = await t.app.request(
        `/api/projects/${PU}/issues/${number}/blocked-by`,
        {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ ref: `#${blocker}` }),
        },
      );
      expect(res.status).toBe(200);
      await settle();
    }

    /** As the owner, which lands the block events on bob's side. */
    async function moveTo(number: number, category: Category): Promise<void> {
      await setStatus(PU, number, category);
      await settle();
    }

    async function readAsBob(number: number): Promise<void> {
      await settle();
      const res = await t.app.request(
        `/api/projects/${PU}/issues/${number}/read`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", ...bob.headers },
          body: "{}",
        },
      );
      expect(res.status).toBe(204);
      await settle();
    }

    async function setWeakUnread(on: boolean): Promise<void> {
      const res = await t.app.request("/api/me/prefs", {
        method: "PATCH",
        headers: { "content-type": "application/json", ...bob.headers },
        body: JSON.stringify({ show_weak_unread: on }),
      });
      expect(res.status).toBe(200);
    }

    type Listed = {
      number: number;
      unblocked: boolean;
      project?: { slug: string };
    };
    const pageOf = async (url: string): Promise<Listed[]> => {
      const res = await t.app.request(url, { headers: bob.headers });
      expect(res.status).toBe(200);
      return (await json(res)).items;
    };
    const flagIn = (rows: Listed[], number: number): boolean | undefined =>
      rows.find((r) => r.number === number && (r.project?.slug ?? PU) === PU)
        ?.unblocked;

    /**
     * Every path's `unblocked` for this card, as bob sees it now. The inbox
     * and the single-card refresh answer `undefined` when the card holds no
     * row there; the list, the board column and the user page always hold it.
     */
    async function views(number: number) {
      const card = await json(
        await t.app.request(`/api/projects/${PU}/issues/${number}`, {
          headers: bob.headers,
        }),
      );
      const single = await inboxRowState(
        t.ctx.router.system(),
        await t.ctx.router.forProject(routeInfoOf(project)),
        project,
        bob.user,
        number,
        await readPrefs(t.ctx.router.system(), bob.user.id),
        await visibleProjects(t.ctx, bob.user),
      );
      return {
        inbox: flagIn(await pageOf("/api/me/inbox"), number),
        single: single?.unblocked,
        list: flagIn(
          await pageOf(`/api/projects/${PU}/issues?limit=100`),
          number,
        ),
        board: flagIn(
          await pageOf(
            `/api/projects/${PU}/issues?limit=100&status=${card.status.id}`,
          ),
          number,
        ),
        user: flagIn(
          await pageOf(`/api/users/${ownerLogin}/issues?limit=100`),
          number,
        ),
      };
    }

    const everywhere = (unblocked: boolean) => ({
      inbox: unblocked,
      single: unblocked,
      list: unblocked,
      board: unblocked,
      user: unblocked,
    });
    /** No inbox row, and the lists that still hold the card say false. */
    const nowhere = {
      inbox: undefined,
      single: undefined,
      list: false,
      board: false,
      user: false,
    };

    /** A card held by two blockers, read by bob, so only block news is left. */
    async function heldByTwo(title: string) {
      const card = await createIssue(PU, title);
      const first = await createIssue(PU, `${title}: first blocker`);
      const second = await createIssue(PU, `${title}: second blocker`);
      await blockBy(card, first);
      await blockBy(card, second);
      await readAsBob(card);
      return { card, first, second };
    }

    beforeAll(async () => {
      const created = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug: PU, name: "Inbox Unblock" }),
      });
      expect(created.status).toBe(201);
      const member = await t.app.request(
        `/api/projects/${PU}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect(member.status).toBe(204);
      ownerLogin = (
        await json(await t.app.request("/api/me", { headers: { cookie } }))
      ).login;
      // Bob's frontier, minted before any card below exists.
      await items("", bob.headers);
      await settle();
      const row = (await accessibleProjectRows(t.ctx, bob.user)).find(
        (r) => r.slug === PU,
      );
      if (!row) throw new Error(`bob cannot read ${PU}`);
      project = row;
    });

    it("with weak unread off, keeps the card out until the second blocker clears", async () => {
      await setWeakUnread(false);
      try {
        const { card, first, second } = await heldByTwo("off: two blockers");
        expect(await views(card)).toEqual(nowhere);

        await moveTo(first, "closed");
        expect(await views(card)).toEqual(nowhere);

        await moveTo(second, "closed");
        expect(await views(card)).toEqual(everywhere(true));
      } finally {
        await setWeakUnread(true);
      }
    });

    it("with weak unread on, keeps a half-cleared card as weak news, not unblocked", async () => {
      const { card, first } = await heldByTwo("on: two blockers");
      await moveTo(first, "closed");
      expect(await views(card)).toEqual(everywhere(false));
      expect(rowOf(await items("", bob.headers), PU, card)).toMatchObject({
        unread: true,
        unread_comments: 0,
      });
    });

    it("goes false once the card is read", async () => {
      const { card, first, second } = await heldByTwo("read: two blockers");
      await moveTo(first, "closed");
      await moveTo(second, "closed");
      expect(await views(card)).toEqual(everywhere(true));
      await readAsBob(card);
      expect(await views(card)).toEqual(nowhere);
    });

    it("goes false when a cleared blocker re-blocks", async () => {
      const { card, first, second } = await heldByTwo("reblock: two blockers");
      await moveTo(first, "closed");
      await moveTo(second, "closed");
      expect(await views(card)).toEqual(everywhere(true));
      await moveTo(second, "open");
      // Still in the inbox on the weak news, never as unblocked.
      expect(await views(card)).toEqual(everywhere(false));
    });

    it("keeps a muted card out of the inbox even when every blocker clears", async () => {
      const { card, first, second } = await heldByTwo("muted: two blockers");
      const muted = await t.app.request(
        `/api/projects/${PU}/issues/${card}/mute`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", ...bob.headers },
          body: JSON.stringify({ mode: "forever" }),
        },
      );
      expect(muted.status).toBe(204);
      await moveTo(first, "closed");
      await moveTo(second, "closed");
      const seen = await views(card);
      expect(seen.inbox).toBeUndefined();
      expect(seen.single).toBeUndefined();
    });

    it("says false on every path for a card nothing ever blocked", async () => {
      const card = await createIssue(PU, "never blocked");
      // Unread by bob: the card itself is his first unread comment (T-151).
      expect(await views(card)).toEqual(everywhere(false));
    });
  });
});
