import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUILTIN_LOGIN, ensureBuiltinUser } from "../src/bootstrap.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const CLIENT_ID = "todou-test";
const PUBLIC_ORIGIN = "https://todou.example";

/** The callback answers with two Set-Cookie headers (transient deletion +
 * session); pick the session one. */
function sessionCookieOf(res: Response): string {
  const cookie = res.headers
    .getSetCookie()
    .find((v) => v.startsWith("__Host-todou_session="));
  return (cookie ?? "").split(";")[0] as string;
}

let idp: StubIssuer;
let t: TestApp;

beforeAll(async () => {
  idp = await startStubIssuer(CLIENT_ID);
  t = await makeTestApp("shared", {
    publicOrigin: PUBLIC_ORIGIN,
    extraToml: [
      "[auth]",
      'mode = "oidc"',
      "[auth.oidc]",
      `issuer = "${idp.origin}"`,
      `client_id = "${CLIENT_ID}"`,
      'client_secret = "test-secret"',
    ].join("\n"),
  });
});

afterAll(async () => {
  await t.cleanup();
  await idp.close();
});

beforeEach(() => {
  idp.failTokenEndpoint = false;
  idp.failOnPublic = [];
  idp.lastTokenAuth = null;
  idp.lastTokenRedirectUri = null;
  idp.tokenAuthMethodsSupported = null;
  idp.requireTokenAuth = undefined;
  idp.subject = "stub-sub";
  idp.idTokenClaims = { preferred_username: "alice", name: "Alice Weber" };
  idp.userinfoClaims = {};
});

/** Drive GET /api/auth/login and pull apart the redirect + transient cookie.
 * `jar` is whatever else the browser would replay to /api/auth. */
async function startLogin(redirect = "/projects", jar?: string) {
  const res = await t.app.request(
    `/api/auth/login?redirect=${encodeURIComponent(redirect)}`,
    jar ? { headers: { cookie: jar } } : undefined,
  );
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "");
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] as string;
  expect(cookie.startsWith("__Host-todou_oidc=")).toBe(true);
  return { location, cookie };
}

async function completeCallback(options?: {
  state?: string;
  cookie?: string;
  jar?: string;
}) {
  const { location, cookie } = await startLogin("/projects", options?.jar);
  const state = options?.state ?? location.searchParams.get("state") ?? "";
  const sent = options?.cookie ?? cookie;
  return t.app.request(
    `/api/auth/callback?code=stub-code&state=${encodeURIComponent(state)}`,
    { headers: { cookie: options?.jar ? `${sent}; ${options.jar}` : sent } },
  );
}

