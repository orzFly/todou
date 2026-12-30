import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/driver.ts";
import { projectMembers, projects, users } from "../src/db/system-schema.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * That membership writes really are serialized on the project row (T-340).
 *
 * The barrier has to come from outside the app. Two requests fired at it
 * together are put in order a layer above this code, so a test built that way
 * passes with the lock removed — it proves nothing. Here the test holds the
 * lock itself, in its own transaction, and asks whether the write waits.
 *
 * Needs a real server: PGlite is one embedded connection, so the holding
 * transaction would block the write whether or not it asked for the row.
 *
 *   TODOU_TEST_POSTGRES_URL=postgres://postgres:pg@127.0.0.1:54329/postgres \
 *     pnpm --filter @todou/server exec vitest run test/members-postgres.test.ts
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

describe.skipIf(!PG_URL)("membership writes serialize on the project", () => {
  let t: TestApp;
  // The database persists across runs; a unique suffix isolates each one.
  const tag = `mempg-${Date.now().toString(36)}`;

  beforeAll(async () => {
    t = await makeTestApp("shared", {
      systemUrl: PG_URL,
      publicOrigin: "https://todou.example",
      // single mode makes no invite links. Nobody signs in here, so nothing
      // has to answer at the issuer's address.
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        'issuer = "http://127.0.0.1:1"',
        'client_id = "todou"',
        'client_secret = "todou-secret"',
      ].join("\n"),
    });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  const sending = (headers: Record<string, string>) => ({
    "content-type": "application/json",
    ...headers,
  });

  it("waits while another transaction holds the project row", async () => {
    const alice = await addUserWithToken(t.ctx, `${tag}-alice`);
    const bob = await addUserWithToken(t.ctx, `${tag}-bob`);
    const slug = `${tag}-p`;

    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: sending(alice.headers),
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(created.status).toBe(201);
    const projectId = (await json(created)).id as number;

    // Bob is already a member, so the write under test is an UPDATE of his
    // role. That matters: an INSERT into `project_members` takes a key-share
    // lock on the `projects` row it references, which the barrier below would
    // block all on its own — and the test would then pass with the lock
    // removed, proving nothing. An UPDATE that leaves `project_id` alone
    // touches no foreign key, so the only thing that can hold it up is the
    // lock this test is here to check.
    const joined = await t.app.request(`/api/projects/${slug}/members`, {
      method: "POST",
      headers: sending(alice.headers),
      body: JSON.stringify({ login: bob.user.login, role: "writer" }),
    });
    expect(joined.status).toBe(201);

    const system = t.ctx.router.system();
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });

    const holder = system.transaction(async (tx) => {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");
      acquired();
      await held;
    });
    await locked;

    let settled = false;
    const write = Promise.resolve(
      t.app.request(`/api/projects/${slug}/members/${bob.user.id}`, {
        method: "PUT",
        headers: sending(alice.headers),
        body: JSON.stringify({ role: "reader" }),
      }),
    ).then((res) => {
      settled = true;
      return res;
    });

    await new Promise((resolve) => setTimeout(resolve, 400));
    // The discriminating assertion. Without the `for update` in
    // `writeMembership` the write does not care that this transaction is
    // sitting on the row, and has long since finished by now.
    expect(settled).toBe(false);

    release();
    await holder;
    expect((await write).status).toBe(204);

    const rows = await system
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    expect(rows).toHaveLength(2);
  });

  it("clamps a machine that only became too high while the write waited", async () => {
    const alice = await addUserWithToken(t.ctx, `${tag}-l-alice`);
    const bob = await addUserWithToken(t.ctx, `${tag}-l-bob`);
    const bot = await addUserWithToken(t.ctx, `${tag}-l-bot`, {
      kind: "machine",
      ownerId: bob.user.id,
    });
    const slug = `${tag}-l`;

    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: sending(alice.headers),
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(created.status).toBe(201);
    const projectId = (await json(created)).id as number;

    for (const [login, role] of [
      [bob.user.login, "admin"],
      // Below what bob is about to be demoted to, so it is not collateral
      // when the demotion is planned and never enters that set.
      [bot.user.login, "reader"],
    ] as const) {
      const res = await t.app.request(`/api/projects/${slug}/members`, {
        method: "POST",
        headers: sending(alice.headers),
        body: JSON.stringify({ login, role }),
      });
      expect(res.status).toBe(201);
    }

    const system = t.ctx.router.system();
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = system.transaction(async (tx) => {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");
      acquired();
      await held;
    });
    await locked;

    const demote = t.app.request(
      `/api/projects/${slug}/members/${bob.user.id}`,
      {
        method: "PUT",
        headers: sending(alice.headers),
        body: JSON.stringify({ role: "reporter" }),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    // Raised while the demotion waits — legal at this instant, because bob is
    // still admin. Written on this connection because the API would want the
    // same lock.
    await system
      .update(projectMembers)
      .set({ role: "admin" })
      .where(eq(projectMembers.userId, bot.user.id));

    release();
    await holder;
    expect((await demote).status).toBe(204);

    // Reading the collateral set before the lock misses this row entirely: it
    // was under the new role when the set was built, so no later check has
    // anything to judge, and the machine is left outranking its owner for
    // good.
    const rows = await system
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    const byUser = Object.fromEntries(rows.map((r) => [r.userId, r.role]));
    expect(byUser[bob.user.id]).toBe("reporter");
    expect(byUser[bot.user.id]).toBe("reporter");
  });

  it("does not put back a collateral row somebody removed meanwhile", async () => {
    const alice = await addUserWithToken(t.ctx, `${tag}-r-alice`);
    const bob = await addUserWithToken(t.ctx, `${tag}-r-bob`);
    const bot = await addUserWithToken(t.ctx, `${tag}-r-bot`, {
      kind: "machine",
      ownerId: bob.user.id,
    });
    const slug = `${tag}-r`;

    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: sending(alice.headers),
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(created.status).toBe(201);
    const projectId = (await json(created)).id as number;

    for (const [login, role] of [
      [bob.user.login, "admin"],
      [bot.user.login, "admin"],
    ] as const) {
      const res = await t.app.request(`/api/projects/${slug}/members`, {
        method: "POST",
        headers: sending(alice.headers),
        body: JSON.stringify({ login, role }),
      });
      expect(res.status).toBe(201);
    }

    const system = t.ctx.router.system();
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = system.transaction(async (tx) => {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");
      acquired();
      await held;
    });
    await locked;

    // Alice demotes bob. The plan is read now — it names the machine, which
    // is above bob's new role and has to come down with him — and then parks
    // on the lock this test is holding.
    const demote = t.app.request(
      `/api/projects/${slug}/members/${bob.user.id}`,
      {
        method: "PUT",
        headers: sending(alice.headers),
        body: JSON.stringify({ role: "reporter" }),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    // Meanwhile the machine leaves the project. Done on this connection
    // rather than through the API, which would want the same lock.
    await system
      .delete(projectMembers)
      .where(eq(projectMembers.userId, bot.user.id));

    release();
    await holder;
    expect((await demote).status).toBe(204);

    // The clamp must not have recreated it.
    //
    // This asserts the end state, and it no longer isolates the `update` that
    // produces it: with the collateral set enumerated under the lock the
    // machine is simply absent from it, so the upsert branch never runs and
    // restoring it leaves this green. What still turns this red is the two
    // together — pre-lock enumeration and upsert — which is the shape the
    // resurrection actually had. The `update` itself is unguarded; see the
    // note on that branch in members.ts.
    const rows = await system
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    expect(rows.map((r) => r.userId).sort()).toEqual(
      [alice.user.id, bob.user.id].sort(),
    );
  });

  /** Runs `write` in a transaction that stays open until `release`. */
  async function holding(
    write: (tx: Db) => Promise<unknown>,
  ): Promise<{ release: () => Promise<void> }> {
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = t.ctx.router.system().transaction(async (tx) => {
      await write(tx);
      acquired();
      await held;
    });
    await locked;
    return {
      release: async () => {
        release();
        await holder;
      },
    };
  }

  const lockProject = (projectId: number) => (tx: Db) =>
    tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");

  /** An instance admin with an agent, and a project neither is in. */
  async function placement(name: string) {
    const alice = await addUserWithToken(t.ctx, `${tag}-${name}-alice`);
    const root = await addUserWithToken(t.ctx, `${tag}-${name}-root`, {
      instanceAdmin: true,
      scopes: ["auth"],
    });
    const bot = await addUserWithToken(t.ctx, `${tag}-${name}-bot`, {
      kind: "machine",
      ownerId: root.user.id,
    });
    const slug = `${tag}-${name}`;
    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: sending(alice.headers),
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(created.status).toBe(201);
    const projectId = (await json(created)).id as number;
    let settled = false;
    return {
      alice,
      root,
      bot,
      projectId,
      settled: () => settled,
      place: () =>
        Promise.resolve(
          t.app.request(`/api/projects/${slug}/members/${bot.user.id}`, {
            method: "PUT",
            headers: sending(root.headers),
            body: JSON.stringify({ role: "writer" }),
          }),
        ).then((res) => {
          settled = true;
          return res;
        }),
      members: async () =>
        (
          await t.ctx.router
            .system()
            .select({ userId: projectMembers.userId })
            .from(projectMembers)
            .where(eq(projectMembers.projectId, projectId))
        ).map((row) => row.userId),
    };
  }

  it("adds nobody for an owner whose instance admin goes while the write waits for their row", async () => {
    const p = await placement("rev");
    // Not `for update`: the key-share lock a new membership takes on its
    // user would wait for that by itself, and this would pass without the
    // lock it is here to check.
    const { release } = await holding((tx) =>
      tx
        .update(users)
        .set({ isInstanceAdmin: false })
        .where(eq(users.id, p.root.user.id)),
    );

    const write = p.place();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(p.settled()).toBe(false);

    await release();
    expect((await write).status).toBe(409);
    expect(await p.members()).toEqual([p.alice.user.id]);
  });

  it("revokes instance admin while a placement waits for the project, which then adds nobody", async () => {
    const p = await placement("order");
    const chief = await addUserWithToken(t.ctx, `${tag}-order-chief`, {
      instanceAdmin: true,
      scopes: ["auth"],
    });
    const { release } = await holding(lockProject(p.projectId));

    const write = p.place();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(p.settled()).toBe(false);

    // Finishes with the project still held: it never waits for one, which is
    // what keeps the two from deadlocking.
    const revoked = await t.app.request(
      `/api/admin/users/${p.root.user.id}/instance-admin`,
      {
        method: "PUT",
        headers: sending(chief.headers),
        body: JSON.stringify({ instance_admin: false }),
      },
    );
    expect(revoked.status).toBe(200);

    await release();
    expect((await write).status).toBe(409);
    expect(await p.members()).toEqual([p.alice.user.id]);
  });

  const post = (
    path: string,
    headers: Record<string, string>,
    body: unknown,
  ): Promise<Response> =>
    Promise.resolve(
      t.app.request(`/api${path}`, {
        method: "POST",
        headers: sending(headers),
        body: JSON.stringify(body),
      }),
    );

  /** A project of alice's, and how she makes a link into it (T-674). */
  async function inviting(name: string) {
    const alice = await addUserWithToken(t.ctx, `${tag}-${name}-alice`, {
      scopes: ["auth"],
    });
    const slug = `${tag}-${name}`;
    const created = await post("/projects", alice.headers, {
      slug,
      name: slug,
    });
    expect(created.status).toBe(201);
    return {
      slug,
      projectId: (await json(created)).id as number,
      make: () =>
        post(`/projects/${slug}/invites`, alice.headers, {
          role: "reader",
          single_use: true,
          expires_in_days: 7,
        }),
    };
  }

  it("lets one of two people in who press Join on a link for one together", async () => {
    const p = await inviting("race");
    const { token } = await json(await p.make());
    const [bob, carol] = [
      await addUserWithToken(t.ctx, `${tag}-race-bob`),
      await addUserWithToken(t.ctx, `${tag}-race-carol`),
    ];
    // Both are past everything that is asked ahead of the lock, and wait for
    // it: what is asked under it decides alone.
    const { release } = await holding(lockProject(p.projectId));
    let answered = 0;
    const joins = [bob, carol].map((who) =>
      post("/invites/join", who.headers, { token }).then((res) => {
        answered++;
        return res.status;
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(answered).toBe(0);

    await release();
    expect((await Promise.all(joins)).sort()).toEqual([200, 404]);
    const members = await t.ctx.router
      .system()
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, p.projectId));
    // The one who made the project, and one more.
    expect(members).toHaveLength(2);
  });

  it("makes no link while a removal is under way, which would not have seen it", async () => {
    const p = await inviting("remove");
    // As `writeMembership` holds it while it closes the links that are there.
    const { release } = await holding(lockProject(p.projectId));
    let answered = false;
    const made = p.make().then((res) => {
      answered = true;
      return res.status;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(answered).toBe(false);
    await release();
    expect(await made).toBe(201);
  });
});
