import { ACT_AS_HEADER } from "@todou/shared";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.ts";
import {
  sessions,
  tokens,
  userIdentities,
  users,
} from "../src/db/system-schema.ts";
import { issueToken } from "../src/services/tokens.ts";
import {
  addUserWithToken,
  countStatements,
  makeTestApp,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Headers = Record<string, string>;

/** Smallest valid PNG: what the avatar routes accept. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (ch) => ch.charCodeAt(0),
);

/** Sends to `/api/admin/users…` with a JSON body when there is one. */
function caller(t: TestApp) {
  return (
    method: string,
    path: string,
    headers: Headers,
    body?: unknown,
  ): Promise<Response> =>
    Promise.resolve(
      t.app.request(`/api/admin/users${path}`, {
        method,
        headers:
          body === undefined
            ? headers
            : { ...headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
}

async function tokenFor(
  t: TestApp,
  userId: number,
  name: string,
  scopes: ("auth" | "agents:act")[] = [],
): Promise<Headers> {
  const token = await issueToken(t.ctx.router.system(), userId, {
    name,
    scopes,
  });
  return { authorization: `Bearer ${token.token}` };
}

async function sessionFor(t: TestApp, userId: number): Promise<Headers> {
  const session = await createSession(t.ctx.router.system(), userId);
  return { cookie: `todou_session=${session.value}` };
}

/** Administration → Users (T-909), in single mode unless stated. */
describe("admin account routes", () => {
  let t: TestApp;
  let call: ReturnType<typeof caller>;
  let adminId: number;
  /** The built-in account's session: an instance admin. */
  let session: Headers;
  /** Its tokens, with and without `auth`. */
  let adminAuth: Headers;
  let adminPlain: Headers;
  let people = 0;

  /** A person with a token, and an agent of theirs with one. */
  const person = async (opts: { instanceAdmin?: boolean } = {}) => {
    const login = `pal-${++people}`;
    const human = await addUserWithToken(t.ctx, login, {
      instanceAdmin: opts.instanceAdmin,
      scopes: ["agents:act", "auth"],
    });
    const agent = await addUserWithToken(t.ctx, `${login}-bot`, {
      kind: "machine",
      ownerId: human.user.id,
    });
    return { ...human, agent };
  };

  const row = async (id: number) =>
    (
      await t.ctx.router.system().select().from(users).where(eq(users.id, id))
    )[0];

  beforeAll(async () => {
    t = await makeTestApp();
    call = caller(t);
    session = { cookie: await t.login() };
    adminId = (await json(await t.app.request("/api/me", { headers: session })))
      .id;
    adminAuth = await tokenFor(t, adminId, "admin-auth", ["auth"]);
    adminPlain = await tokenFor(t, adminId, "admin-plain");
  });

  afterAll(async () => {
    await t.cleanup();
  });

  describe("who may call them", () => {
    const ROUTES: [string, string, unknown?][] = [
      ["GET", ""],
      ["PATCH", "/{ref}", { display_name: "x" }],
      ["POST", "/{ref}/avatar"],
      ["DELETE", "/{ref}/avatar"],
      ["PUT", "/{ref}/instance-admin", { instance_admin: true }],
      ["POST", "/{ref}/disable"],
      ["POST", "/{ref}/enable"],
      ["PUT", "/{ref}/identities/forward", { subject: "s" }],
      ["DELETE", "/{ref}/identities/forward"],
    ];

    const send = (
      [method, path, body]: (typeof ROUTES)[number],
      ref: string,
      headers: Headers,
    ) => {
      const url = path.replace("{ref}", ref);
      if (url.endsWith("/avatar") && method === "POST") {
        const form = new FormData();
        form.set("file", new File([PNG], "a.png", { type: "image/png" }));
        return t.app.request(`/api/admin/users${url}`, {
          method,
          headers,
          body: form,
        });
      }
      return call(method, url, headers, body);
    };

    it("refuses a person, an agent, and an instance admin acting as an agent", async () => {
      const p = await person();
      const actingAs = {
        ...(await tokenFor(t, adminId, "admin-acts", ["agents:act"])),
        [ACT_AS_HEADER]: p.agent.user.login,
      };
      for (const route of ROUTES) {
        for (const headers of [p.headers, p.agent.headers, actingAs]) {
          const res = await send(route, p.user.login, headers);
          expect(res.status, `${route[0]} ${route[1]}`).toBe(403);
          expect((await json(res)).error.code).toBe("forbidden");
        }
      }
    });

    it("404s an account that does not exist", async () => {
      for (const route of ROUTES.slice(1)) {
        const res = await send(route, "nobody-here", adminAuth);
        expect(res.status, `${route[0]} ${route[1]}`).toBe(404);
        expect((await json(res)).error.message).toBe("user not found");
      }
    });

    it("finds one account by id and by login alike", async () => {
      const p = await person();
      const byId = await json(
        await call("POST", `/${p.user.id}/enable`, adminAuth),
      );
      const byLogin = await json(
        await call("POST", `/${p.user.login}/enable`, adminAuth),
      );
      expect(byId.id).toBe(p.user.id);
      expect(byLogin).toEqual(byId);
    });
  });

  it("lists every account by id, with owners, disablement and every sign-in", async () => {
    const p = await person();
    const gone = await person();
    const at = new Date("2026-12-01T00:00:00.000Z");
    const db = t.ctx.router.system();
    await db
      .update(users)
      .set({ disabledAt: at })
      .where(eq(users.id, gone.user.id));
    await db.insert(userIdentities).values([
      { provider: "legacy", subject: "old-sub", userId: p.user.id },
      {
        provider: "forward",
        subject: "p-fwd",
        userId: p.user.id,
        upstreamName: "pal",
      },
    ]);

    const res = await call("GET", "", adminPlain);
    expect(res.status).toBe(200);
    const list = await json(res);
    const ids = list.map((u: { id: number }) => u.id);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => a - b));

    const byLogin = (login: string) =>
      list.find((u: { login: string }) => u.login === login);
    expect(byLogin("user").identities).toMatchObject([
      { provider: "single", subject: "builtin" },
    ]);
    expect(byLogin(p.user.login)).toMatchObject({
      kind: "human",
      owner: null,
      disabled_at: null,
      identities: [
        { provider: "forward", subject: "p-fwd", upstream_name: "pal" },
        { provider: "legacy", subject: "old-sub", upstream_name: null },
      ],
    });
    expect(byLogin(p.agent.user.login)).toMatchObject({
      kind: "machine",
      owner: { id: p.user.id, login: p.user.login },
      identities: [],
    });
    expect(byLogin(gone.user.login).disabled_at).toBe(at.toISOString());
    // The agent of a disabled owner carries its own null.
    expect(byLogin(gone.agent.user.login).disabled_at).toBeNull();
  });

  describe("editing", () => {
    it("renames a person and an agent; a taken login is 409", async () => {
      const p = await person();
      const human = await call("PATCH", `/${p.user.id}`, adminPlain, {
        display_name: "Renamed",
        login: `${p.user.login}-new`,
      });
      expect(human.status).toBe(200);
      expect(await json(human)).toMatchObject({
        display_name: "Renamed",
        login: `${p.user.login}-new`,
      });
      const found = await t.app.request(`/api/users/${p.user.login}-new`, {
        headers: session,
      });
      expect((await json(found)).id).toBe(p.user.id);

      const bot = await call("PATCH", `/${p.agent.user.id}`, adminPlain, {
        display_name: "Bot renamed",
        login: `${p.agent.user.login}-new`,
      });
      expect(await json(bot)).toMatchObject({
        display_name: "Bot renamed",
        login: `${p.agent.user.login}-new`,
      });

      const clash = await call("PATCH", `/${p.user.id}`, adminPlain, {
        login: "user",
      });
      expect(clash.status).toBe(409);
      expect((await json(clash)).error.message).toBe(
        'login "user" is already taken',
      );
    });

    it("uploads and removes an avatar", async () => {
      const p = await person();
      const form = new FormData();
      form.set("file", new File([PNG], "a.png", { type: "image/png" }));
      const up = await t.app.request(`/api/admin/users/${p.user.id}/avatar`, {
        method: "POST",
        headers: adminPlain,
        body: form,
      });
      expect(up.status).toBe(200);
      expect((await json(up)).avatar_url).toMatch(
        new RegExp(`^/api/users/${p.user.id}/avatar\\?v=`),
      );
      const down = await call("DELETE", `/${p.user.id}/avatar`, adminPlain);
      expect(down.status).toBe(200);
      expect((await json(down)).avatar_url).toBeNull();
    });
  });

  describe("instance admin", () => {
    const setAdmin = (ref: number, value: boolean, headers = adminAuth) =>
      call("PUT", `/${ref}/instance-admin`, headers, { instance_admin: value });

    it("grants and revokes someone else's, read back from the list", async () => {
      const p = await person();
      const up = await setAdmin(p.user.id, true);
      expect(up.status).toBe(200);
      expect((await json(up)).is_instance_admin).toBe(true);
      expect((await row(p.user.id))?.isInstanceAdmin).toBe(true);
      const down = await setAdmin(p.user.id, false);
      expect((await json(down)).is_instance_admin).toBe(false);
      expect((await row(p.user.id))?.isInstanceAdmin).toBe(false);
    });

    it("refuses revoking one's own, an agent, and a disabled person", async () => {
      const own = await setAdmin(adminId, false);
      expect(own.status).toBe(409);
      expect((await json(own)).error.message).toBe(
        "you cannot revoke your own instance admin; another instance admin can",
      );
      expect((await row(adminId))?.isInstanceAdmin).toBe(true);

      const p = await person();
      const agent = await setAdmin(p.agent.user.id, true);
      expect(agent.status).toBe(422);
      expect((await json(agent)).error.message).toBe(
        `"${p.agent.user.login}" is an agent; instance admin is only for people`,
      );

      await t.ctx.router
        .system()
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, p.user.id));
      const disabled = await setAdmin(p.user.id, true);
      expect(disabled.status).toBe(409);
      expect((await json(disabled)).error.message).toBe(
        `"${p.user.login}" is deactivated; reactivate the account before making it an instance admin`,
      );
    });

    it("answers 200 without writing when nothing changes", async () => {
      const p = await person();
      let res: Response | undefined;
      const log = await countStatements(t, async () => {
        res = await setAdmin(p.user.id, false);
      });
      expect(res?.status).toBe(200);
      expect(
        log.statements.filter((s) => /^\s*update\s+"users"/i.test(s.sql)),
      ).toEqual([]);
    });

    it("needs auth on a token, and takes a session as it is", async () => {
      const p = await person();
      const plain = await setAdmin(p.user.id, true, adminPlain);
      expect(plain.status).toBe(403);
      expect((await json(plain)).error.code).toBe("scope_required");
      expect((await row(p.user.id))?.isInstanceAdmin).toBe(false);
      expect((await setAdmin(p.user.id, true, adminAuth)).status).toBe(200);
      expect((await setAdmin(p.user.id, false, session)).status).toBe(200);
    });
  });

  describe("disabling", () => {
    const me = (headers: Headers) => t.app.request("/api/me", { headers });

    it("signs a person out, stops their tokens and their agents' until re-enabled", async () => {
      const p = await person();
      const theirSession = await sessionFor(t, p.user.id);
      expect((await me(theirSession)).status).toBe(200);

      const res = await call("POST", `/${p.user.id}/disable`, adminPlain);
      expect(res.status).toBe(200);
      expect((await json(res)).disabled_at).not.toBeNull();
      expect((await me(theirSession)).status).toBe(401);
      expect((await me(p.headers)).status).toBe(401);
      expect((await me(p.agent.headers)).status).toBe(401);
      const left = await t.ctx.router
        .system()
        .select()
        .from(sessions)
        .where(eq(sessions.userId, p.user.id));
      expect(left).toEqual([]);

      const back = await call("POST", `/${p.user.id}/enable`, adminPlain);
      expect((await json(back)).disabled_at).toBeNull();
      expect((await me(p.headers)).status).toBe(200);
      expect((await me(p.agent.headers)).status).toBe(200);
      expect((await me(theirSession)).status).toBe(401);
    });

    it("refuses one's own account", async () => {
      const res = await call("POST", `/${adminId}/disable`, adminPlain);
      expect(res.status).toBe(409);
      expect((await json(res)).error.message).toBe(
        "you cannot disable your own account",
      );
    });

    it("keeps the first date when disabling twice", async () => {
      const p = await person();
      const first = await json(
        await call("POST", `/${p.user.id}/disable`, adminPlain),
      );
      const second = await call("POST", `/${p.user.id}/disable`, adminPlain);
      expect(second.status).toBe(200);
      expect((await json(second)).disabled_at).toBe(first.disabled_at);
    });

    it("can disable another instance admin, who stays one", async () => {
      const p = await person({ instanceAdmin: true });
      await call("POST", `/${p.user.id}/disable`, adminPlain);
      const back = await json(
        await call("POST", `/${p.user.id}/enable`, adminPlain),
      );
      expect(back.is_instance_admin).toBe(true);
    });

    it("revokes an agent's tokens for good, as its owner's disable does", async () => {
      const p = await person();
      const res = await call("POST", `/${p.agent.user.id}/disable`, adminPlain);
      expect(res.status).toBe(200);
      const live = await t.ctx.router
        .system()
        .select()
        .from(tokens)
        .where(
          and(eq(tokens.userId, p.agent.user.id), isNull(tokens.revokedAt)),
        );
      expect(live).toEqual([]);
      await call("POST", `/${p.agent.user.id}/enable`, adminPlain);
      expect((await me(p.agent.headers)).status).toBe(401);
    });
  });
});

/**
 * Another admin demotes or disables this one between authentication and the
 * write: the hook puts the write exactly there (T-909).
 */
describe("an admin demoted or disabled mid-request", () => {
  let t: TestApp;
  let before: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    t = await makeTestApp("shared", undefined, {
      beforeAdminAccountWrite: async () => {
        await before?.();
      },
    });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("is refused under the lock, leaving the target as it was", async () => {
    const db = t.ctx.router.system();
    const root = await addUserWithToken(t.ctx, "root", {
      instanceAdmin: true,
      scopes: ["auth"],
    });
    const other = await addUserWithToken(t.ctx, "other", {
      instanceAdmin: true,
    });
    const call = caller(t);
    const set = (values: Partial<typeof users.$inferInsert>) => async () => {
      await db.update(users).set(values).where(eq(users.id, root.user.id));
    };

    before = set({ disabledAt: new Date() });
    const demote = await call(
      "PUT",
      `/${other.user.id}/instance-admin`,
      root.headers,
      {
        instance_admin: false,
      },
    );
    expect(demote.status).toBe(403);
    expect((await json(demote)).error.message).toBe("instance admin required");

    await db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, root.user.id));
    before = set({ isInstanceAdmin: false });
    const disable = await call(
      "POST",
      `/${other.user.id}/disable`,
      root.headers,
    );
    expect(disable.status).toBe(403);

    const [after] = await db
      .select()
      .from(users)
      .where(eq(users.id, other.user.id));
    expect(after?.isInstanceAdmin).toBe(true);
    expect(after?.disabledAt).toBeNull();
    before = null;
  });
});