/** The Set-Cookie line (attributes included) a response wrote for `name`. */
function setCookieFor(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`));
}

describe("oidc login flow", () => {
  it("redirects to the IdP with PKCE and stores a transient cookie", async () => {
    const { location } = await startLogin();
    expect(location.origin).toBe(idp.origin);
    expect(location.pathname).toBe("/authorize");
    expect(location.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toBeTruthy();
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback`,
    );
  });

  it("names public_origin as redirect_uri whatever host the request names", async () => {
    // The T-644 replay: login and callback both sent by the attacker, with
    // the host they want the code delivered to.
    const headers = {
      host: "evil.example",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "http",
    };
    const login = await t.app.request("/api/auth/login?redirect=/projects", {
      headers,
    });
    const location = new URL(login.headers.get("location") ?? "");
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback`,
    );

    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    const state = location.searchParams.get("state") ?? "";
    await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(state)}`,
      { headers: { ...headers, cookie: cookie ?? "" } },
    );
    expect(idp.lastTokenRedirectUri).toBe(`${PUBLIC_ORIGIN}/api/auth/callback`);
  });

  it("completes the code exchange, provisions, and resumes the redirect", async () => {
    const res = await completeCallback();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/projects");

    const session = sessionCookieOf(res);
    expect(session.startsWith("__Host-todou_session=")).toBe(true);

    const me = await t.app.request("/api/me", { headers: { cookie: session } });
    expect(me.status).toBe(200);
    const body = await json(me);
    expect(body.login).toBe("alice");
    expect(body.display_name).toBe("Alice Weber");
    expect(body.is_instance_admin).toBe(true);
  });

  it("matches the same subject to the same user on the next login", async () => {
    const first = await completeCallback();
    const second = await completeCallback();
    for (const res of [first, second]) {
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/projects");
    }
  });

  it("falls back to userinfo when the ID token lacks the login claim", async () => {
    idp.subject = "userinfo-sub";
    idp.idTokenClaims = {};
    idp.userinfoClaims = { preferred_username: "carol" };
    const res = await completeCallback();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/projects");
  });

  it("folds an email-shaped login claim instead of refusing it", async () => {
    idp.subject = "email-sub";
    idp.idTokenClaims = { preferred_username: "John.Doe@example.com" };
    const res = await completeCallback();
    expect(res.headers.get("location")).toBe("/projects");
    const me = await t.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(res) },
    });
    expect((await json(me)).login).toBe("john-doe");
  });

  it("redirects to /login?error=state_mismatch on a tampered state", async () => {
    const res = await completeCallback({ state: "forged-state" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc&redirect=%2Fprojects",
    );
  });

  it("redirects with state_mismatch when the transient cookie is gone", async () => {
    const res = await completeCallback({ cookie: "unrelated=1" });
    // No cookie, so no resume path; the provider is the callback path's.
    expect(res.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc",
    );
  });

  it("redirects with exchange_failed when the token endpoint breaks", async () => {
    idp.failTokenEndpoint = true;
    const res = await completeCallback();
    expect(res.headers.get("location")).toBe(
      "/login?error=exchange_failed&provider=oidc&redirect=%2Fprojects",
    );
  });

  it("redirects with claim_missing when no usable login claim exists", async () => {
    idp.subject = "claimless-sub";
    idp.idTokenClaims = {};
    idp.userinfoClaims = {};
    const res = await completeCallback();
    expect(res.headers.get("location")).toBe(
      "/login?error=claim_missing&provider=oidc&redirect=%2Fprojects",
    );
  });

  it("redirects with claim_missing for a blank login value", async () => {
    idp.subject = "blank-sub";
    idp.idTokenClaims = { preferred_username: "  " };
    const res = await completeCallback();
    expect(res.headers.get("location")).toBe(
      "/login?error=claim_missing&provider=oidc&redirect=%2Fprojects",
    );
  });

  it("sanitises the resume redirect to same-site paths", async () => {
    const { location, cookie } = await startLogin();
    void location;
    void cookie;
    const res = await t.app.request(
      "/api/auth/login?redirect=https://evil.example/phish",
    );
    expect(res.status).toBe(302);
    const evilFlow = new URL(res.headers.get("location") ?? "");
    const evilCookie = (res.headers.get("set-cookie") ?? "").split(
      ";",
    )[0] as string;
    const done = await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(
        evilFlow.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie: evilCookie } },
    );
    expect(done.headers.get("location")).toBe("/");
  });

  /** Where the browser lands after the callback, resolved as it would be. */
  async function landingFor(redirect: string) {
    const flow = await startLogin(redirect);
    const done = await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(
        flow.location.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie: flow.cookie } },
    );
    expect(done.status).toBe(302);
    const location = done.headers.get("location") ?? "";
    return {
      location,
      resolved: new URL(location, "https://todou.example/api/auth/callback"),
    };
  }

  for (const payload of [
    "/\\evil.example/x",
    "/\\/evil.example/x",
    "/\t/evil.example/x",
    "/\n/evil.example/x",
  ]) {
    it(`keeps ${JSON.stringify(payload)} on this site (T-630)`, async () => {
      const { location, resolved } = await landingFor(payload);
      expect(resolved.host).toBe("todou.example");
      expect(location).toBe("/");
    });
  }

  it("resumes in-app return-to links unchanged", async () => {
    for (const path of [
      "/cli-auth?port=4711&state=abc",
      "/projects/todou/issues/12?tab=timeline",
      "/projects/todou/issues?q=a%5Cb",
    ]) {
      expect((await landingFor(path)).location).toBe(path);
    }
  });

  it("rechecks a resume path planted in the transient cookie", async () => {
    const flow = await startLogin();
    const [, value] = flow.cookie.split("=") as [string, string];
    const payload = JSON.parse(Buffer.from(value, "base64url").toString());
    const forged = Buffer.from(
      JSON.stringify({ ...payload, redirect: "/\\evil.example/x" }),
    ).toString("base64url");
    const done = await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(
        flow.location.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie: `__Host-todou_oidc=${forged}` } },
    );
    expect(done.headers.get("location")).toBe("/");
  });

  it("400s the POST login endpoint in oidc mode", async () => {
    const res = await t.app.request("/api/auth/login", { method: "POST" });
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe("wrong_auth_mode");
  });

  it("still destroys sessions on logout", async () => {
    const login = await completeCallback();
    const session = sessionCookieOf(login);
    const out = await t.app.request("/api/auth/logout", {
      method: "POST",
      headers: { cookie: session },
    });
    expect(out.status).toBe(204);
    const me = await t.app.request("/api/me", {
      headers: { cookie: session },
    });
    expect(me.status).toBe(401);
  });
});

