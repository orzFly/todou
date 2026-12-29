import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BUILTIN_LOGIN, ensureBuiltinUser } from "../src/bootstrap.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import { adoptUser, bindIdentity } from "../src/services/user-admin.ts";
import { countStatements, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** A request that reaches the app through the (fake) node socket. */
const fromPeer = (remoteAddress: string) => ({
  incoming: { socket: { remoteAddress } },
});

const FORWARD_TOML = [
  "[auth]",
  'mode = "forward"',
  "[auth.forward]",
  'user_header = "Remote-User"',
  'name_header = "Remote-Name"',
  'email_header = "Remote-Email"',
].join("\n");

describe("GET /api/auth/mode", () => {
  it("reports the configured mode publicly", async () => {
    const single = await makeTestApp();
    try {
      const res = await single.app.request("/api/auth/mode");
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ mode: "single" });
    } finally {
      await single.cleanup();
    }

    const forward = await makeTestApp("shared", { extraToml: FORWARD_TOML });
    try {
      const res = await forward.app.request("/api/auth/mode");
      expect(await json(res)).toEqual({ mode: "forward" });
    } finally {
      await forward.cleanup();
    }
  });
});

describe("forward mode", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await makeTestApp("shared", { extraToml: FORWARD_TOML });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const me = (env: unknown, headers: Record<string, string> = {}) =>
    t.app.request("/api/me", { headers }, env);

  it("401s when the peer is not a trusted proxy", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await me(fromPeer("10.9.9.9"), { "Remote-User": "alice" });
      expect(res.status).toBe(401);
      // Read the raw body once: json() would leave it unusable for a
      // second read, and a property-style res.text is a function object —
      // a negative matcher against it passes vacuously.
      const raw = await res.text();
      const parsed: unknown = JSON.parse(raw);
      const message =
        typeof parsed === "object" &&
        parsed !== null &&
        "error" in parsed &&
        typeof parsed.error === "object" &&
        parsed.error !== null &&
        "message" in parsed.error &&
        typeof parsed.error.message === "string"
          ? parsed.error.message
          : "";
      // Points at the knob, never leaks the observed address (T-333: the
      // peer address may belong to another reverse proxy). The not-contains
      // on `raw` covers the whole body — message, details, every field.
      expect(message).toContain("http.trusted_proxies");
      expect(raw).not.toContain("10.9.9.9");
      // The address landed in the log — otherwise the not-in-body
      // assertions above would be vacuously true.
      const logged = errSpy.mock.calls
        .map((args) => args.join(" "))
        .filter((line) => line.includes("10.9.9.9"));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("http.trusted_proxies");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("401s when there is no peer address at all", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await me({}, { "Remote-User": "alice" });
      expect(res.status).toBe(401);
      const noPeerMessage = (await json(res)).error.message as string;
      // No peer is not a configuration problem: pointing at
      // trusted_proxies here sent three debugging rounds the wrong way.
      expect(noPeerMessage).not.toContain("trusted_proxies");
      expect(noPeerMessage).toContain("nothing in the configuration");

      const listed = await me(fromPeer("10.9.9.9"), {
        "Remote-User": "alice",
      });
      const notListedMessage = (await json(listed)).error.message as string;
      expect(noPeerMessage).not.toBe(notListedMessage);

      const logged = errSpy.mock.calls.map((args) => args.join(" "));
      expect(
        logged.filter((line) => line.includes("no peer address")),
      ).toHaveLength(1);
      expect(
        logged.find((line) => line.includes("no peer address")),
      ).not.toContain("http.trusted_proxies");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("401s when the identity header is missing, distinguishably", async () => {
    const res = await me(fromPeer("127.0.0.1"));
    expect(res.status).toBe(401);
    expect((await json(res)).error.message).toContain("Remote-User");
  });

  it("401s on a blank identity header", async () => {
    const res = await me(fromPeer("127.0.0.1"), { "Remote-User": "  " });
    expect(res.status).toBe(401);
    expect((await json(res)).error.message).toContain("Remote-User");
  });

  it("JIT-creates from the headers; first human becomes admin", async () => {
    const res = await me(fromPeer("127.0.0.1"), {
      "Remote-User": "Alice",
      "Remote-Name": "Alice Weber",
      "Remote-Email": "alice@example.com",
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.login).toBe("alice");
    expect(body.display_name).toBe("Alice Weber");
    expect(body.email).toBe("alice@example.com");
    expect(body.is_instance_admin).toBe(true);

    const second = await me(fromPeer("127.0.0.1"), { "Remote-User": "bob" });
    expect((await json(second)).is_instance_admin).toBe(false);
  });

  it("suffixes past a taken login instead of adopting the account", async () => {
    const db = t.ctx.router.system();
    const rows = await db
      .insert(users)
      .values({ kind: "human", login: "squatted", displayName: "squatted" })
      .returning();
    const victim = rows[0];
    if (!victim) throw new Error("insert returned no row");

    const res = await me(fromPeer("127.0.0.1"), { "Remote-User": "squatted" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.id).not.toBe(victim.id);
    expect(body.login).toMatch(/^squatted-[a-z0-9]{4}$/);

    const after = await db.select().from(users).where(eq(users.id, victim.id));
    expect(after[0]).toEqual(victim);
  });

  it("keeps the identity when the login is renamed inside todou", async () => {
    const db = t.ctx.router.system();
    const first = await me(fromPeer("127.0.0.1"), { "Remote-User": "renny" });
    const created = await json(first);

    await db
      .update(users)
      .set({ login: "renny-renamed" })
      .where(eq(users.id, created.id));

    const second = await me(fromPeer("127.0.0.1"), { "Remote-User": "renny" });
    const body = await json(second);
    expect(body.id).toBe(created.id);
    expect(body.login).toBe("renny-renamed");
  });

  it("sets no cookie: authentication is per request", async () => {
    const res = await me(fromPeer("127.0.0.1"), { "Remote-User": "alice" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
  it("logs nothing on a trusted peer (rejection logs fire on rejection only)", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await me(fromPeer("127.0.0.1"), { "Remote-User": "alice" });
      expect(res.status).toBe(200);
      expect(
        errSpy.mock.calls
          .map((args) => args.join(" "))
          .filter((line) => line.includes("forward auth: rejected")),
      ).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("lets Bearer PATs bypass the identity header entirely", async () => {
    // Mint a PAT for alice through the API itself (she exists by now).
    const minted = await t.app.request(
      "/api/me/tokens",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Remote-User": "alice",
        },
        body: JSON.stringify({ name: "cli" }),
      },
      fromPeer("127.0.0.1"),
    );
    expect(minted.status).toBe(201);
    const { token } = await json(minted);

    // No trusted peer, no header — the PAT alone authenticates.
    const res = await me({}, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect((await json(res)).login).toBe("alice");

    // And an invalid PAT stays a hard 401 even with a valid header.
    const bad = await me(fromPeer("127.0.0.1"), {
      authorization: "Bearer todou_pat_bogus",
      "Remote-User": "alice",
    });
    expect(bad.status).toBe(401);
  });

  it("authenticates batched sub-requests like any other request", async () => {
    const res = await t.app.request(
      "/api/batch",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Remote-User": "alice",
        },
        body: JSON.stringify({
          requests: [{ url: "/auth/mode" }, { url: "/me" }],
        }),
      },
      fromPeer("127.0.0.1"),
    );
    expect(res.status).toBe(200);
    const { responses } = await json(res);
    expect(responses[0]).toEqual({ status: 200, body: { mode: "forward" } });
    expect(responses[1].status).toBe(200);
    expect(responses[1].body.login).toBe("alice");
  });

  it("400s the single-mode login endpoint and 204s logout", async () => {
    const login = await t.app.request("/api/auth/login", { method: "POST" });
    expect(login.status).toBe(400);
    expect((await json(login)).error.code).toBe("wrong_auth_mode");

    const logout = await t.app.request("/api/auth/logout", {
      method: "POST",
    });
    expect(logout.status).toBe(204);
    // No IdP behind it, so nothing for a reauth marker (T-636) to do.
    expect(logout.headers.get("set-cookie")).toBeNull();
  });
});

describe("forward mode admission settings", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await makeTestApp("shared", {
      extraToml: [
        FORWARD_TOML,
        'groups_header = "Remote-Groups"',
        'allowed_groups = ["todou-users", "ops"]',
        'allowed_email_domains = ["corp.example"]',
      ].join("\n"),
    });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const me = (headers: Record<string, string>) =>
    t.app.request("/api/me", { headers }, fromPeer("127.0.0.1"));

  const subjectRows = (subject: string) =>
    t.ctx.router
      .system()
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.subject, subject));

  it("admits the first request that passes and makes it instance admin", async () => {
    const res = await me({
      "Remote-User": "owner",
      "Remote-Email": "owner@CORP.example",
      "Remote-Groups": "everyone, ops",
    });
    expect(res.status).toBe(200);
    expect((await json(res)).is_instance_admin).toBe(true);
  });

  it.each([
    ["no groups header", { "Remote-Email": "m@corp.example" }],
    [
      "none of the groups",
      { "Remote-Email": "m@corp.example", "Remote-Groups": "everyone" },
    ],
    ["no email header", { "Remote-Groups": "ops" }],
    [
      "an email outside the domains",
      { "Remote-Email": "m@evil.test", "Remote-Groups": "ops" },
    ],
  ])(
    "403s an unknown user with %s and creates no account",
    async (_label, extra) => {
      const res = await me({ "Remote-User": "mallory", ...extra });
      expect(res.status).toBe(403);
      // Which check it was is for the log alone.
      const { error } = await json(res);
      expect(error.code).toBe("admission_denied");
      expect(error.details).toBeUndefined();
      expect(await subjectRows("mallory")).toHaveLength(0);
    },
  );

  it("re-checks an existing account on every request, PATs excepted", async () => {
    const admitted = {
      "Remote-User": "leaver",
      "Remote-Email": "leaver@corp.example",
      "Remote-Groups": "todou-users",
    };
    expect((await me(admitted)).status).toBe(200);
    const minted = await t.app.request(
      "/api/me/tokens",
      {
        method: "POST",
        headers: { "content-type": "application/json", ...admitted },
        body: JSON.stringify({ name: "cli" }),
      },
      fromPeer("127.0.0.1"),
    );
    const { token } = await json(minted);

    const left = await me({ ...admitted, "Remote-Groups": "alumni" });
    expect(left.status).toBe(403);

    const viaPat = await t.app.request(
      "/api/me",
      { headers: { authorization: `Bearer ${token}` } },
      {},
    );
    expect(viaPat.status).toBe(200);
  });
});

describe("session cookie Secure attribute", () => {
  const login = (
    t: TestApp,
    env: unknown,
    headers: Record<string, string> = {},
  ) => t.app.request("/api/auth/login", { method: "POST", headers }, env);

  it("auto mode: Secure only when a trusted proxy says https", async () => {
    const t = await makeTestApp();
    try {
      const plain = await login(t, fromPeer("127.0.0.1"));
      expect(plain.headers.get("set-cookie")).not.toContain("Secure");

      const proxied = await login(t, fromPeer("127.0.0.1"), {
        "X-Forwarded-Proto": "https",
      });
      expect(proxied.headers.get("set-cookie")).toContain("Secure");

      const spoofed = await login(t, fromPeer("10.9.9.9"), {
        "X-Forwarded-Proto": "https",
      });
      expect(spoofed.headers.get("set-cookie")).not.toContain("Secure");
    } finally {
      await t.cleanup();
    }
  });

  it("an explicit cookie_secure overrides the auto detection", async () => {
    const on = await makeTestApp("shared", {
      extraToml: "[auth]\ncookie_secure = true",
    });
    try {
      const res = await login(on, fromPeer("127.0.0.1"));
      expect(res.headers.get("set-cookie")).toContain("Secure");
    } finally {
      await on.cleanup();
    }

    const off = await makeTestApp("shared", {
      extraToml: "[auth]\ncookie_secure = false",
    });
    try {
      const res = await login(off, fromPeer("127.0.0.1"), {
        "X-Forwarded-Proto": "https",
      });
      expect(res.headers.get("set-cookie")).not.toContain("Secure");
    } finally {
      await off.cleanup();
    }
  });
});

describe("proxy header trace on the login endpoint", () => {
  const login = (
    t: TestApp,
    env: unknown,
    headers: Record<string, string> = {},
  ) => t.app.request("/api/auth/login", { method: "POST", headers }, env);

  it("traces ignored forwarded headers with the peer that sent them", async () => {
    // 证伪: deleting the middleware → red. Trace and cookie in one case
    // bind "the line exists" to "this is who it is for".
    const t = await makeTestApp();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await login(t, fromPeer("10.9.9.9"), {
        "X-Forwarded-Proto": "https",
      });
      const logged = errSpy.mock.calls
        .map((args) => args.join(" "))
        .filter((line) => line.includes("proxy headers ignored"));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("x-forwarded-proto");
      expect(logged[0]).toContain("10.9.9.9");
      expect(res.headers.get("set-cookie")).not.toContain("Secure");
    } finally {
      errSpy.mockRestore();
      await t.cleanup();
    }
  });

  it("traces nothing from a trusted proxy", async () => {
    // 证伪: logging whenever forwarded headers exist, trusted or not → red.
    const t = await makeTestApp();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await login(t, fromPeer("127.0.0.1"), {
        "X-Forwarded-Proto": "https",
      });
      expect(res.headers.get("set-cookie")).toContain("Secure");
      expect(
        errSpy.mock.calls
          .map((args) => args.join(" "))
          .filter((line) => line.includes("proxy headers ignored")),
      ).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
      await t.cleanup();
    }
  });

  it("traces nothing when no forwarded headers are present", async () => {
    // 证伪: dropping the has-forwarded-headers premise → red; every direct
    // request would log while the positive case above stays green.
    const t = await makeTestApp();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await login(t, fromPeer("10.9.9.9"));
      expect(
        errSpy.mock.calls
          .map((args) => args.join(" "))
          .filter((line) => line.includes("proxy headers ignored")),
      ).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
      await t.cleanup();
    }
  });

  it("names exactly the headers the request carried", async () => {
    // 证伪: hardcoding the proto/host pair → red on both not-contains.
    // A deployment whose proxies only send x-forwarded-for would otherwise
    // get a line claiming two headers that were never on the request. The
    // line names the peer, not the client address the header asserts —
    // conflating them reads the log as a different event.
    const t = await makeTestApp();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await login(t, fromPeer("10.9.9.9"), {
        "X-Forwarded-For": "203.0.113.7",
      });
      const logged = errSpy.mock.calls
        .map((args) => args.join(" "))
        .filter((line) => line.includes("proxy headers ignored"));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("x-forwarded-for");
      expect(logged[0]).toContain("10.9.9.9");
      expect(logged[0]).not.toContain("x-forwarded-proto");
      expect(logged[0]).not.toContain("x-forwarded-host");
      expect(logged[0]).not.toContain("203.0.113.7");
    } finally {
      errSpy.mockRestore();
      await t.cleanup();
    }
  });
});

