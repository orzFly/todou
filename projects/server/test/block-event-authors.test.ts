import type { MemberRole } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";
import { agent } from "./watchers-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Caller = Awaited<ReturnType<typeof addUserWithToken>>;
type Event = {
  type: string;
  event_type: string;
  actor: { id: number; login: string; display_name: string; hidden?: true };
  agent_context: { session_id?: string } | null;
  payload: Record<string, unknown>;
};

const NEAR = "near-side";
const FAR = "far-side";
const COMMON = "common-ground";
const SESSION = "far-session-1";

/**
 * T-1055. A write on one card of a block edge lands a line on the other card,
 * in another project. Its author and session are for those who can read the
 * card it was written on; everyone else sees that it happened.
 */
describe.each(PLACEMENTS)("who a block event names (%s)", (placement) => {
  let t: TestApp;
  let cookie: string;
  /** Works in the far project only, from an agent session. */
  let far: Caller;
  /** A writer in both, who declares the edges. */
  let both: Caller;
  /** Reads the near project and not the far one. */
  let near: Caller;
  /** A guest of the far project, whose own card there is blocked. */
  let guest: Caller;
  const statusOf: Record<string, { open: number; closed: number }> = {};

  const send = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    t.app.request(`/api${path}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const get = async (path: string, who: Caller) => {
    const res = await send("GET", path, who.headers);
    expect(res.status, path).toBe(200);
    return res;
  };
  const farHeaders = () => ({ ...far.headers, ...agent(SESSION) });

  async function seat(slug: string, who: Caller, role: MemberRole | null) {
    const path = `/projects/${slug}/members/${who.user.id}`;
    const res = await (role === null
      ? send("DELETE", path, { cookie })
      : send("PUT", path, { cookie }, { role }));
    expect(res.status).toBe(204);
  }

  async function card(slug: string, headers: Record<string, string>) {
    const res = await send("POST", `/projects/${slug}/issues`, headers, {
      title: "a card",
    });
    expect(res.status).toBe(201);
    return (await json(res)).number as number;
  }

  /** A card in the near project waiting on a fresh one in the far project. */
  async function edge() {
    const blocked = await card(NEAR, both.headers);
    const blocker = await card(FAR, far.headers);
    const res = await send(
      "POST",
      `/projects/${NEAR}/issues/${blocked}/blocked-by`,
      both.headers,
      { ref: `${FAR}#${blocker}` },
    );
    expect(res.status).toBe(200);
    return { blocked, blocker, id: (await json(res)).blocked_by[0].edge_id };
  }

  async function setStatus(
    slug: string,
    number: number,
    to: "open" | "closed",
    headers: Record<string, string>,
  ) {
    const res = await send(
      "PATCH",
      `/projects/${slug}/issues/${number}`,
      headers,
      { status_id: statusOf[slug]?.[to] },
    );
    expect(res.status).toBe(200);
  }

  async function events(
    slug: string,
    number: number,
    who: Caller,
    type: string,
  ): Promise<Event[]> {
    const { items } = await json(
      await get(`/projects/${slug}/issues/${number}/timeline?limit=100`, who),
    );
    return items.filter(
      (i: Event) => i.type === "event" && i.event_type === type,
    );
  }

  beforeAll(async () => {
    t = await makeTestApp(placement);
    cookie = await t.login();
    for (const slug of [NEAR, FAR, COMMON]) {
      const res = await send(
        "POST",
        "/projects",
        { cookie },
        { slug, name: slug },
      );
      expect(res.status).toBe(201);
      const statuses = (await json(
        await send("GET", `/projects/${slug}/statuses`, { cookie }),
      )) as Array<{ id: number; category: string }>;
      const of = (category: string) =>
        statuses.find((s) => s.category === category)?.id as number;
      statusOf[slug] = { open: of("open"), closed: of("closed") };
    }
    far = await addUserWithToken(t.ctx, "far-worker");
    both = await addUserWithToken(t.ctx, "both-worker");
    near = await addUserWithToken(t.ctx, "near-reader");
    guest = await addUserWithToken(t.ctx, "far-guest");
    await seat(FAR, far, "writer");
    await seat(FAR, both, "writer");
    await seat(NEAR, both, "writer");
    await seat(NEAR, near, "reader");
    await seat(FAR, guest, "guest");
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  /** Nothing in `text` tells `near` who `far` is. */
  function namesNobody(text: string) {
    expect(text).not.toContain("far-worker");
    expect(text).not.toContain(SESSION);
    expect(text).not.toContain(`"id":${far.user.id},"login"`);
  }

  it("keeps the far writer of a cleared and a renewed block to those who read the far card", async () => {
    const { blocked, blocker } = await edge();
    await setStatus(FAR, blocker, "closed", farHeaders());
    await setStatus(FAR, blocker, "open", farHeaders());

    for (const type of ["block_cleared", "block_reblocked"]) {
      const [seen, ...more] = await events(NEAR, blocked, near, type);
      expect(more).toEqual([]);
      expect(seen?.actor, type).toMatchObject({
        display_name: "Someone",
        hidden: true,
      });
      expect(seen?.agent_context, type).toBeNull();
      expect(seen?.payload.blocker_number, type).toBeNull();

      const [known] = await events(NEAR, blocked, both, type);
      expect(known?.actor, type).toMatchObject({
        id: far.user.id,
        login: "far-worker",
      });
      expect(known?.actor, type).not.toHaveProperty("hidden");
      expect(known?.agent_context?.session_id, type).toBe(SESSION);
    }
    for (const path of [
      `/projects/${NEAR}/issues/${blocked}/timeline?limit=100`,
      `/projects/${NEAR}/activity?limit=100`,
      "/activity?limit=100",
    ]) {
      const text = await (await get(path, near)).text();
      expect(text, path).toContain("block_cleared");
      namesNobody(text);
    }
  });

  it("names whoever dropped an edge from the near card, and not from the far one", async () => {
    const fromFar = await edge();
    expect(
      (
        await send(
          "DELETE",
          `/projects/${FAR}/issues/${fromFar.blocker}/blocks/${fromFar.id}`,
          farHeaders(),
        )
      ).status,
    ).toBe(204);
    const [unnamed] = await events(
      NEAR,
      fromFar.blocked,
      near,
      "block_removed",
    );
    expect(unnamed?.actor.hidden).toBe(true);
    expect(unnamed?.agent_context).toBeNull();
    const [known] = await events(NEAR, fromFar.blocked, both, "block_removed");
    expect(known?.actor.login).toBe("far-worker");

    const fromNear = await edge();
    expect(
      (
        await send(
          "DELETE",
          `/projects/${NEAR}/issues/${fromNear.blocked}/blocked-by/${fromNear.id}`,
          { ...both.headers, ...agent("near-session") },
        )
      ).status,
    ).toBe(204);
    for (const type of ["block_added", "block_removed"]) {
      const [named] = await events(NEAR, fromNear.blocked, near, type);
      expect(named?.actor.login, type).toBe("both-worker");
      expect(named?.payload, type).not.toHaveProperty("from_here");
    }
    const [removed] = await events(
      NEAR,
      fromNear.blocked,
      near,
      "block_removed",
    );
    expect(removed?.agent_context?.session_id).toBe("near-session");
  });

  it("answers no filter by an author it does not name", async () => {
    const { blocked, blocker } = await edge();
    await setStatus(FAR, blocker, "closed", far.headers);
    const cleared = async (who: Caller, query: string) => {
      const { items } = await json(
        await get(
          `/projects/${NEAR}/issues/${blocked}/timeline?limit=100${query}`,
          who,
        ),
      );
      return items.filter((i: Event) => i.event_type === "block_cleared")
        .length;
    };
    const own = `&exclude_actor=${far.user.id}`;
    for (const query of ["", own, `${own}&exclude_agent_session=none`]) {
      expect(await cleared(near, query), query).toBe(1);
    }
    expect(await cleared(both, "")).toBe(1);
    expect(await cleared(both, own)).toBe(0);
  });

  it("offers no session of a write it does not name", async () => {
    const { blocker } = await edge();
    await setStatus(FAR, blocker, "closed", farHeaders());
    const sessions = async (who: Caller) =>
      (
        await json(await get(`/projects/${NEAR}/search/facets`, who))
      ).sessions.map((s: { session_id: string }) => s.session_id);
    expect(await sessions(near)).not.toContain(SESSION);
    expect(await sessions(both)).toContain(SESSION);
  });

  it("goes on naming a writer to themself once the far project is closed to them", async () => {
    const { blocked, blocker } = await edge();
    await setStatus(FAR, blocker, "closed", both.headers);
    await seat(FAR, both, null);
    try {
      const [own] = await events(NEAR, blocked, both, "block_cleared");
      expect(own?.actor.login).toBe("both-worker");
      expect(own?.payload.blocker_number).toBeNull();
      const { items } = await json(
        await get(
          `/projects/${NEAR}/issues/${blocked}/timeline?limit=100&exclude_actor=${both.user.id}`,
          both,
        ),
      );
      expect(items).toEqual([]);
    } finally {
      await seat(FAR, both, "writer");
    }
  });

  it("does the same for a guest whose card waits on one it cannot see", async () => {
    const own = await card(FAR, guest.headers);
    const hidden = await card(FAR, far.headers);
    expect(
      (
        await send(
          "POST",
          `/projects/${FAR}/issues/${own}/blocked-by`,
          far.headers,
          { ref: `#${hidden}` },
        )
      ).status,
    ).toBe(200);
    await setStatus(FAR, hidden, "closed", farHeaders());
    const [cleared] = await events(FAR, own, guest, "block_cleared");
    expect(cleared?.actor.hidden).toBe(true);
    expect(cleared?.agent_context).toBeNull();
    const [added] = await events(FAR, own, guest, "block_added");
    expect(added?.actor.login).toBe("far-worker");
  });

  it("does not put the card on the writer's calendar for a reader it is not named to", async () => {
    await seat(COMMON, far, "reader");
    await seat(COMMON, near, "reader");
    const { blocked, blocker, id } = await edge();
    expect(
      (
        await send(
          "DELETE",
          `/projects/${FAR}/issues/${blocker}/blocks/${id}`,
          far.headers,
        )
      ).status,
    ).toBe(204);
    const now = Date.now();
    const date = (days: number) =>
      new Date(now + days * 86_400_000).toISOString().slice(0, 10);
    const cards = async (who: Caller) => {
      const page = await json(
        await get(
          `/users/far-worker/activity?from=${date(-1)}&to=${date(1)}&tz=UTC&day=${date(0)}`,
          who,
        ),
      );
      return page.selection.items.map(
        (i: { project: { slug: string }; number: number }) =>
          `${i.project.slug}#${i.number}`,
      );
    };
    expect(await cards(both)).toContain(`${NEAR}#${blocked}`);
    expect(await cards(near)).not.toContain(`${NEAR}#${blocked}`);
  });
});