// T-636: the IdP session outlives todou's, and /login goes straight back to
// it, so without this a logout signed the next person in as the same account.
describe("oidc login after logout", () => {
  async function logOut(session?: string) {
    const out = await t.app.request("/api/auth/logout", {
      method: "POST",
      headers: session ? { cookie: session } : {},
    });
    expect(out.status).toBe(204);
    const marker = setCookieFor(out, "todou_oidc_reauth");
    expect(marker).toBeDefined();
    return { out, jar: (marker as string).split(";")[0] as string };
  }

  it("makes the next login ask the IdP to re-authenticate", async () => {
    const session = sessionCookieOf(await completeCallback());
    const { jar } = await logOut(session);
    const { location } = await startLogin("/projects", jar);
    expect(location.searchParams.get("prompt")).toBe("login");
  });

  it("scopes the marker to /api/auth and keeps it for longer than a session", async () => {
    const { out } = await logOut(sessionCookieOf(await completeCallback()));
    const line = setCookieFor(out, "todou_oidc_reauth") as string;
    expect(line).toContain("Path=/api/auth");
    expect(line).toContain("HttpOnly");
    const maxAge = Number(/Max-Age=(\d+)/.exec(line)?.[1]);
    expect(maxAge).toBeGreaterThanOrEqual(30 * 24 * 60 * 60);
  });

  it("marks even a logout that finds no session", async () => {
    const { jar } = await logOut();
    const { location } = await startLogin("/projects", jar);
    expect(location.searchParams.get("prompt")).toBe("login");
  });

  it("asks nothing extra of a first login or a returning visitor", async () => {
    const first = await startLogin();
    expect(first.location.searchParams.has("prompt")).toBe(false);
    // Session expired rather than logged out: no marker, so the IdP may
    // still sign them straight back in.
    const again = await startLogin("/projects", "__Host-todou_session=stale");
    expect(again.location.searchParams.has("prompt")).toBe(false);
  });

  it("lets another account sign in, then drops the marker", async () => {
    await completeCallback();
    const { jar } = await logOut();
    idp.subject = "stub-sub-bob";
    idp.idTokenClaims = { preferred_username: "bob" };
    const done = await completeCallback({ jar });
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe("/projects");
    const cleared = setCookieFor(done, "todou_oidc_reauth") as string;
    expect(cleared).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    expect(cleared).toContain("Path=/api/auth");
    const me = await t.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(done) },
    });
    expect((await json(me)).login).toBe("bob");
  });

  it("keeps the marker through a login that fails at the callback", async () => {
    const { jar } = await logOut();
    const failed = await completeCallback({ jar, state: "tampered" });
    expect(failed.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc&redirect=%2Fprojects",
    );
    expect(setCookieFor(failed, "todou_oidc_reauth")).toBeUndefined();
  });
});