/** A forward-mode app on an empty database, for first-admin and id checks. */
function freshForward(...extra: string[]): Promise<TestApp> {
  return makeTestApp("shared", {
    extraToml: [FORWARD_TOML, ...extra].join("\n"),
  });
}

const SUBJECT_TOML = 'subject_header = "X-Uid"';
const MIGRATE_TOML = "migrate_legacy_subjects = true";

/** `subject` seeds a forward identity. */
async function seedUser(
  t: TestApp,
  values: Partial<typeof users.$inferInsert> & {
    login: string;
    subject?: string;
  },
) {
  const { subject, ...user } = values;
  const db = t.ctx.router.system();
  const rows = await db
    .insert(users)
    .values({ kind: "human", displayName: user.login, ...user })
    .returning();
  const row = rows[0];
  if (!row) throw new Error("insert returned no row");
  if (subject !== undefined) {
    await db
      .insert(userIdentities)
      .values({ provider: "forward", subject, userId: row.id });
  }
  return row;
}

async function userRow(t: TestApp, id: number) {
  const rows = await t.ctx.router
    .system()
    .select()
    .from(users)
    .where(eq(users.id, id));
  return rows[0];
}

async function forwardSubjectOf(t: TestApp, userId: number) {
  const rows = await t.ctx.router
    .system()
    .select({ subject: userIdentities.subject })
    .from(userIdentities)
    .where(
      and(
        eq(userIdentities.userId, userId),
        eq(userIdentities.provider, "forward"),
      ),
    );
  return rows[0]?.subject ?? null;
}

