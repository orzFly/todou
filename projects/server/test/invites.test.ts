import {
  ACT_AS_HEADER,
  INVITE_ROLES,
  type Invite,
  type InviteCreated,
} from "@todou/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { UserRow } from "../src/auth/pat.ts";
import {
  projectInvites,
  projectInviteUses,
  projectMembers,
  users,
} from "../src/db/system-schema.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Person = { user: UserRow; headers: { authorization: string } };

const DAY_MS = 24 * 60 * 60 * 1000;
const PUBLIC_ORIGIN = "https://todou.example";

const oidcToml = (issuer: string, extra: string[] = []) =>
  [
    "[auth]",
    'mode = "oidc"',
    "[auth.oidc]",
    `issuer = "${issuer}"`,
    'client_id = "todou-test"',
    'client_secret = "test-secret"',
    ...extra,
  ].join("\n");

/** One deployment, with what the cases below do to it over and over. */
function actions(t: TestApp) {
  let people = 0;
  let slugs = 0;

  const send = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
  ) =>
    t.app.request(`/api${path}`, {
      method,
      headers:
        body === undefined
          ? headers
          : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** Somebody with a token that may do what their browser session may. */
  const person = (name: string, instanceAdmin = false): Promise<Person> =>
    addUserWithToken(t.ctx, `${name}-${people++}`, {
      scopes: ["auth", "agents:act"],
      instanceAdmin,
    });

  const project = async (admin: Person) => {
    const slug = `invites-${slugs++}`;
    const res = await send("POST", "/projects", admin.headers, {
      slug,
      name: `Project ${slug}`,
    });
    expect(res.status).toBe(201);
    return { slug, id: (await json(res)).id as number };
  };

  const add = async (slug: string, by: Person, who: Person, role: string) => {
    const res = await send("POST", `/projects/${slug}/members`, by.headers, {
      login: who.user.login,
      role,
    });
    expect(res.status).toBe(201);
  };

  const setRole = async (
    slug: string,
    by: Person,
    who: Person,
    role: string,
  ) => {
    const path = `/projects/${slug}/members/${who.user.id}`;
    const res = await send("PUT", path, by.headers, { role });
    expect(res.status).toBe(204);
  };

  const remove = async (slug: string, by: Person, who: Person) => {
    const path = `/projects/${slug}/members/${who.user.id}`;
    const res = await send("DELETE", path, by.headers);
    expect(res.status).toBe(204);
  };

  const create = async (
    slug: string,
    by: Person,
    input: Record<string, unknown> = {},
  ): Promise<InviteCreated> => {
    const res = await send("POST", `/projects/${slug}/invites`, by.headers, {
      role: "reporter",
      single_use: false,
      expires_in_days: 7,
      ...input,
    });
    expect(res.status).toBe(201);
    return json(res);
  };

  const list = async (slug: string, by: Person): Promise<Invite[]> => {
    const res = await send("GET", `/projects/${slug}/invites`, by.headers);
    expect(res.status).toBe(200);
    return json(res);
  };

  const roleOf = async (projectId: number, who: Person) => {
    const rows = await t.ctx.router
      .system()
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    return rows.find((row) => row.userId === who.user.id)?.role;
  };

  const tables = async () => ({
    invites: await t.ctx.router.system().select().from(projectInvites),
    uses: await t.ctx.router.system().select().from(projectInviteUses),
  });

  return {
    send,
    person,
    project,
    add,
    setRole,
    remove,
    create,
    list,
    roleOf,
    tables,
    revoke: (slug: string, by: Person, id: number) =>
      send("DELETE", `/projects/${slug}/invites/${id}`, by.headers),
    preview: (token: string) => send("POST", "/invites/preview", {}, { token }),
    open: (token: string, by: Person) =>
      send("POST", "/invites/open", by.headers, { token }),
    join: (token: string, by: Person) =>
      send("POST", "/invites/join", by.headers, { token }),
  };
}

let idp: StubIssuer;
let t: TestApp;
let on: ReturnType<typeof actions>;
let alice: Person;

beforeAll(async () => {
  idp = await startStubIssuer("todou-test");
  t = await makeTestApp("shared", {
    publicOrigin: PUBLIC_ORIGIN,
    extraToml: oidcToml(idp.origin),
  });
  on = actions(t);
  alice = await on.person("alice");
});

afterAll(async () => {
  await t.cleanup();
  await idp.close();
});

const DEAD = {
  status: 404,
  body: '{"error":{"code":"not_found","message":"invite not found"}}',
};
const answerOf = async (res: Response) => ({
  status: res.status,
  body: await res.text(),
});

describe("making a link", () => {
  it("gives every role below admin, for 1, 7 or 30 days", async () => {
    const { slug } = await on.project(alice);
    for (const role of INVITE_ROLES) {
      for (const days of [1, 7, 30]) {
        const before = Date.now();
        const made = await on.create(slug, alice, {
          role,
          expires_in_days: days,
        });
        expect(made.role).toBe(role);
        const lives = Date.parse(made.expires_at) - before;
        expect(Math.abs(lives - days * DAY_MS)).toBeLessThan(60_000);
      }
    }
    for (const wrong of [
      { role: "admin" },
      { role: "owner" },
      { expires_in_days: 31 },
      { expires_in_days: 365 },
      { expires_in_days: null },
      { single_use: undefined },
    ]) {
      const res = await on.send(
        "POST",
        `/projects/${slug}/invites`,
        alice.headers,
        {
          role: "reporter",
          single_use: true,
          expires_in_days: 7,
          ...wrong,
        },
      );
      expect(res.status, JSON.stringify(wrong)).toBe(422);
    }
  });

  it("shows the token in its answer and leaves it nowhere else", async () => {
    const said: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => {
        said.push(args.map(String).join(" "));
      }),
    );
    try {
      const { slug } = await on.project(alice);
      const bob = await on.person("bob");
      const made = await on.create(slug, alice, { single_use: true });
      expect(made.token).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(made.prefix).toBe(made.token.slice(0, 6));

      const { token, ...listed } = made;
      expect(await on.list(slug, alice)).toEqual([listed]);

      const answers = [
        await on.preview(token),
        await on.open(token, bob),
        await on.join(token, bob),
        await on.join(token, bob),
        await on.join(token, await on.person("carol")),
        await on.open(token, await on.person("dave")),
        // What a hand-made request gets wrong is told apart by its shape,
        // never by repeating what it sent.
        await on.send(
          "POST",
          "/invites/preview",
          {},
          { token: token.repeat(4) },
        ),
        await on.send("POST", "/invites/preview", {}, { token: [token] }),
        await on.send("POST", "/invites/preview", {}, { [token]: token }),
        await t.app.request("/api/invites/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: `{"token":"${token}`,
        }),
        await t.app.request(`/api/invites/${token}`),
        await t.app.request("/api/invites/preview", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: token,
        }),
      ];
      for (const [i, res] of answers.entries()) {
        const { status, body } = await answerOf(res);
        expect(body, `answer ${i}, ${status}`).not.toContain(token);
      }

      const stored = JSON.stringify(await on.tables());
      expect(stored).toContain(made.prefix);
      expect(stored).not.toContain(token);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const made = said.join("\n");
    const { invites } = await on.tables();
    for (const { prefix } of invites) expect(made).not.toContain(prefix);
  });

  it("does not let a failing database put the token in the log", async () => {
    const said: unknown[] = [];
    const broken = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: oidcToml(idp.origin),
    });
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      said.push(...args);
    });
    try {
      // The database's own refusal, because that is the error which carries the
      // statement and everything that was sent with it.
      await broken.ctx.router
        .system()
        .execute(sql`drop table ${projectInvites} cascade`);
      const token = "abcdefghijklmnopqrstuvwxyz012345";
      const res = await broken.app.request("/api/invites/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(await answerOf(res)).toEqual({
        status: 500,
        body: '{"error":{"code":"internal","message":"internal server error"}}',
      });
      const { inspect } = await import("node:util");
      expect(inspect(said, { depth: null })).toContain("project_invites");
      expect(inspect(said, { depth: null })).not.toContain(token);
    } finally {
      spy.mockRestore();
      await broken.cleanup();
    }
  });

  it("is an admin's, in person", async () => {
    const { slug } = await on.project(alice);
    const stranger = await on.person("stranger");
    const writer = await on.person("writer");
    await on.add(slug, alice, writer, "writer");
    const bot = await addUserWithToken(t.ctx, `bot-${slug}`, {
      kind: "machine",
      ownerId: alice.user.id,
      // Never issued by the API; the refusal must not rest on that alone.
      scopes: ["auth"],
    });
    await on.add(slug, alice, bot, "admin");
    const plain = await addUserWithToken(t.ctx, `plain-${slug}`);
    await on.add(slug, alice, plain, "admin");
    const { id } = await on.create(slug, alice);

    const cases: [string, Record<string, string>, number, string][] = [
      ["a stranger", stranger.headers, 404, "not_found"],
      ["a writer", writer.headers, 403, "forbidden"],
      ["an admin's agent", bot.headers, 403, "forbidden"],
      [
        "an admin acting as their agent",
        { ...alice.headers, [ACT_AS_HEADER]: bot.user.login },
        403,
        "forbidden",
      ],
      ["a token without auth", plain.headers, 403, "scope_required"],
    ];
    for (const [who, headers, status, code] of cases) {
      const make = await on.send("POST", `/projects/${slug}/invites`, headers, {
        role: "reader",
        single_use: true,
        expires_in_days: 1,
      });
      expect(make.status, `${who} making one`).toBe(status);
      expect((await json(make)).error.code, `${who} making one`).toBe(code);
      const path = `/projects/${slug}/invites/${id}`;
      const end = await on.send("DELETE", path, headers);
      expect(end.status, `${who} revoking one`).toBe(status);
      expect((await json(end)).error.code, `${who} revoking one`).toBe(code);
    }
    expect((await on.list(slug, alice)).map((i) => i.id)).toEqual([id]);

    for (const [who, headers, status] of [
      ["a stranger", stranger.headers, 404],
      ["a writer", writer.headers, 403],
      ["an admin's agent", bot.headers, 200],
    ] as const) {
      const res = await on.send("GET", `/projects/${slug}/invites`, headers);
      expect(res.status, `${who} listing them`).toBe(status);
    }
  });

  it("is refused in single mode, where everybody is the administrator", async () => {
    const single = await makeTestApp();
    try {
      const at = actions(single);
      const cookie = await single.login();
      const made = await at.send(
        "POST",
        "/projects",
        { cookie },
        {
          slug: "demo",
          name: "Demo",
        },
      );
      expect(made.status).toBe(201);
      const res = await at.send(
        "POST",
        "/projects/demo/invites",
        { cookie },
        {
          role: "reporter",
          single_use: true,
          expires_in_days: 7,
        },
      );
      expect(res.status).toBe(400);
      expect((await json(res)).error.code).toBe("wrong_auth_mode");
      expect((await at.tables()).invites).toEqual([]);
    } finally {
      await single.cleanup();
    }
  });
});

describe("the list", () => {
  it("has what still works, newest first, with how many joined", async () => {
    const { slug } = await on.project(alice);
    const first = await on.create(slug, alice, { role: "reader" });
    const spent = await on.create(slug, alice, { single_use: true });
    const gone = await on.create(slug, alice);
    const last = await on.create(slug, alice, { role: "guest" });
    for (const name of ["bob", "carol"]) {
      expect((await on.join(first.token, await on.person(name))).status).toBe(
        200,
      );
    }
    const dave = await on.person("dave");
    expect((await on.join(spent.token, dave)).status).toBe(200);
    expect((await on.revoke(slug, alice, gone.id)).status).toBe(204);

    const listed = await on.list(slug, alice);
    expect(listed.map((i) => [i.id, i.role, i.joined])).toEqual([
      [last.id, "guest", 0],
      [first.id, "reader", 2],
    ]);
    expect(listed[0]?.created_by.login).toBe(alice.user.login);

    const other = await on.project(alice);
    expect(await on.list(other.slug, alice)).toEqual([]);
  });

  it("lets any admin revoke any link, once, and only of their project", async () => {
    const { slug } = await on.project(alice);
    const bob = await on.person("bob");
    await on.add(slug, alice, bob, "admin");
    const made = await on.create(slug, alice);
    const elsewhere = await on.project(bob);
    expect((await on.revoke(elsewhere.slug, bob, made.id)).status).toBe(404);
    expect((await on.preview(made.token)).status).toBe(200);

    expect((await on.revoke(slug, bob, made.id)).status).toBe(204);
    expect(await answerOf(await on.preview(made.token))).toEqual(DEAD);
    expect((await on.revoke(slug, bob, made.id)).status).toBe(404);
    expect((await on.revoke(slug, bob, 999_999)).status).toBe(404);
  });
});

describe("a link that does not work", () => {
  /** Each ends a link that works, so the case below shows both sides of it. */
  const ENDINGS: Record<
    string,
    (at: {
      slug: string;
      root: Person;
      maker: Person;
      invite: InviteCreated;
    }) => unknown
  > = {
    expired: ({ invite }) =>
      t.ctx.router
        .system()
        .update(projectInvites)
        .set({ expiresAt: new Date(Date.now() - 1) })
        .where(eq(projectInvites.id, invite.id)),
    revoked: ({ slug, root, invite }) => on.revoke(slug, root, invite.id),
    "used up": async ({ invite }) =>
      on.join(invite.token, await on.person("first")),
    "made by somebody no longer an admin": ({ slug, root, maker }) =>
      on.setRole(slug, root, maker, "writer"),
    "made by somebody no longer in the project": ({ slug, root, maker }) =>
      on.remove(slug, root, maker),
    "made by an account since disabled": ({ maker }) =>
      t.ctx.router
        .system()
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, maker.user.id)),
  };

  it.each(Object.keys(ENDINGS))(
    "%s: answers as if there had never been one",
    async (how) => {
      const root = await on.person("root");
      const maker = await on.person("maker");
      const visitor = await on.person("visitor");
      const { slug, id } = await on.project(root);
      await on.add(slug, root, maker, "admin");
      const invite = await on.create(slug, maker, { single_use: true });

      const open = await on.open(invite.token, visitor);
      expect(open.status).toBe(200);
      expect((await on.preview(invite.token)).status).toBe(200);
      expect((await on.list(slug, root)).map((i) => i.id)).toEqual([invite.id]);

      await ENDINGS[how]?.({ slug, root, maker, invite });

      expect(await answerOf(await on.preview(invite.token))).toEqual(DEAD);
      expect(await answerOf(await on.open(invite.token, visitor))).toEqual(
        DEAD,
      );
      expect(await answerOf(await on.join(invite.token, visitor))).toEqual(
        DEAD,
      );
      expect(await on.roleOf(id, visitor)).toBeUndefined();
      expect(await on.list(slug, root)).toEqual([]);
    },
  );

  it("stops with its maker's instance admin, where that was all they had", async () => {
    const owner = await on.person("owner");
    const root = await on.person("root", true);
    const { slug } = await on.project(owner);
    const invite = await on.create(slug, root);
    expect((await on.preview(invite.token)).status).toBe(200);
    await t.ctx.router
      .system()
      .update(users)
      .set({ isInstanceAdmin: false })
      .where(eq(users.id, root.user.id));
    expect(await answerOf(await on.preview(invite.token))).toEqual(DEAD);
  });

  it("never was one", async () => {
    const visitor = await on.person("visitor");
    for (const token of ["x", "A".repeat(32), "A".repeat(100)]) {
      expect(await answerOf(await on.preview(token))).toEqual(DEAD);
      expect(await answerOf(await on.open(token, visitor))).toEqual(DEAD);
      expect(await answerOf(await on.join(token, visitor))).toEqual(DEAD);
    }
  });

  it("works again once its maker is an admin again, if it was not revoked", async () => {
    const root = await on.person("root");
    const maker = await on.person("maker");
    const { slug } = await on.project(root);
    await on.add(slug, root, maker, "admin");
    const invite = await on.create(slug, maker);
    await on.setRole(slug, root, maker, "reporter");
    expect((await on.preview(invite.token)).status).toBe(404);
    await on.setRole(slug, root, maker, "admin");
    expect((await on.preview(invite.token)).status).toBe(200);
    expect((await on.join(invite.token, await on.person("bob"))).status).toBe(
      200,
    );
  });
});

describe("looking at a link", () => {
  it("tells whoever is not signed in three things, and uses nothing up", async () => {
    const { slug } = await on.project(alice);
    const bob = await on.person("bob");
    const invite = await on.create(slug, alice, {
      role: "writer",
      single_use: true,
    });
    const before = await on.tables();

    const preview = await on.preview(invite.token);
    expect(preview.status).toBe(200);
    const shown = {
      project_name: `Project ${slug}`,
      invited_by: alice.user.displayName,
      role: "writer",
    };
    expect(await json(preview)).toEqual(shown);
    const open = await on.open(invite.token, bob);
    expect(await json(open)).toEqual({ invite: shown, member: null });

    expect(await on.tables()).toEqual(before);
  });

  it("asks who is there before it opens or joins", async () => {
    const { slug } = await on.project(alice);
    const { token } = await on.create(slug, alice);
    for (const what of ["open", "join"]) {
      const res = await on.send("POST", `/invites/${what}`, {}, { token });
      expect(res.status, what).toBe(401);
    }
  });

  it("is not for agents, their owner's token or not", async () => {
    const { slug, id } = await on.project(alice);
    const bob = await on.person("bob");
    const bot = await addUserWithToken(t.ctx, `bot-${slug}`, {
      kind: "machine",
      ownerId: bob.user.id,
    });
    const { token } = await on.create(slug, alice);
    for (const headers of [
      bot.headers,
      { ...bob.headers, [ACT_AS_HEADER]: bot.user.login },
    ]) {
      for (const what of ["open", "join"]) {
        const res = await on.send("POST", `/invites/${what}`, headers, {
          token,
        });
        expect(res.status, what).toBe(403);
      }
    }
    expect(await on.roleOf(id, bot)).toBeUndefined();
    expect(await on.roleOf(id, bob)).toBeUndefined();
  });
});

describe("joining", () => {
  it.each(INVITE_ROLES)(
    "as %s: gives the role of the link, and says so",
    async (role) => {
      const { slug, id } = await on.project(alice);
      const bob = await on.person("bob");
      const invite = await on.create(slug, alice, { role });
      const events: unknown[] = [];
      const stop = t.ctx.bus.subscribe((_project, event) => {
        events.push(event);
      });
      const res = await on.join(invite.token, bob);
      stop();
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ slug });
      expect(await on.roleOf(id, bob)).toBe(role);
      expect(events).toMatchObject([
        { entity: "member", id: bob.user.id, action: "updated" },
      ]);
      expect((await on.list(slug, alice))[0]?.joined).toBe(1);
    },
  );

  it("changes nothing for somebody who is in already", async () => {
    const { slug, id } = await on.project(alice);
    const bob = await on.person("bob");
    await on.add(slug, alice, bob, "reader");
    const invite = await on.create(slug, alice, {
      role: "writer",
      single_use: true,
    });
    const member = { invite: null, member: { slug, name: `Project ${slug}` } };
    expect(await json(await on.open(invite.token, bob))).toEqual(member);
    const again = await on.join(invite.token, bob);
    expect(again.status).toBe(409);
    expect((await json(again)).error.code).toBe("conflict");
    expect(await on.roleOf(id, bob)).toBe("reader");
    expect((await on.list(slug, alice))[0]?.joined).toBe(0);

    // Whether the link still works is nothing to them.
    await on.revoke(slug, alice, invite.id);
    expect(await json(await on.open(invite.token, bob))).toEqual(member);
    expect((await on.join(invite.token, bob)).status).toBe(409);
  });

  it("lets an instance admin with no seat of their own take one", async () => {
    const { slug, id } = await on.project(alice);
    const root = await on.person("root", true);
    const invite = await on.create(slug, alice, { role: "reader" });
    expect((await json(await on.open(invite.token, root))).member).toBeNull();
    expect((await on.join(invite.token, root)).status).toBe(200);
    expect(await on.roleOf(id, root)).toBe("reader");
  });

  it("lets one person in by a link for one, and more by a link for more", async () => {
    const { slug, id } = await on.project(alice);
    const [bob, carol] = [await on.person("bob"), await on.person("carol")];
    const one = await on.create(slug, alice, { single_use: true });
    expect((await on.join(one.token, bob)).status).toBe(200);
    expect(await answerOf(await on.join(one.token, carol))).toEqual(DEAD);
    expect(await on.roleOf(id, carol)).toBeUndefined();

    const many = await on.create(slug, alice);
    const dave = await on.person("dave");
    expect((await on.join(many.token, carol)).status).toBe(200);
    expect((await on.join(many.token, dave)).status).toBe(200);
  });
});

describe("somebody who was removed", () => {
  it("does not come back by a link that was there, whoever made it", async () => {
    const { slug, id } = await on.project(alice);
    const bob = await on.person("bob");
    const carol = await on.person("carol");
    await on.add(slug, alice, carol, "admin");
    const used = await on.create(slug, alice);
    const unused = await on.create(slug, alice);
    const asleep = await on.create(slug, carol);
    expect((await on.join(used.token, bob)).status).toBe(200);
    await on.setRole(slug, alice, carol, "reader");

    await on.remove(slug, alice, bob);
    // Asleep while bob was removed, and awake again after.
    await on.setRole(slug, alice, carol, "admin");
    for (const { token } of [used, unused, asleep]) {
      expect(await answerOf(await on.open(token, bob))).toEqual(DEAD);
      expect(await answerOf(await on.join(token, bob))).toEqual(DEAD);
      expect((await on.preview(token)).status).toBe(200);
    }
    expect(await on.roleOf(id, bob)).toBeUndefined();

    const later = await on.create(slug, alice, { role: "reader" });
    expect((await on.join(later.token, bob)).status).toBe(200);
    expect(await on.roleOf(id, bob)).toBe("reader");
  });

  it("does not use up a link for one that they never joined by", async () => {
    const { slug } = await on.project(alice);
    const [bob, carol] = [await on.person("bob"), await on.person("carol")];
    await on.add(slug, alice, bob, "reader");
    const one = await on.create(slug, alice, { single_use: true });
    await on.remove(slug, alice, bob);
    expect((await on.list(slug, alice)).map((i) => i.joined)).toEqual([0]);
    expect((await on.join(one.token, carol)).status).toBe(200);
  });

  it("is told they are in once an admin has added them again", async () => {
    const { slug } = await on.project(alice);
    const bob = await on.person("bob");
    const invite = await on.create(slug, alice);
    expect((await on.join(invite.token, bob)).status).toBe(200);
    await on.remove(slug, alice, bob);
    expect((await on.open(invite.token, bob)).status).toBe(404);
    await on.add(slug, alice, bob, "reporter");
    const open = await json(await on.open(invite.token, bob));
    expect(open.member).toEqual({ slug, name: `Project ${slug}` });
  });
});

describe("signing in with a link in hand", () => {
  /** Through the provider and back, as a browser goes. */
  const signIn = async (app: TestApp, token: string) => {
    const start = await app.app.request(
      `/api/auth/login?redirect=${encodeURIComponent(`/invite/${token}`)}`,
    );
    const to = new URL(start.headers.get("location") ?? "");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    // The provider learns nothing of the link it is asked to sign in for.
    expect(decodeURIComponent(to.toString())).not.toContain(token);
    const state = encodeURIComponent(to.searchParams.get("state") ?? "");
    return app.app.request(`/api/auth/callback?code=c&state=${state}`, {
      headers: { cookie },
    });
  };

  it("comes back to the link", async () => {
    const { slug } = await on.project(alice);
    const { token } = await on.create(slug, alice);
    idp.subject = "sub-of-somebody-new";
    idp.idTokenClaims = { preferred_username: "somebody-new" };
    const back = await signIn(t, token);
    expect(back.headers.get("location")).toBe(`/invite/${token}`);
    const cookie = back.headers
      .getSetCookie()
      .find((line) => line.startsWith("__Host-todou_session="))
      ?.split(";")[0] as string;
    const headers = { cookie, origin: PUBLIC_ORIGIN };
    const join = await on.send("POST", "/invites/join", headers, { token });
    expect(join.status).toBe(200);
  });

  it.each([
    ["auto_create = false", "provision_denied"],
    ['allowed_email_domains = ["corp.example"]', "admission_denied"],
  ])("does not get a new person past %s", async (setting, refusal) => {
    const strict = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: oidcToml(idp.origin, [setting]),
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const at = actions(strict);
      const admin = await at.person("admin");
      const { slug } = await at.project(admin);
      const { token } = await at.create(slug, admin);
      expect((await at.preview(token)).status).toBe(200);

      idp.subject = `refused-${refusal}`;
      idp.idTokenClaims = {
        preferred_username: "refused",
        email: "refused@elsewhere.example",
      };
      const before = await strict.ctx.router.system().select().from(users);
      const back = await signIn(strict, token);
      const to = new URL(back.headers.get("location") ?? "", PUBLIC_ORIGIN);
      expect(to.pathname).toBe("/login");
      expect(to.searchParams.get("error")).toBe(refusal);
      // Another try from there still ends at the link.
      expect(to.searchParams.get("redirect")).toBe(`/invite/${token}`);
      expect(await strict.ctx.router.system().select().from(users)).toEqual(
        before,
      );
      expect(JSON.stringify(errors.mock.calls)).not.toContain(token);
    } finally {
      errors.mockRestore();
      await strict.cleanup();
    }
  });

  it("does not get a new person past a forward deployment's settings either", async () => {
    // The test client has no socket, so no peer to trust: stand one in.
    const peer = {
      incoming: { socket: { remoteAddress: "127.0.0.1" } },
    } as never;
    for (const [settings, status] of [
      [[], 200],
      [["auto_create = false"], 403],
      [['allowed_groups = ["staff"]', 'groups_header = "X-Groups"'], 403],
    ] as const) {
      const forward = await makeTestApp("shared", {
        extraToml: [
          "[http]",
          `public_origin = "${PUBLIC_ORIGIN}"`,
          'trusted_proxies = ["127.0.0.1"]',
          "[auth]",
          'mode = "forward"',
          "[auth.forward]",
          'user_header = "X-User"',
          ...settings,
        ].join("\n"),
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const at = actions(forward);
        const admin = await at.person("admin");
        const { slug } = await at.project(admin);
        const { token } = await at.create(slug, admin);
        const res = await forward.app.request(
          "/api/invites/open",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-user": "newcomer",
              origin: PUBLIC_ORIGIN,
            },
            body: JSON.stringify({ token }),
          },
          peer,
        );
        expect(res.status, settings.join()).toBe(status);
        expect(JSON.stringify(errors.mock.calls)).not.toContain(token);
      } finally {
        errors.mockRestore();
        await forward.cleanup();
      }
    }
  });
});