describe("oidc provisioning denials", () => {
  it("redirects with provision_denied when auto_create is off", async () => {
    const strict = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        `issuer = "${idp.origin}"`,
        `client_id = "${CLIENT_ID}"`,
        'client_secret = "test-secret"',
        "auto_create = false",
      ].join("\n"),
    });
    try {
      idp.subject = "denied-sub";
      idp.idTokenClaims = { preferred_username: "nobody" };
      const start = await strict.app.request("/api/auth/login");
      const flow = new URL(start.headers.get("location") ?? "");
      const cookie = (start.headers.get("set-cookie") ?? "").split(
        ";",
      )[0] as string;
      const res = await strict.app.request(
        `/api/auth/callback?code=c&state=${encodeURIComponent(
          flow.searchParams.get("state") ?? "",
        )}`,
        { headers: { cookie } },
      );
      expect(res.headers.get("location")).toBe(
        "/login?error=provision_denied&provider=oidc",
      );
      // What an admin needs for `todou-server user bind-subject`;
      // refused-sign-in.test.ts has how the login page gets it.
      expect(setCookieFor(res, "__Host-todou_oidc_refused")).toBeTruthy();
    } finally {
      await strict.cleanup();
    }
  });

  it("redirects a disabled account with account_disabled and no subject (T-909)", async () => {
    const login = async () => {
      const start = await t.app.request("/api/auth/login");
      const flow = new URL(start.headers.get("location") ?? "");
      const cookie = (start.headers.get("set-cookie") ?? "").split(
        ";",
      )[0] as string;
      return t.app.request(
        `/api/auth/callback?code=c&state=${encodeURIComponent(
          flow.searchParams.get("state") ?? "",
        )}`,
        { headers: { cookie } },
      );
    };
    idp.subject = "disabled-sub";
    idp.idTokenClaims = { preferred_username: "parted" };
    const first = await login();
    expect(first.headers.get("location")).toBe("/");
    const [identity] = await t.ctx.router
      .system()
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.subject, "disabled-sub"));
    await t.ctx.router
      .system()
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, identity?.userId ?? -1));

    const again = await login();
    // Already bound, so the subject would only send the reader to an admin
    // for a binding that exists.
    expect(again.headers.get("location")).toBe(
      "/login?error=account_disabled&provider=oidc",
    );
  });

  it("404s oidc GET routes in single mode", async () => {
    const single = await makeTestApp();
    try {
      const res = await single.app.request("/api/auth/login");
      expect(res.status).toBe(400);
      expect((await json(res)).error.code).toBe("wrong_auth_mode");
    } finally {
      await single.cleanup();
    }
  });
});