const forwardMe = (t: TestApp, headers: Record<string, string>) =>
  t.app.request("/api/me", { headers }, fromPeer("127.0.0.1"));

describe("forward mode disabled accounts (T-909)", () => {
  it("403s a disabled account with the plain message and a code of its own", async () => {
    const t = await freshForward();
    try {
      await seedUser(t, {
        login: "parted",
        subject: "parted",
        disabledAt: new Date(),
      });
      const res = await forwardMe(t, { "Remote-User": "parted" });
      expect(res.status).toBe(403);
      // No subject: it is bound already, and nothing an admin could use.
      expect((await json(res)).error).toEqual({
        code: "account_disabled",
        message: 'account "parted" is deactivated',
      });
    } finally {
      await t.cleanup();
    }
  });
});

describe("forward mode without auto_create", () => {
  it("403s an unknown user with the subject an admin would bind", async () => {
    // As the proxy sent it: a number would lose its last digits.
    const subject = "104273519846120384756";
    const t = await freshForward(SUBJECT_TOML, "auto_create = false");
    try {
      const headers = { "Remote-User": "newcomer", "X-Uid": subject };
      const res = await forwardMe(t, headers);
      expect(res.status).toBe(403);
      const { error } = await json(res);
      expect(error.code).toBe("provision_denied");
      expect(error.details).toEqual({ subject });
      // The web reads the account in a batch.
      const batch = await t.app.request(
        "/api/batch",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ requests: [{ url: "/me" }] }),
        },
        fromPeer("127.0.0.1"),
      );
      expect((await json(batch)).responses[0]).toMatchObject({
        status: 403,
        body: { error },
      });
    } finally {
      await t.cleanup();
    }
  });
});