/** Discovery is lazy and nothing here signs in, so the issuers never answer. */
const OIDC_TOML = [
  "[auth]",
  'mode = "oidc"',
  "[auth.oidc]",
  'issuer = "https://a.example"',
  'client_id = "todou"',
  'client_secret = "s"',
  "[auth.oidc.providers.cloud]",
  'issuer = "https://cloud.example"',
  'client_id = "todou"',
  'client_secret = "s"',
].join("\n");

const FORWARD_TOML = [
  "[auth]",
  'mode = "forward"',
  "[auth.forward]",
  'user_header = "Remote-User"',
].join("\n");

describe.each([
  ["oidc", OIDC_TOML, "oidc"],
  ["forward", FORWARD_TOML, "forward"],
] as const)("sign-ins from Administration (%s)", (_mode, toml, provider) => {
  let t: TestApp;
  let call: ReturnType<typeof caller>;
  let admin: Awaited<ReturnType<typeof addUserWithToken>>;
  let n = 0;

  beforeAll(async () => {
    t = await makeTestApp("shared", {
      publicOrigin: "https://todou.example",
      extraToml: toml,
    });
    call = caller(t);
    admin = await addUserWithToken(t.ctx, "root", {
      instanceAdmin: true,
      scopes: ["auth"],
    });
    await t.ctx.router
      .system()
      .insert(userIdentities)
      .values({ provider, subject: "root-sub", userId: admin.user.id });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const account = async (identities: Record<string, string> = {}) => {
    const login = `acct-${++n}`;
    const made = await addUserWithToken(t.ctx, login);
    for (const [p, subject] of Object.entries(identities)) {
      await t.ctx.router
        .system()
        .insert(userIdentities)
        .values({ provider: p, subject, userId: made.user.id });
    }
    return made;
  };
  const bind = (
    ref: number,
    p: string,
    subject: string,
    headers = admin.headers,
  ) => call("PUT", `/${ref}/identities/${p}`, headers, { subject });
  const unbind = (ref: number, p: string, headers = admin.headers) =>
    call("DELETE", `/${ref}/identities/${p}`, headers);
  const held = async (userId: number) =>
    Object.fromEntries(
      (
        await t.ctx.router
          .system()
          .select()
          .from(userIdentities)
          .where(eq(userIdentities.userId, userId))
      ).map((i) => [i.provider, i.subject]),
    );

  it("binds, replaces, and leaves an identical binding alone", async () => {
    const a = await account();
    const bound = await bind(a.user.id, provider, "sub-one");
    expect(bound.status).toBe(200);
    expect((await json(bound)).identities).toMatchObject([
      { provider, subject: "sub-one" },
    ]);
    expect((await bind(a.user.id, provider, "sub-two")).status).toBe(200);
    expect(await held(a.user.id)).toEqual({ [provider]: "sub-two" });

    let res: Response | undefined;
    const log = await countStatements(t, async () => {
      res = await bind(a.user.id, provider, "sub-two");
    });
    expect(res?.status).toBe(200);
    expect(
      log.statements.filter((s) =>
        /^\s*(insert|update|delete)\b.*"user_identities"/i.test(s.sql),
      ),
    ).toEqual([]);
  });

  it("refuses a subject another account holds, naming it and leaving it be", async () => {
    const holder = await account({ [provider]: "held-sub" });
    const a = await account();
    const res = await bind(a.user.id, provider, "held-sub");
    expect(res.status).toBe(409);
    const { error } = await json(res);
    expect(error.code).toBe("identity_taken");
    expect(error.details).toEqual({ holder: holder.user.login });
    expect(error.message).toBe(
      `${provider} subject "held-sub" already belongs to "${holder.user.login}"; remove it there first`,
    );
    expect(await held(holder.user.id)).toEqual({ [provider]: "held-sub" });
    expect(await held(a.user.id)).toEqual({});
  });

  it("422s a provider not configured, single, legacy, and an agent", async () => {
    const a = await account();
    for (const p of ["elsewhere", "single", "legacy"]) {
      const res = await bind(a.user.id, p, "s");
      expect(res.status, p).toBe(422);
    }
    expect(
      (await json(await bind(a.user.id, "single", "s"))).error.message,
    ).toBe("the single-mode sign-in is not managed here");
    const bot = await addUserWithToken(t.ctx, `acct-bot-${++n}`, {
      kind: "machine",
      ownerId: a.user.id,
    });
    const agent = await bind(bot.user.id, provider, "s");
    expect(agent.status).toBe(422);
    expect((await json(agent)).error.message).toBe(
      `"${bot.user.login}" is an agent; agents sign in with tokens`,
    );
  });

  it("removes one, someone else's last included, and 404s one that is not there", async () => {
    const a = await account({ [provider]: "rm-sub", legacy: "old-sub" });
    const legacy = await unbind(a.user.id, "legacy");
    expect(legacy.status).toBe(200);
    const last = await unbind(a.user.id, provider);
    expect(last.status).toBe(200);
    expect((await json(last)).identities).toEqual([]);
    const missing = await unbind(a.user.id, provider);
    expect(missing.status).toBe(404);
    expect((await json(missing)).error.message).toBe(
      `"${a.user.login}" has no ${provider} sign-in`,
    );
  });

  it("refuses removing one's own last sign-in", async () => {
    const res = await unbind(admin.user.id, provider);
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("last_sign_in");
    expect(await held(admin.user.id)).toEqual({ [provider]: "root-sub" });
  });

  it("needs auth on a token for both", async () => {
    const plain = await addUserWithToken(t.ctx, `root-plain-${++n}`, {
      instanceAdmin: true,
    });
    const a = await account({ [provider]: "keep-sub" });
    for (const res of [
      await bind(a.user.id, provider, "x", plain.headers),
      await unbind(a.user.id, provider, plain.headers),
    ]) {
      expect(res.status).toBe(403);
      expect((await json(res)).error.code).toBe("scope_required");
    }
    expect(await held(a.user.id)).toEqual({ [provider]: "keep-sub" });
  });
});

it("400s sign-in writes in single mode", async () => {
  const t = await makeTestApp();
  try {
    const cookie = await t.login();
    const call = caller(t);
    for (const res of [
      await call(
        "PUT",
        "/user/identities/forward",
        { cookie },
        { subject: "s" },
      ),
      await call("DELETE", "/user/identities/single", { cookie }),
    ]) {
      expect(res.status).toBe(400);
      expect((await json(res)).error).toMatchObject({
        code: "wrong_auth_mode",
        message:
          'sign-ins are bound in oidc and forward modes, but the server runs "single"',
      });
    }
  } finally {
    await t.cleanup();
  }
});