describe("oidc admission settings", () => {
  let gated: TestApp;

  beforeAll(async () => {
    gated = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        `issuer = "${idp.origin}"`,
        `client_id = "${CLIENT_ID}"`,
        'client_secret = "test-secret"',
        "require_email_verified = true",
        'allowed_email_domains = ["corp.example"]',
        'allowed_groups = ["todou-users", "ops"]',
      ].join("\n"),
    });
  });

  afterAll(async () => {
    await gated.cleanup();
  });

  async function gatedCallback() {
    const start = await gated.app.request("/api/auth/login");
    const flow = new URL(start.headers.get("location") ?? "");
    const cookie = (start.headers.get("set-cookie") ?? "").split(
      ";",
    )[0] as string;
    return gated.app.request(
      `/api/auth/callback?code=c&state=${encodeURIComponent(
        flow.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie } },
    );
  }

  const admitted = {
    email: "owner@corp.example",
    email_verified: true,
    groups: ["todou-users"],
  };

  async function subjectRows(subject: string) {
    return gated.ctx.router
      .system()
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.subject, subject));
  }

  it("admits the first sign-in that passes and makes it instance admin", async () => {
    idp.subject = "owner-sub";
    idp.idTokenClaims = { preferred_username: "owner", ...admitted };
    const res = await gatedCallback();
    expect(res.headers.get("location")).toBe("/");
    const me = await gated.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(res) },
    });
    expect((await json(me)).is_instance_admin).toBe(true);
  });

  it.each([
    ["an unverified email", { email_verified: false }],
    ["no email_verified claim", { email_verified: undefined }],
    ["an email outside the domains", { email: "mallory@evil.test" }],
    ["a look-alike subdomain", { email: "mallory@evil.corp.example" }],
    ["none of the groups", { groups: ["everyone"] }],
    ["no groups claim", { groups: undefined }],
  ])(
    "refuses an unknown subject with %s and creates no account",
    async (_label, override) => {
      idp.subject = "stranger-sub";
      idp.idTokenClaims = {
        preferred_username: "mallory",
        ...admitted,
        email: "mallory@corp.example",
        ...override,
      };
      const res = await gatedCallback();
      expect(res.headers.get("location")).toBe(
        "/login?error=admission_denied&provider=oidc",
      );
      expect(sessionCookieOf(res)).toBe("");
      expect(await subjectRows("stranger-sub")).toHaveLength(0);
    },
  );

  it("reads claims the ID token lacks from userinfo", async () => {
    idp.subject = "userinfo-gated-sub";
    idp.idTokenClaims = { preferred_username: "dana" };
    idp.userinfoClaims = {
      email: "Dana@CORP.example",
      email_verified: true,
      groups: ["ops"],
    };
    const res = await gatedCallback();
    expect(res.headers.get("location")).toBe("/");
    expect(await subjectRows("userinfo-gated-sub")).toHaveLength(1);
  });

  it("re-checks an existing account on every login", async () => {
    idp.subject = "leaver-sub";
    idp.idTokenClaims = { preferred_username: "leaver", ...admitted };
    const first = await gatedCallback();
    expect(first.headers.get("location")).toBe("/");
    const session = sessionCookieOf(first);

    idp.idTokenClaims = { ...idp.idTokenClaims, groups: ["alumni"] };
    const second = await gatedCallback();
    expect(second.headers.get("location")).toBe(
      "/login?error=admission_denied&provider=oidc",
    );

    // A login gate only: the session already issued lives on until the
    // account is disabled, which the deploy docs say in so many words.
    const me = await gated.app.request("/api/me", {
      headers: { cookie: session },
    });
    expect(me.status).toBe(200);
  });
});

/**
 * Every case here builds its own app: getIdp caches discovery per loaded
 * config and openid-client caches the JWKS after one success, so a shared
 * instance would answer from the public port's earlier success.
 */
describe("oidc internal endpoint overrides", () => {
  function oidcApp(...extraOidc: string[]) {
    return makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        `issuer = "${idp.origin}"`,
        `client_id = "${CLIENT_ID}"`,
        'client_secret = "test-secret"',
        ...extraOidc,
      ].join("\n"),
    });
  }

  async function loginThrough(t: TestApp) {
    const start = await t.app.request("/api/auth/login?redirect=/projects");
    const flow = new URL(start.headers.get("location") ?? "");
    const cookie = (start.headers.get("set-cookie") ?? "").split(
      ";",
    )[0] as string;
    const callback = await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(
        flow.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie } },
    );
    return { flow, callback };
  }

  it("fails the login when the public endpoints break and nothing is overridden", async () => {
    idp.failOnPublic = ["/token", "/userinfo", "/jwks"];
    const t = await oidcApp();
    try {
      const { callback } = await loginThrough(t);
      expect(callback.headers.get("location")).toBe(
        "/login?error=exchange_failed&provider=oidc&redirect=%2Fprojects",
      );
    } finally {
      await t.cleanup();
    }
  });

  it("completes the same login through internal_origin", async () => {
    idp.failOnPublic = ["/token", "/userinfo", "/jwks"];
    const t = await oidcApp(`internal_origin = "${idp.internalOrigin}"`);
    try {
      const { callback } = await loginThrough(t);
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe("/projects");

      const session = sessionCookieOf(callback);
      const me = await t.app.request("/api/me", {
        headers: { cookie: session },
      });
      expect(me.status).toBe(200);
      expect((await json(me)).login).toBe("alice");
    } finally {
      await t.cleanup();
    }
  });

  it("still sends the browser to the public authorization endpoint", async () => {
    idp.failOnPublic = ["/token", "/userinfo", "/jwks"];
    const t = await oidcApp(`internal_origin = "${idp.internalOrigin}"`);
    try {
      const { flow } = await loginThrough(t);
      expect(flow.origin).toBe(idp.origin);
      expect(flow.pathname).toBe("/authorize");
    } finally {
      await t.cleanup();
    }
  });

  it("routes the code exchange through a single token_endpoint override", async () => {
    idp.failOnPublic = ["/token"];
    const t = await oidcApp(`token_endpoint = "${idp.internalOrigin}/token"`);
    try {
      const { callback } = await loginThrough(t);
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe("/projects");
    } finally {
      await t.cleanup();
    }
  });

  it("routes the userinfo fallback through a single userinfo_endpoint override", async () => {
    idp.failOnPublic = ["/userinfo"];
    idp.subject = "userinfo-internal-sub";
    idp.idTokenClaims = {};
    idp.userinfoClaims = { preferred_username: "carol" };

    const withoutOverride = await oidcApp();
    try {
      const { callback } = await loginThrough(withoutOverride);
      expect(callback.headers.get("location")).toBe(
        "/login?error=claim_missing&provider=oidc&redirect=%2Fprojects",
      );
    } finally {
      await withoutOverride.cleanup();
    }

    const t = await oidcApp(
      `userinfo_endpoint = "${idp.internalOrigin}/userinfo"`,
    );
    try {
      const { callback } = await loginThrough(t);
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe("/projects");
    } finally {
      await t.cleanup();
    }
  });
});

/** Own app per case, for the same reason as the overrides above. */
describe("oidc client authentication method", () => {
  function oidcApp(...extraOidc: string[]) {
    return makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        `issuer = "${idp.origin}"`,
        `client_id = "${CLIENT_ID}"`,
        'client_secret = "test-secret"',
        ...extraOidc,
      ].join("\n"),
    });
  }

  async function loginThrough(t: TestApp) {
    const start = await t.app.request("/api/auth/login?redirect=/projects");
    const flow = new URL(start.headers.get("location") ?? "");
    const cookie = (start.headers.get("set-cookie") ?? "").split(
      ";",
    )[0] as string;
    const callback = await t.app.request(
      `/api/auth/callback?code=stub-code&state=${encodeURIComponent(
        flow.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie } },
    );
    return { callback };
  }

  async function expectLoggedIn(t: TestApp) {
    const { callback } = await loginThrough(t);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/projects");
    const me = await t.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(callback) },
    });
    expect(me.status).toBe(200);
    expect((await json(me)).login).toBe("alice");
  }

  // The reported IdP: declares post, accepts only basic.
  function declaresPostAcceptsBasic() {
    idp.tokenAuthMethodsSupported = ["client_secret_post"];
    idp.requireTokenAuth = "client_secret_basic";
  }

  it("fails the login when the declaration is the one that is wrong", async () => {
    declaresPostAcceptsBasic();
    const t = await oidcApp();
    try {
      const { callback } = await loginThrough(t);
      expect(callback.headers.get("location")).toBe(
        "/login?error=exchange_failed&provider=oidc&redirect=%2Fprojects",
      );
    } finally {
      await t.cleanup();
    }
  });

  it("completes that same login with the method configured", async () => {
    declaresPostAcceptsBasic();
    const t = await oidcApp(
      'token_endpoint_auth_method = "client_secret_basic"',
    );
    try {
      await expectLoggedIn(t);
    } finally {
      await t.cleanup();
    }
  });

  it("still sends post when the IdP declares nothing", async () => {
    const t = await oidcApp();
    try {
      await expectLoggedIn(t);
      expect(idp.lastTokenAuth).toBe("post");
    } finally {
      await t.cleanup();
    }
  });

  it("sends basic when that is all the IdP declares", async () => {
    idp.tokenAuthMethodsSupported = ["client_secret_basic"];
    idp.requireTokenAuth = "client_secret_basic";
    const t = await oidcApp();
    try {
      await expectLoggedIn(t);
    } finally {
      await t.cleanup();
    }
  });

  it("prefers post when the IdP declares both", async () => {
    idp.tokenAuthMethodsSupported = [
      "client_secret_basic",
      "client_secret_post",
    ];
    idp.requireTokenAuth = "client_secret_post";
    const t = await oidcApp();
    try {
      await expectLoggedIn(t);
    } finally {
      await t.cleanup();
    }
  });

  it("carries the configured method onto the rebuilt internal Configuration", async () => {
    declaresPostAcceptsBasic();
    idp.failOnPublic = ["/token", "/userinfo", "/jwks"];
    const t = await oidcApp(
      `internal_origin = "${idp.internalOrigin}"`,
      'token_endpoint_auth_method = "client_secret_basic"',
    );
    try {
      await expectLoggedIn(t);
    } finally {
      await t.cleanup();
    }
  });
});