describe("forward mode all-digit usernames", () => {
  it("suffixes the login so /users/<login> cannot shadow /users/<id>", async () => {
    const t = await freshForward();
    try {
      const admin = await json(await forwardMe(t, { "Remote-User": "alice" }));
      expect(admin.id).toBe(1);

      const res = await forwardMe(t, { "Remote-User": "1" });
      expect(res.status).toBe(200);
      const digit = await json(res);
      expect(digit.login).toMatch(/^1-[a-z0-9]{4}$/);

      const asAdmin = { "Remote-User": "alice" };
      const byLogin = await t.app.request(
        `/api/users/${digit.login}`,
        { headers: asAdmin },
        fromPeer("127.0.0.1"),
      );
      expect((await json(byLogin)).id).toBe(digit.id);
      const byId = await t.app.request(
        "/api/users/1",
        { headers: asAdmin },
        fromPeer("127.0.0.1"),
      );
      expect((await json(byId)).login).toBe("alice");
    } finally {
      await t.cleanup();
    }
  });

  it("still makes an all-digit first human the instance admin", async () => {
    const t = await freshForward();
    try {
      const body = await json(await forwardMe(t, { "Remote-User": "42" }));
      expect(body.login).toMatch(/^42-[a-z0-9]{4}$/);
      expect(body.is_instance_admin).toBe(true);
    } finally {
      await t.cleanup();
    }
  });
});

