import { MuteList } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { silenced } from "../src/services/mutes.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Timestamps in the DB carry µs; keep actions >1ms apart so read
 *  positions minted with ms-precision now() can never tie with them. */
const settle = () => new Promise((r) => setTimeout(r, 5));

const PA = "mute-a";
const PB = "mute-b";

describe("mutes T-372", () => {
  let t: TestApp;
  let cookie: string;
  let bob: Awaited<ReturnType<typeof addUserWithToken>>;
  const headers = () => ({ "content-type": "application/json", cookie });

  const inbox = async (
    who?: Record<string, string>,
  ): Promise<{ items: { number: number; project: { slug: string } }[] }> => {
    const res = await t.app.request("/api/me/inbox", {
      headers: who ?? { cookie },
    });
    expect(res.status).toBe(200);
    return json(res);
  };

  const inInbox = async (
    slug: string,
    number: number,
    who?: Record<string, string>,
  ): Promise<boolean> => {
    const page = await inbox(who);
    return page.items.some(
      (i) => i.project.slug === slug && i.number === number,
    );
  };

  /** The list item for one card, as the reader sees it. */
  const listItem = async (
    slug: string,
    number: number,
    who?: Record<string, string>,
  ): Promise<{
    unread: boolean;
    unread_comments: number;
    muted: string | null;
  } | null> => {
    const res = await t.app.request(
      `/api/projects/${slug}/issues?numbers=${number}`,
      { headers: who ?? { cookie } },
    );
    expect(res.status).toBe(200);
    const page = await json(res);
    return page.items[0] ?? null;
  };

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

  const mute = (
    slug: string,
    number: number,
    mode: string,
    who?: Record<string, string>,
  ) =>
    t.app.request(`/api/projects/${slug}/issues/${number}/mute`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...(who ?? headers()) },
      body: JSON.stringify({ mode }),
    });

  const unmute = (slug: string, number: number, who?: Record<string, string>) =>
    t.app.request(`/api/projects/${slug}/issues/${number}/mute`, {
      method: "DELETE",
      headers: who ?? { cookie },
    });

  const muteProject = (slug: string, who?: Record<string, string>) =>
    t.app.request(`/api/projects/${slug}/mute`, {
      method: "PUT",
      headers: who ?? { cookie },
    });

  const unmuteProject = (slug: string, who?: Record<string, string>) =>
    t.app.request(`/api/projects/${slug}/mute`, {
      method: "DELETE",
      headers: who ?? { cookie },
    });

  const mutesOf = async (who?: Record<string, string>) => {
    const res = await t.app.request("/api/me/mutes", {
      headers: who ?? { cookie },
    });
    expect(res.status).toBe(200);
    return json(res);
  };

  const markRead = async (slug: string, number: number): Promise<void> => {
    const res = await t.app.request(
      `/api/projects/${slug}/issues/${number}/read`,
      { method: "PUT", headers: headers(), body: "{}" },
    );
    expect(res.status).toBe(204);
    await settle();
  };

  const pushSpec = async (
    slug: string,
    number: number,
    who: Record<string, string>,
    message = "v1",
  ): Promise<void> => {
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
  };

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    for (const [slug, name] of [
      [PA, "Mute A"],
      [PB, "Mute B"],
    ] as const) {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name }),
      });
      expect(res.status).toBe(201);
    }
    bob = await addUserWithToken(t.ctx, "mute-bob");
    for (const slug of [PA, PB]) {
      const res = await t.app.request(
        `/api/projects/${slug}/members/${bob.user.id}`,
        {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify({ role: "writer" }),
        },
      );
      expect([200, 204]).toContain(res.status);
    }
    // First call mints both frontiers: history up to here never counts.
    const page = await inbox();
    expect(page.items).toEqual([]);
    await settle();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("forever: unread stays truthful, the card leaves the inbox", async () => {
    const n = await createIssueAs(PA, headers(), "forever mute");
    await settle();
    await comment(PA, n, bob.headers, "hello from bob");
    await settle();

    const res = await mute(PA, n, "forever");
    expect(res.status).toBe(204);
    await settle();

    const item = await listItem(PA, n);
    expect(item?.unread).toBe(true);
    expect(item?.unread_comments).toBe(1);
    expect(item?.muted).toBe("forever");
    expect(await inInbox(PA, n)).toBe(false);
  });

  it("until_activity: relights on foreign activity, unread_comments keeps counting", async () => {
    const n = await createIssueAs(PA, headers(), "until_activity mute");
    await settle();
    await comment(PA, n, bob.headers, "one");
    await comment(PA, n, bob.headers, "two");
    await settle();

    // Never read: both comments are unread against the frontier, and the
    // mute below is what suppresses them — the read position is never
    // touched, which is what the count of 3 below is there to prove.
    expect(await inInbox(PA, n)).toBe(true);
    const res = await mute(PA, n, "until_activity");
    expect(res.status).toBe(204);
    await settle();

    // Suppressed now…
    const muted = await listItem(PA, n);
    expect(muted?.muted).toBe("until_activity");
    expect(muted?.unread_comments).toBe(2);
    expect(await inInbox(PA, n)).toBe(false);

    // …and one more foreign comment relights it: all three count, the
    // gate never moved the read position.
    await comment(PA, n, bob.headers, "three");
    await settle();
    const relit = await listItem(PA, n);
    expect(relit?.muted).toBeNull();
    expect(relit?.unread_comments).toBe(3);
    expect(await inInbox(PA, n)).toBe(true);
  });

  it("own activity does not relight an until_activity mute", async () => {
    const n = await createIssueAs(PA, headers(), "own activity");
    await settle();
    await comment(PA, n, bob.headers, "seed");
    await settle();
    await mute(PA, n, "until_activity");
    await settle();
    expect(await inInbox(PA, n)).toBe(false);

    await comment(PA, n, headers(), "talking to myself");
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: "until_activity" });
    expect(await inInbox(PA, n)).toBe(false);
  });

  it("an open question or a foreign pending spec leaves with a mute, and a new version brings it back", async () => {
    // Question card, asked by bob.
    const q = await createIssueAs(PA, headers(), "question card");
    await settle();
    const ask = await comment(PA, q, bob.headers, "which one?", {
      type: "questions",
      questions: [
        {
          question: "Pick one",
          options: [{ label: "left" }, { label: "right" }],
        },
      ],
    });
    expect(ask.status).toBe(201);
    await settle();
    expect(await inInbox(PA, q)).toBe(true);

    await mute(PA, q, "forever");
    await settle();
    expect(await inInbox(PA, q)).toBe(false);

    // Spec card, pushed by bob, unreviewed.
    const s = await createIssueAs(PA, headers(), "spec card");
    await settle();
    await pushSpec(PA, s, bob.headers);
    await settle();
    expect(await inInbox(PA, s)).toBe(true);

    await mute(PA, s, "until_activity");
    await settle();
    expect(await inInbox(PA, s)).toBe(false);

    await pushSpec(PA, s, bob.headers, "v2");
    await settle();
    expect(await inInbox(PA, s)).toBe(true);

    // An event-only wake ends the snooze just as a comment does (T-573):
    // reading v2 leaves v2 still waiting for review, so the card stays.
    await markRead(PA, s);
    const woken = await listItem(PA, s);
    expect(woken?.muted).toBeNull();
    expect(await inInbox(PA, s)).toBe(true);
  });

  it("a snooze ends at the first foreign activity and stays ended after reading (T-573)", async () => {
    const n = await createIssueAs(PA, headers(), "snoozed question");
    await settle();
    await comment(PA, n, bob.headers, "which one?", {
      type: "questions",
      questions: [
        { question: "Pick one", options: [{ label: "a" }, { label: "b" }] },
      ],
    });
    await settle();
    await markRead(PA, n);
    expect(await inInbox(PA, n)).toBe(true);
    const listed = async () =>
      (await mutesOf()).issues.some(
        (i: { project: { slug: string }; number: number }) =>
          i.project.slug === PA && i.number === n,
      );

    await mute(PA, n, "until_activity");
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: "until_activity" });
    expect(await inInbox(PA, n)).toBe(false);
    expect(await listed()).toBe(true);

    await comment(PA, n, bob.headers, "any thoughts?");
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: null });
    expect(await listed()).toBe(false);

    // The pre-T-573 rule re-quieted the card here, taking the still
    // unanswered question back out of the inbox.
    await markRead(PA, n);
    expect(await listItem(PA, n)).toMatchObject({
      muted: null,
      unread: false,
    });
    expect(await inInbox(PA, n)).toBe(true);
    expect(await listed()).toBe(false);

    // A fresh snooze starts over from now.
    await mute(PA, n, "until_activity");
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: "until_activity" });
    expect(await listed()).toBe(true);
  });

  it("a reference from a project the reader cannot see does not end a snooze", async () => {
    // Bob snoozes here: the default user is instance admin and can read
    // every project, so only a plain member has a project out of sight.
    const n = await createIssueAs(PA, headers(), "referenced from afar");
    await settle();
    await mute(PA, n, "until_activity", {
      "content-type": "application/json",
      ...bob.headers,
    });
    await settle();

    const hidden = "mute-private";
    const made = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug: hidden, name: "Not Bob's" }),
    });
    expect(made.status).toBe(201);
    const src = await createIssueAs(hidden, headers(), "source");
    const edit = await t.app.request(`/api/projects/${hidden}/issues/${src}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ body: `relates to ${PA}#${n}` }),
    });
    expect(edit.status).toBe(200);
    await settle();

    // The event exists for a reader who can see its source…
    const timeline = await json(
      await t.app.request(
        `/api/projects/${PA}/issues/${n}/timeline?limit=100`,
        { headers: { cookie } },
      ),
    );
    expect(
      timeline.items.some((i: { event_type?: string }) =>
        ["referenced", "cross_referenced"].includes(i.event_type ?? ""),
      ),
    ).toBe(true);
    // …and bob, who cannot, is still snoozed.
    expect(await listItem(PA, n, bob.headers)).toMatchObject({
      muted: "until_activity",
    });
    expect(
      (await mutesOf(bob.headers)).issues.some(
        (i: { number: number }) => i.number === n,
      ),
    ).toBe(true);
  });

  it("project mute silences every card of the project and nobody else's", async () => {
    const inA = await createIssueAs(PA, headers(), "in A");
    const inB = await createIssueAs(PB, headers(), "in B");
    await settle();
    await comment(PA, inA, bob.headers, "noise");
    await comment(PB, inB, bob.headers, "signal");
    await settle();
    expect(await inInbox(PA, inA)).toBe(true);
    expect(await inInbox(PB, inB)).toBe(true);

    const res = await muteProject(PA);
    expect(res.status).toBe(204);
    await settle();

    const a = await listItem(PA, inA);
    expect(a?.muted).toBe("project");
    expect(await inInbox(PA, inA)).toBe(false);

    const b = await listItem(PB, inB);
    expect(b?.muted).toBeNull();
    expect(await inInbox(PB, inB)).toBe(true);

    await unmuteProject(PA);
    await settle();
    expect(await inInbox(PA, inA)).toBe(true);
  });

  it("DELETE restores exactly the pre-mute unread state", async () => {
    const n = await createIssueAs(PA, headers(), "unmute restores");
    await settle();
    await comment(PA, n, bob.headers, "one");
    await comment(PA, n, bob.headers, "two");
    await settle();
    await mute(PA, n, "forever");
    await settle();
    const during = await listItem(PA, n);
    expect(during?.muted).toBe("forever");

    const res = await unmute(PA, n);
    expect(res.status).toBe(204);
    await settle();
    const after = await listItem(PA, n);
    expect(after?.muted).toBeNull();
    expect(after?.unread_comments).toBe(during?.unread_comments);
    expect(await inInbox(PA, n)).toBe(true);
  });

  it("repeat PUT pushes muted_at; DELETE on a never-muted card is 204", async () => {
    const n = await createIssueAs(PA, headers(), "idempotence");
    await settle();
    await comment(PA, n, bob.headers, "before first mute");
    await settle();
    await mute(PA, n, "until_activity");
    await settle();

    // This comment relights the card…
    await comment(PA, n, bob.headers, "relighting");
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: null });

    // …and re-muting — the same PUT — buries it again, which only works
    // when the repeat write moved muted_at forward.
    const again = await mute(PA, n, "until_activity");
    expect(again.status).toBe(204);
    await settle();
    expect(await listItem(PA, n)).toMatchObject({ muted: "until_activity" });

    const stranger = await createIssueAs(PA, headers(), "never muted");
    await settle();
    const del = await unmute(PA, stranger);
    expect(del.status).toBe(204);
  });

  it("GET /me/mutes lists both kinds, scoped to readable projects", async () => {
    const n = await createIssueAs(PA, headers(), "listed mute");
    await settle();
    await mute(PA, n, "forever");
    await muteProject(PB);
    await settle();

    const mine = await mutesOf();
    const issue = mine.issues.find((i: { number: number }) => i.number === n);
    expect(issue).toMatchObject({
      project: { slug: PA },
      mode: "forever",
      title: "listed mute",
    });
    expect(mine.projects).toContainEqual(expect.objectContaining({ slug: PB }));

    // A reader with no role in PB never sees that project's mute row.
    const outsider = await addUserWithToken(t.ctx, "mute-outsider");
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "mute-c", name: "Mute C" }),
    });
    expect(res.status).toBe(201);
    const theirs = await mutesOf(outsider.headers);
    expect(theirs.issues).toHaveLength(0);
    expect(theirs.projects).toHaveLength(0);
  });

  it("GET /me/mutes says how each number is written (T-1091)", async () => {
    const [prefixed, bare] = ["mute-prefixed", "mute-bare"];
    for (const [slug, ref_prefix] of [
      [prefixed, "MUP"],
      [bare, null],
    ] as const) {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name: slug, ref_prefix }),
      });
      expect(res.status).toBe(201);
      await mute(slug, await createIssueAs(slug, headers(), "m"), "forever");
      await muteProject(slug);
    }
    const mine = await mutesOf();
    const said = (slug: string) => [
      mine.issues.find(
        (i: { project: { slug: string } }) => i.project.slug === slug,
      ).project.ref_prefix,
      mine.projects.find((p: { slug: string }) => p.slug === slug).ref_prefix,
    ];
    expect(said(prefixed)).toEqual(["MUP", "MUP"]);
    expect(said(bare)).toEqual([null, null]);
  });

  describe("muted project icons", () => {
    const createProject = async (slug: string) => {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ slug, name: `Project ${slug}` }),
      });
      expect(res.status).toBe(201);
      return json(res);
    };

    const uploadIcon = async (slug: string) => {
      const form = new FormData();
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
      form.set("file", new File([bytes], "icon.png", { type: "image/png" }));
      const res = await t.app.request(`/api/projects/${slug}/icon`, {
        method: "POST",
        headers: { cookie },
        body: form,
      });
      expect(res.status).toBe(200);
      return (await json(res)).icon_url as string;
    };

    it("returns the current versioned icon URL and keeps inline issue references iconless", async () => {
      const slug = "muted-icon-uploaded";
      const project = await createProject(slug);
      const firstIcon = await uploadIcon(slug);
      expect(firstIcon).toContain(`/api/projects/${project.id}/icon?v=`);
      expect((await muteProject(slug)).status).toBe(204);
      const number = await createIssueAs(slug, headers(), "Muted icon issue");
      expect((await mute(slug, number, "forever")).status).toBe(204);

      const first = await mutesOf();
      expect(first.projects).toContainEqual({
        slug,
        name: project.name,
        icon_url: firstIcon,
        ref_prefix: null,
        muted_at: expect.any(String),
      });
      expect(MuteList.parse(first)).toEqual(first);
      expect(
        first.issues.find(
          (issue: { number: number; project: { slug: string } }) =>
            issue.project.slug === slug && issue.number === number,
        ).project,
      ).toEqual({ slug, name: project.name, ref_prefix: null });

      const secondIcon = await uploadIcon(slug);
      expect(secondIcon).not.toBe(firstIcon);
      const updated = await mutesOf();
      expect(updated.projects).toContainEqual(
        expect.objectContaining({ slug, icon_url: secondIcon }),
      );
      expect(MuteList.parse(updated)).toEqual(updated);
    });

    it("returns explicit null before upload and after icon deletion", async () => {
      const slug = "muted-icon-fallback";
      const project = await createProject(slug);
      expect((await muteProject(slug)).status).toBe(204);
      const initial = await mutesOf();
      expect(initial.projects).toContainEqual({
        slug,
        name: project.name,
        icon_url: null,
        ref_prefix: null,
        muted_at: expect.any(String),
      });
      expect(MuteList.parse(initial)).toEqual(initial);

      const icon_url = await uploadIcon(slug);
      expect((await mutesOf()).projects).toContainEqual(
        expect.objectContaining({ slug, icon_url }),
      );
      const removed = await t.app.request(`/api/projects/${slug}/icon`, {
        method: "DELETE",
        headers: { cookie },
      });
      expect(removed.status).toBe(200);
      const afterDelete = await mutesOf();
      expect(afterDelete.projects).toContainEqual(
        expect.objectContaining({ slug, icon_url: null }),
      );
      expect(MuteList.parse(afterDelete)).toEqual(afterDelete);
    });

    it("scopes icon-bearing mutes to their user and currently readable projects", async () => {
      const slug = "muted-icon-scoped";
      const ownerOnly = "muted-icon-owner";
      await createProject(slug);
      await createProject(ownerOnly);
      const icon_url = await uploadIcon(slug);
      await uploadIcon(ownerOnly);
      const reader = await addUserWithToken(t.ctx, "muted-icon-reader");
      for (const s of [slug, ownerOnly]) {
        const granted = await t.app.request(
          `/api/projects/${s}/members/${reader.user.id}`,
          {
            method: "PUT",
            headers: headers(),
            body: JSON.stringify({ role: "reader" }),
          },
        );
        expect([200, 204]).toContain(granted.status);
      }
      expect((await muteProject(ownerOnly)).status).toBe(204);
      expect((await muteProject(slug, reader.headers)).status).toBe(204);

      const theirs = await mutesOf(reader.headers);
      expect(theirs.projects).toEqual([
        {
          slug,
          name: `Project ${slug}`,
          icon_url,
          ref_prefix: null,
          muted_at: expect.any(String),
        },
      ]);
      expect(MuteList.parse(theirs)).toEqual(theirs);
      expect((await mutesOf()).projects).not.toContainEqual(
        expect.objectContaining({ slug }),
      );

      const revoked = await t.app.request(
        `/api/projects/${slug}/members/${reader.user.id}`,
        { method: "DELETE", headers: { cookie } },
      );
      expect(revoked.status).toBe(204);
      const hidden = await mutesOf(reader.headers);
      expect(hidden.projects).toEqual([]);
      expect(MuteList.parse(hidden)).toEqual(hidden);
    });
  });

  it("the silenced() truth table", () => {
    const at = new Date("2026-01-02T00:00:00Z");

    expect(silenced(undefined, false)).toBeNull();
    expect(silenced(undefined, true)).toBe("project");
    expect(silenced({ mode: "forever", mutedAt: at }, false)).toBe("forever");
    expect(silenced({ mode: "until_activity", mutedAt: at }, false)).toBe(
      "until_activity",
    );
    // Project mute wins over everything: no per-card exception exists.
    expect(silenced({ mode: "until_activity", mutedAt: at }, true)).toBe(
      "project",
    );
  });
});