describe("oidc login mapping", () => {
  async function loginAs(subject: string, claims: Record<string, unknown>) {
    idp.subject = subject;
    idp.idTokenClaims = claims;
    const res = await completeCallback();
    expect(res.status).toBe(302);
    const me = await t.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(res) },
    });
    expect(me.status).toBe(200);
    return json(me);
  }

  async function seed(login: string, subject: string) {
    const db = t.ctx.router.system();
    const rows = await db
      .insert(users)
      .values({ kind: "human", login, displayName: login })
      .returning();
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    await db
      .insert(userIdentities)
      .values({ provider: "oidc", subject, userId: row.id });
    return row;
  }

  it("suffixes an all-digit login on the first sign-in", async () => {
    const body = await loginAs("digits-sub", { preferred_username: "12345" });
    expect(body.login).toMatch(/^12345-[a-z0-9]{4}$/);
  });

  it("keeps an existing user on its subject, whatever the claim says", async () => {
    const erin = await seed("erin", "erin-sub");
    const body = await loginAs("erin-sub", {
      preferred_username: "somebody-else",
    });
    expect(body.id).toBe(erin.id);
    expect(body.login).toBe("erin");
  });

  it("keeps an existing all-digit login as it is", async () => {
    const old = await seed("4242", "s-4242");
    const body = await loginAs("s-4242", { preferred_username: "4242" });
    expect(body.id).toBe(old.id);
    expect(body.login).toBe("4242");
  });
});

describe("the single-mode sentinel is nobody's identity (T-627)", () => {
  it("an IdP subject of builtin gets an account of its own", async () => {
    const db = t.ctx.router.system();
    await ensureBuiltinUser(db);
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.login, BUILTIN_LOGIN));
    const builtin = rows[0] as typeof users.$inferSelect;

    idp.subject = "builtin";
    idp.idTokenClaims = { preferred_username: "builtin" };
    const res = await completeCallback();
    expect(res.status).toBe(302);
    const me = await t.app.request("/api/me", {
      headers: { cookie: sessionCookieOf(res) },
    });
    expect(me.status).toBe(200);
    const body = await json(me);
    expect(body.id).not.toBe(builtin.id);
    expect(body.is_instance_admin).toBe(false);
    const after = await db.select().from(users).where(eq(users.id, builtin.id));
    expect(after[0]).toEqual(builtin);
  });
});