describe("forward mode without subject_header", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await freshForward();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("finds an existing account by its lowercased username, as before", async () => {
    const dave = await seedUser(t, { login: "dave", subject: "dave" });
    const body = await json(await forwardMe(t, { "Remote-User": "Dave" }));
    expect(body.id).toBe(dave.id);
    expect(body.login).toBe("dave");
    expect(await forwardSubjectOf(t, dave.id)).toBe("dave");

    const extra = await json(
      await forwardMe(t, { "Remote-User": "dave", "X-Uid": "d-1" }),
    );
    expect(extra.id).toBe(dave.id);
  });

  it("keeps an existing all-digit login as it is", async () => {
    const old = await seedUser(t, { login: "12345", subject: "12345" });
    const body = await json(await forwardMe(t, { "Remote-User": "12345" }));
    expect(body.id).toBe(old.id);
    expect(body.login).toBe("12345");
  });
});

describe("forward mode with subject_header", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await freshForward(SUBJECT_TOML);
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("makes the first request the instance admin and no other", async () => {
    const first = await json(
      await forwardMe(t, { "Remote-User": "owner", "X-Uid": "o-1" }),
    );
    expect(first.is_instance_admin).toBe(true);
    const second = await json(
      await forwardMe(t, { "Remote-User": "other", "X-Uid": "o-2" }),
    );
    expect(second.is_instance_admin).toBe(false);
  });

  it("gives a reissued username a new account", async () => {
    const first = await json(
      await forwardMe(t, { "Remote-User": "bob", "X-Uid": "u-1" }),
    );
    const second = await json(
      await forwardMe(t, { "Remote-User": "bob", "X-Uid": "u-2" }),
    );
    expect(second.id).not.toBe(first.id);
    expect(second.login).toMatch(/^bob-[a-z0-9]{4}$/);
  });

  it("compares the subject exactly, case included", async () => {
    const upper = await json(
      await forwardMe(t, { "Remote-User": "Kim", "X-Uid": "K-1" }),
    );
    const lower = await json(
      await forwardMe(t, { "Remote-User": "kim", "X-Uid": "k-1" }),
    );
    expect(lower.id).not.toBe(upper.id);
  });

  it("401s when the subject header is missing or empty, creating nothing", async () => {
    const cases: Record<string, string>[] = [
      { "Remote-User": "nosub" },
      { "Remote-User": "nosub", "X-Uid": "" },
    ];
    for (const headers of cases) {
      const res = await forwardMe(t, headers);
      expect(res.status).toBe(401);
      expect((await json(res)).error.message).toBe(
        "identity header X-Uid missing (the proxy must set it)",
      );
    }
    const rows = await t.ctx.router
      .system()
      .select()
      .from(users)
      .where(eq(users.login, "nosub"));
    expect(rows).toHaveLength(0);
  });

  it("matches an account bound with bind-subject", async () => {
    const frank = await seedUser(t, { login: "frank", subject: "frank" });
    await bindIdentity(t.ctx.router.system(), {
      login: "frank",
      provider: "forward",
      subject: "f-1",
      replace: true,
      move: true,
    });
    const body = await json(
      await forwardMe(t, { "Remote-User": "frank", "X-Uid": "f-1" }),
    );
    expect(body.id).toBe(frank.id);
  });

  it("resolves an adopted identity to the history account", async () => {
    const history = await seedUser(t, { login: "historic" });
    const shell = await json(
      await forwardMe(t, { "Remote-User": "grace", "X-Uid": "g-1" }),
    );
    expect(shell.login).toBe("grace");
    await adoptUser(t.ctx.router.system(), { into: "historic", from: "grace" });

    const body = await json(
      await forwardMe(t, { "Remote-User": "grace", "X-Uid": "g-1" }),
    );
    expect(body.id).toBe(history.id);
    expect((await userRow(t, shell.id))?.disabledAt).not.toBeNull();
  });
});

