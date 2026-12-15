import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * `scope` is a correlated subquery over jsonb and a row comparison, so it
 * runs against a real postgres too whenever TODOU_TEST_POSTGRES_URL points
 * at one (see timeline-postgres.test.ts for the invocation).
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;
const BACKENDS: Array<[string, string | undefined]> = [
  ["pglite", undefined],
  ...(PG_URL ? [["postgres", PG_URL] as [string, string | undefined]] : []),
];

type Item = {
  type: string;
  body?: string;
  event_type?: string;
  issue_number: number;
};

describe.each(BACKENDS)("activity scope T-576 (%s)", (backend, systemUrl) => {
  let t: TestApp;
  let cookie: string;
  let meId = 0;
  let meLogin = "";
  let bob: Awaited<ReturnType<typeof addUserWithToken>>;
  let baseline = "";
  const stamp = Date.now().toString(36);
  const slug = `scope-${backend}-${stamp}`;
  const elsewhere = `scope-to-${backend}-${stamp}`;
  /** Card number → its fixture name, so a key reads as `x:comment x-1`. */
  const names = new Map<number, string>();

  const mine = () => ({ "content-type": "application/json", cookie });
  const bobs = () => ({ "content-type": "application/json", ...bob.headers });

  const keyOf = (i: Item) =>
    `${names.get(i.issue_number) ?? i.issue_number}:${
      i.type === "comment" ? i.body?.split(" ")[0] : i.event_type
    }`;

  const activity = async (qs: string) => {
    const res = await t.app.request(
      `/api/projects/${slug}/activity?after=${encodeURIComponent(baseline)}&limit=100&${qs}`,
      { headers: { cookie } },
    );
    return res;
  };
  const keys = async (qs: string): Promise<string[]> => {
    const res = await activity(qs);
    expect(res.status).toBe(200);
    return ((await json(res)).items as Item[]).map(keyOf);
  };

  const create = async (
    name: string,
    opts: { body?: string; assignee_ids?: number[] } = {},
  ): Promise<number> => {
    const res = await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      // Self-mentions are never recorded, so the author is bob unless the
      // card is handed to me at birth, which takes triage.
      headers: opts.assignee_ids === undefined ? bobs() : mine(),
      body: JSON.stringify({ title: name, ...opts }),
    });
    expect(res.status).toBe(201);
    const number = (await json(res)).number as number;
    names.set(number, name);
    return number;
  };
  const comment = async (number: number, body: string) => {
    const res = await t.app.request(
      `/api/projects/${slug}/issues/${number}/comments`,
      { method: "POST", headers: bobs(), body: JSON.stringify({ body }) },
    );
    expect(res.status).toBe(201);
    return (await json(res)) as { id: number; body: string };
  };
  const assignees = async (number: number, ids: number[]) => {
    const res = await t.app.request(`/api/projects/${slug}/issues/${number}`, {
      method: "PATCH",
      headers: mine(),
      body: JSON.stringify({ assignee_ids: ids }),
    });
    expect(res.status).toBe(200);
  };
  const request = (
    number: number,
    suffix: string,
    headers: Record<string, string>,
    body: unknown,
  ) =>
    t.app.request(`/api/projects/${slug}/issues/${number}${suffix}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  const ask = async (number: number, headers: Record<string, string>) => {
    const res = await request(number, "/comments", headers, {
      body: "ask",
      component: {
        type: "questions",
        questions: [
          {
            key: "q1",
            question: "?",
            options: [{ label: "x" }, { label: "y" }],
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    return (await json(res)).id as number;
  };
  const answer = async (
    number: number,
    commentId: number,
    headers: Record<string, string>,
  ) => {
    const res = await request(
      number,
      `/comments/${commentId}/answers`,
      headers,
      { answers: [{ key: "q1", selected: [0] }] },
    );
    expect(res.status).toBe(201);
  };
  const withdrawQuestion = async (
    number: number,
    commentId: number,
    headers: Record<string, string>,
  ) => {
    const res = await request(
      number,
      `/comments/${commentId}/questions/withdraw`,
      headers,
      {},
    );
    expect(res.status).toBe(200);
  };
  let pushes = 0;
  const push = async (number: number, headers: Record<string, string>) => {
    pushes += 1;
    const res = await request(number, "/spec/push", headers, {
      files: [{ path: "design.md", body: `# Design\n\nRevision ${pushes}.\n` }],
    });
    expect(res.status).toBe(200);
  };
  const review = async (
    number: number,
    version: number,
    verdict: "approve" | "request_changes" | "comment",
    headers: Record<string, string>,
  ) => {
    const res = await request(number, "/spec/reviews", headers, {
      version,
      verdict,
      // A comment round without a summary or an annotation is refused.
      ...(verdict === "comment" ? { body: "noted" } : {}),
    });
    expect(res.status).toBe(201);
  };
  const withdrawSpec = async (
    number: number,
    version: number,
    headers: Record<string, string>,
  ) => {
    const res = await request(number, "/spec/withdraw", headers, { version });
    expect(res.status).toBe(200);
  };
  /** The newest position now, so a case reads only what it wrote itself. */
  const now = async () =>
    (
      await json(
        await t.app.request(`/api/projects/${slug}/activity?last=1&limit=1`, {
          headers: { cookie },
        }),
      )
    ).next_cursor as string;
  /** `keys` from `cursor`, with the echoed scope; `cross` reads /activity. */
  const from = async (
    cursor: string,
    qs: string,
    path: "project" | "cross" = "project",
  ): Promise<{ keys: string[]; scope: unknown }> => {
    const tail = `after=${encodeURIComponent(cursor)}&limit=100&${qs}`;
    const res = await t.app.request(
      path === "cross"
        ? `/api/activity?projects=${slug}&${tail}`
        : `/api/projects/${slug}/activity?${tail}`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    return { keys: (body.items as Item[]).map(keyOf), scope: body.scope };
  };

  beforeAll(async () => {
    t = await makeTestApp("shared", systemUrl ? { systemUrl } : undefined);
    cookie = await t.login();
    const me = await json(
      await t.app.request("/api/me", { headers: { cookie } }),
    );
    meId = me.id as number;
    meLogin = me.login as string;
    for (const s of [slug, elsewhere]) {
      expect(
        (
          await t.app.request("/api/projects", {
            method: "POST",
            headers: mine(),
            body: JSON.stringify({ slug: s, name: s }),
          })
        ).status,
      ).toBe(201);
    }
    bob = await addUserWithToken(t.ctx, `bob-${slug}`);
    expect(
      (
        await t.app.request(`/api/projects/${slug}/members/${bob.user.id}`, {
          method: "PUT",
          headers: mine(),
          body: JSON.stringify({ role: "writer" }),
        })
      ).status,
    ).toBe(204);
    // An empty project has no position; one card before the baseline gives
    // the stream one, and keeps that card out of every assertion.
    await create("before");
    baseline = (
      await json(
        await t.app.request(`/api/projects/${slug}/activity?last=1&limit=1`, {
          headers: { cookie },
        }),
      )
    ).next_cursor as string;

    // x: mine from creation (no assignment event at all), later taken away.
    const x = await create("x", { assignee_ids: [meId] });
    await comment(x, "x-1");
    // y: never mine; one comment names me.
    const y = await create("y");
    await comment(y, "y-plain");
    await comment(y, `y-ping @${meLogin}`);
    // z: assigned and unassigned in the middle of its life.
    const z = await create("z");
    await comment(z, "z-before");
    await assignees(z, [meId]);
    await comment(z, "z-held");
    await assignees(z, []);
    await comment(z, "z-after");
    // w: its body names me, nothing else does.
    await create("w", { body: `for @${meLogin}` });
    // v: a mention added by editing an old comment is not news.
    const v = await create("v");
    const old = await comment(v, "v-old");
    expect(
      (
        await t.app.request(
          `/api/projects/${slug}/issues/${v}/comments/${old.id}`,
          {
            method: "PATCH",
            headers: bobs(),
            body: JSON.stringify({ body: `v-old @${meLogin}` }),
          },
        )
      ).status,
    ).toBe(200);
    // Taking x away last: its earlier entries happened while it was mine
    // and must stay in a replay read after the fact.
    await assignees(x, []);
    await comment(x, "x-after");
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("delivers what concerned the account when it happened, and nothing else", async () => {
    expect(await keys("scope=assigned,mentioned")).toEqual([
      "x:opened",
      "x:x-1",
      "y:y-ping",
      "z:assigned",
      "z:z-held",
      "z:unassigned",
      "w:opened",
      "x:unassigned",
    ]);
  });

  it("keeps the two axes apart", async () => {
    expect(await keys("scope=assigned")).toEqual([
      "x:opened",
      "x:x-1",
      "z:assigned",
      "z:z-held",
      "z:unassigned",
      "x:unassigned",
    ]);
    expect(await keys("scope=mentioned")).toEqual(["y:y-ping", "w:opened"]);
  });

  it("leaves an unscoped read whole", async () => {
    const all = await keys("");
    expect(all).toContain("y:y-plain");
    expect(all).toContain("z:z-before");
    expect(all).toContain("z:z-after");
    expect(all).toContain("x:x-after");
    expect(all).toHaveLength(16);
    const res = await activity("");
    expect((await json(res)).scope).toBeUndefined();
  });

  it("echoes the scope it applied, normalized", async () => {
    const res = await activity("scope=mentioned,assigned,assigned");
    expect((await json(res)).scope).toEqual(["assigned", "mentioned"]);
  });

  it("refuses a scope it does not know, naming it", async () => {
    const res = await activity("scope=assigned,watching");
    expect(res.status).toBe(422);
    expect(JSON.stringify(await json(res))).toContain("watching");
  });

  it("is the scope of the account that reads, not of a parameter", async () => {
    const res = await t.app.request(
      `/api/projects/${slug}/activity?after=${encodeURIComponent(baseline)}&limit=100&scope=assigned,mentioned`,
      { headers: bob.headers },
    );
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([]);
  });

  it("applies across projects the same way", async () => {
    const res = await t.app.request(
      `/api/activity?projects=${slug}&after=${encodeURIComponent(baseline)}&limit=100&scope=assigned,mentioned`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.scope).toEqual(["assigned", "mentioned"]);
    expect((body.items as Item[]).map(keyOf)).toEqual([
      "x:opened",
      "x:x-1",
      "y:y-ping",
      "z:assigned",
      "z:z-held",
      "z:unassigned",
      "w:opened",
      "x:unassigned",
    ]);
  });

  it("lets one session of a shared account call the others", async () => {
    const before = (
      await json(
        await t.app.request(`/api/projects/${slug}/activity?last=1&limit=1`, {
          headers: { cookie },
        }),
      )
    ).next_cursor as string;
    const s = await create("s");
    const as = (session?: string) => ({
      ...mine(),
      ...(session === undefined
        ? {}
        : {
            "x-todou-agent-context": JSON.stringify({
              agent: "claude-code",
              session_id: session,
            }),
          }),
    });
    for (const [headers, body] of [
      [as("session-caller"), `s-call @${meLogin}`],
      [as(), `s-web @${meLogin}`],
    ] as const) {
      const res = await t.app.request(
        `/api/projects/${slug}/issues/${s}/comments`,
        { method: "POST", headers, body: JSON.stringify({ body }) },
      );
      expect(res.status).toBe(201);
    }
    // What a watching session sends: its own session, and the account for
    // entries that carry none.
    const seenBy = async (session: string) => {
      const res = await t.app.request(
        `/api/projects/${slug}/activity?after=${encodeURIComponent(before)}&limit=100&scope=mentioned&exclude_actor=${meId}&exclude_agent_session=${session}`,
        { headers: { cookie } },
      );
      expect(res.status).toBe(200);
      return ((await json(res)).items as Item[]).map(keyOf);
    };
    expect(await seenBy("session-sibling")).toEqual(["s:s-call"]);
    expect(await seenBy("session-caller")).toEqual([]);
  });

  it("tells the holder when its card moves away", async () => {
    const before = (
      await json(
        await t.app.request(`/api/projects/${slug}/activity?last=1&limit=1`, {
          headers: { cookie },
        }),
      )
    ).next_cursor as string;
    const held = await create("held", { assignee_ids: [meId] });
    const other = await create("other");
    for (const number of [held, other]) {
      const res = await t.app.request(
        `/api/projects/${slug}/issues/${number}/move`,
        {
          method: "POST",
          headers: mine(),
          body: JSON.stringify({ to_project: elsewhere }),
        },
      );
      expect(res.status).toBe(200);
    }
    const res = await t.app.request(
      `/api/projects/${slug}/activity?after=${encodeURIComponent(before)}&limit=100&scope=assigned&types=moved_out`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(200);
    const items = (await json(res)).items as Item[];
    expect(items.map((i) => i.issue_number)).toEqual([held]);
  });

  it("delivers the settling of a question the account asked, on a card it does not hold (T-997)", async () => {
    const before = await now();
    const q = await create("q");
    await answer(q, await ask(q, mine()), bobs());
    await comment(q, "q-after");
    const qw = await create("qw");
    await withdrawQuestion(qw, await ask(qw, mine()), bobs());
    const qb = await create("qb");
    await answer(qb, await ask(qb, bobs()), mine());

    const project = await from(before, "scope=answered");
    expect(project.keys).toEqual([
      "q:question_answered",
      "qw:question_withdrawn",
    ]);
    const cross = await from(before, "scope=answered", "cross");
    expect(cross.keys).toEqual(project.keys);
    expect(cross.scope).toEqual(["answered"]);
    expect((await from(before, "scope=assigned,mentioned")).keys).toEqual([]);
  });

  it("delivers the review of a spec version the account pushed, on a card it does not hold (T-997)", async () => {
    const before = await now();
    const s = await create("s");
    await push(s, mine());
    await review(s, 1, "request_changes", bobs());
    await push(s, mine());
    await review(s, 2, "approve", bobs());
    await push(s, bobs());
    await review(s, 3, "comment", mine());
    const sw = await create("sw");
    await push(sw, mine());
    await withdrawSpec(sw, 1, bobs());

    const project = await from(before, "scope=reviewed");
    expect(project.keys).toEqual([
      "s:spec_review",
      "s:spec_review",
      "sw:spec_withdrawn",
    ]);
    const cross = await from(before, "scope=reviewed", "cross");
    expect(cross.keys).toEqual(project.keys);
    expect(cross.scope).toEqual(["reviewed"]);
  });

  it("echoes the T-997 scopes it applied, normalized", async () => {
    const res = await activity("scope=reviewed,answered,mentioned,assigned");
    expect(res.status).toBe(200);
    expect((await json(res)).scope).toEqual([
      "answered",
      "assigned",
      "mentioned",
      "reviewed",
    ]);
  });

  it("skips a settlement the watching session wrote itself (T-997)", async () => {
    const before = await now();
    const asker = {
      ...mine(),
      "x-todou-agent-context": JSON.stringify({
        agent: "claude-code",
        session_id: "session-asker",
      }),
    };
    const qs = await create("qs");
    await withdrawQuestion(qs, await ask(qs, asker), asker);
    const seenBy = async (session: string) =>
      (
        await from(
          before,
          `scope=answered&exclude_actor=${meId}&exclude_agent_session=${session}`,
        )
      ).keys;
    expect(await seenBy("session-asker")).toEqual([]);
    expect(await seenBy("session-sibling")).toEqual(["qs:question_withdrawn"]);
  });
});