describe("forward mode email-shaped usernames", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await freshForward();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("signs in with a folded login, keyed by the name as sent", async () => {
    const first = await forwardMe(t, {
      "Remote-User": "Alice.Smith@example.com",
    });
    expect(first.status).toBe(200);
    const alice = await json(first);
    expect(alice.login).toBe("alice-smith");
    expect(await forwardSubjectOf(t, alice.id)).toBe("alice.smith@example.com");

    const again = await json(
      await forwardMe(t, { "Remote-User": "alice.smith@example.com" }),
    );
    expect(again.id).toBe(alice.id);
  });

  it("never lets a folded name claim the account its login names", async () => {
    const bob = await seedUser(t, { login: "bob-lee", subject: "bob-lee" });
    const body = await json(
      await forwardMe(t, { "Remote-User": "bob.lee@example.com" }),
    );
    expect(body.id).not.toBe(bob.id);
    expect(body.login).toMatch(/^bob-lee-[a-z0-9]{4}$/);
  });
});

describe("forward mode legacy subject migration", () => {
  let t: TestApp;
  let warned: string[];

  beforeAll(async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      t = await freshForward(SUBJECT_TOML, MIGRATE_TOML);
      warned = warnSpy.mock.calls.map((args) => String(args[0]));
    } finally {
      warnSpy.mockRestore();
    }
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const migrate = async (headers: Record<string, string>) => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      return await json(await forwardMe(t, headers));
    } finally {
      logSpy.mockRestore();
    }
  };

  it("warns at startup while the switch is on", () => {
    expect(
      warned.some((line) => line.includes("migrate_legacy_subjects")),
    ).toBe(true);
  });

  it("re-keys an account whose legacy subject is the username", async () => {
    const admin = await seedUser(t, {
      login: "boss",
      subject: "boss",
      isInstanceAdmin: true,
    });
    const plain = await seedUser(t, { login: "pleb", subject: "pleb" });

    const a = await migrate({ "Remote-User": "Boss", "X-Uid": "b-1" });
    expect(a.id).toBe(admin.id);
    expect(a.is_instance_admin).toBe(true);
    const p = await migrate({ "Remote-User": "pleb", "X-Uid": "p-1" });
    expect(p.id).toBe(plain.id);
    expect(p.is_instance_admin).toBe(false);
    expect(await forwardSubjectOf(t, plain.id)).toBe("p-1");
  });

  it("re-keys an account whose legacy subject is the lowercased subject", async () => {
    const old = await seedUser(t, { login: "okta-user", subject: "ab-cd" });
    const body = await migrate({ "Remote-User": "someone", "X-Uid": "AB-CD" });
    expect(body.id).toBe(old.id);
    expect(await forwardSubjectOf(t, old.id)).toBe("AB-CD");
  });

  it("re-keys an account keyed by an email-shaped username", async () => {
    const old = await seedUser(t, {
      login: "carol",
      subject: "carol@example.com",
    });
    const body = await migrate({
      "Remote-User": "Carol@example.com",
      "X-Uid": "c-1",
    });
    expect(body.id).toBe(old.id);
    expect(await forwardSubjectOf(t, old.id)).toBe("c-1");
  });

  it("re-keys an all-digit login without renaming it", async () => {
    const old = await seedUser(t, { login: "777", subject: "777" });
    const body = await migrate({ "Remote-User": "777", "X-Uid": "s-777" });
    expect(body.id).toBe(old.id);
    expect(body.login).toBe("777");
    expect(await forwardSubjectOf(t, old.id)).toBe("s-777");
  });
});

describe("the single-mode sentinel is nobody's identity (T-627)", () => {
  let t: TestApp;
  let builtin: typeof users.$inferSelect;

  beforeAll(async () => {
    t = await freshForward();
    await ensureBuiltinUser(t.ctx.router.system());
    const rows = await t.ctx.router
      .system()
      .select()
      .from(users)
      .where(eq(users.login, BUILTIN_LOGIN));
    builtin = rows[0] as typeof users.$inferSelect;
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it.each(["builtin", "Builtin", " BUILTIN "])(
    "a forward user named %j gets an account of its own",
    async (name) => {
      const res = await forwardMe(t, { "Remote-User": name });
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.id).not.toBe(builtin.id);
      expect(body.is_instance_admin).toBe(false);
      expect(await userRow(t, builtin.id)).toEqual(builtin);
    },
  );
});

describe("forward mode identity statements per request", () => {
  it("reads the identity in one statement, and writes the name only when it changed", async () => {
    const t = await freshForward();
    try {
      const identityStatements = async (name: string) => {
        const log = await countStatements(t, async () => {
          expect((await forwardMe(t, { "Remote-User": name })).status).toBe(
            200,
          );
        });
        return log.statements.filter(
          (s) => !s.txControl && s.sql.includes("user_identities"),
        ).length;
      };
      await forwardMe(t, { "Remote-User": "Quinn" });
      expect(await identityStatements("Quinn")).toBe(1);
      // Same subject (no subject_header: the lowercased name), new spelling.
      expect(await identityStatements("quinn")).toBe(2);
      expect(await identityStatements("quinn")).toBe(1);
      const rows = await t.ctx.router
        .system()
        .select({ name: userIdentities.upstreamName })
        .from(userIdentities)
        .where(eq(userIdentities.subject, "quinn"));
      expect(rows).toEqual([{ name: "quinn" }]);
    } finally {
      await t.cleanup();
    }
  });
});

describe("switching single → forward → single on one database", () => {
  it("signs the adopted account back in, and seeds no second builtin", async () => {
    const systemUrl = `pglite://${testTmpDir("todou-mode-switch-")}`;
    const single = () => makeTestApp("shared", { systemUrl });

    const first = await single();
    let builtinId: number;
    try {
      const cookie = await first.login();
      const me = await first.app.request("/api/me", { headers: { cookie } });
      builtinId = (await json(me)).id;
    } finally {
      await first.cleanup();
    }

    const forward = await makeTestApp("shared", {
      systemUrl,
      extraToml: FORWARD_TOML,
    });
    try {
      const shell = await json(
        await forwardMe(forward, { "Remote-User": "builtin" }),
      );
      expect(shell.id).not.toBe(builtinId);
      await adoptUser(forward.ctx.router.system(), {
        into: BUILTIN_LOGIN,
        from: shell.login,
      });
      const adopted = await json(
        await forwardMe(forward, { "Remote-User": "builtin" }),
      );
      expect(adopted.id).toBe(builtinId);
    } finally {
      await forward.cleanup();
    }

    const back = await single();
    try {
      const cookie = await back.login();
      const me = await json(
        await back.app.request("/api/me", { headers: { cookie } }),
      );
      expect(me.id).toBe(builtinId);
      expect(me.is_instance_admin).toBe(true);
      const humans = await back.ctx.router
        .system()
        .select({ id: users.id })
        .from(users)
        .where(eq(users.kind, "human"));
      expect(humans).toHaveLength(2);
    } finally {
      await back.cleanup();
    }
  });
});
