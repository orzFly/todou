import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const CLIENT_ID = "todou-test";
const PUBLIC_ORIGIN = "https://todou.example";

/** [auth.oidc] is the provider oidc (idpA); providers.b is idpB. */
function twoProviderToml(a: StubIssuer, b: StubIssuer, ...bExtra: string[]) {
  return [
    "[auth]",
    'mode = "oidc"',
    "[auth.oidc]",
    `issuer = "${a.origin}"`,
    `client_id = "${CLIENT_ID}"`,
    'client_secret = "a-secret"',
    'label = "Home SSO"',
    "[auth.oidc.providers.b]",
    `issuer = "${b.origin}"`,
    `client_id = "${CLIENT_ID}"`,
    'client_secret = "b-secret"',
    ...bExtra,
  ].join("\n");
}

function cookieOf(res: Response, name: string): string {
  const line = res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`));
  return (line ?? "").split(";")[0] as string;
}

/** GET a login start and pull apart the IdP redirect and transient cookie. */
async function start(t: TestApp, path: string, jar?: string) {
  const res = await t.app.request(
    path,
    jar ? { headers: { cookie: jar } } : undefined,
  );
  expect(res.status).toBe(302);
  return {
    location: new URL(res.headers.get("location") ?? "", PUBLIC_ORIGIN),
    cookie: cookieOf(res, "__Host-todou_oidc"),
  };
}

function callback(t: TestApp, path: string, state: string, cookie: string) {
  return t.app.request(
    `${path}?code=stub-code&state=${encodeURIComponent(state)}`,
    { headers: { cookie } },
  );
}

/** A whole sign-in through one provider; the callback response. */
async function signIn(t: TestApp, provider: "oidc" | "b", redirect = "/") {
  const flow = await start(
    t,
    `/api/auth/login/${provider}?redirect=${encodeURIComponent(redirect)}`,
  );
  return callback(
    t,
    provider === "oidc"
      ? "/api/auth/callback"
      : `/api/auth/callback/${provider}`,
    flow.location.searchParams.get("state") ?? "",
    flow.cookie,
  );
}

async function meOf(t: TestApp, res: Response) {
  const me = await t.app.request("/api/me", {
    headers: { cookie: cookieOf(res, "__Host-todou_session") },
  });
  expect(me.status).toBe(200);
  return json(me);
}

let idpA: StubIssuer;
let idpB: StubIssuer;
let t: TestApp;

beforeAll(async () => {
  idpA = await startStubIssuer(CLIENT_ID);
  idpB = await startStubIssuer(CLIENT_ID);
  t = await makeTestApp("shared", {
    publicOrigin: PUBLIC_ORIGIN,
    extraToml: twoProviderToml(idpA, idpB),
  });
});

afterAll(async () => {
  await t.cleanup();
  await idpA.close();
  await idpB.close();
});

beforeEach(() => {
  for (const idp of [idpA, idpB]) {
    idp.failTokenEndpoint = false;
    idp.subject = "stub-sub";
    idp.idTokenClaims = { preferred_username: "alice" };
    idp.userinfoClaims = {};
  }
});

describe("two oidc providers", () => {
  it("lists them on /auth/mode in configuration order", async () => {
    const res = await t.app.request("/api/auth/mode");
    expect(await json(res)).toEqual({
      mode: "oidc",
      providers: [
        { id: "oidc", label: "Home SSO" },
        { id: "b", label: new URL(idpB.origin).host },
      ],
    });
  });

  it("sends the bare login to the chooser, keeping the resume path", async () => {
    const res = await t.app.request("/api/auth/login?redirect=/projects");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?redirect=%2Fprojects");
    expect(cookieOf(res, "__Host-todou_oidc")).toBe("");
    const home = await t.app.request("/api/auth/login");
    expect(home.headers.get("location")).toBe("/login");
  });

  it("sends an unknown provider to the chooser", async () => {
    const res = await t.app.request("/api/auth/login/nope?redirect=/projects");
    expect(res.headers.get("location")).toBe("/login?redirect=%2Fprojects");
  });

  it("gives each provider its own redirect URI", async () => {
    const a = await start(t, "/api/auth/login/oidc");
    expect(a.location.origin).toBe(idpA.origin);
    expect(a.location.searchParams.get("redirect_uri")).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback`,
    );
    const b = await start(t, "/api/auth/login/b");
    expect(b.location.origin).toBe(idpB.origin);
    expect(b.location.searchParams.get("redirect_uri")).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback/b`,
    );
    const done = await callback(
      t,
      "/api/auth/callback/b",
      b.location.searchParams.get("state") ?? "",
      b.cookie,
    );
    expect(done.headers.get("location")).toBe("/");
    expect(idpB.lastTokenRedirectUri).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback/b`,
    );
  });

  it("keeps one sub issued by both IdPs as two accounts", async () => {
    idpA.subject = "shared-sub";
    idpB.subject = "shared-sub";
    const viaA = await meOf(t, await signIn(t, "oidc"));
    const viaB = await meOf(t, await signIn(t, "b"));
    expect(viaB.id).not.toBe(viaA.id);
    expect((await meOf(t, await signIn(t, "oidc"))).id).toBe(viaA.id);
    expect((await meOf(t, await signIn(t, "b"))).id).toBe(viaB.id);
  });

  it("refuses a cookie from one provider at another's callback", async () => {
    const a = await start(t, "/api/auth/login/oidc?redirect=/projects");
    const state = a.location.searchParams.get("state") ?? "";
    const mixed = await callback(t, "/api/auth/callback/b", state, a.cookie);
    expect(mixed.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc&redirect=%2Fprojects",
    );
    expect(idpA.lastTokenRedirectUri).not.toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback/b`,
    );
    // The provider oidc answers on the bare path only.
    const again = await start(t, "/api/auth/login/oidc?redirect=/projects");
    const viaId = await callback(
      t,
      "/api/auth/callback/oidc",
      again.location.searchParams.get("state") ?? "",
      again.cookie,
    );
    expect(viaId.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc&redirect=%2Fprojects",
    );
  });

  it("refuses a transient cookie from before the upgrade", async () => {
    const b = await start(t, "/api/auth/login/b");
    const state = b.location.searchParams.get("state") ?? "";
    const legacy = Buffer.from(
      JSON.stringify({ state, verifier: "v", redirect: "/projects" }),
    ).toString("base64url");
    const res = await callback(
      t,
      "/api/auth/callback/b",
      state,
      `__Host-todou_oidc=${legacy}`,
    );
    // Not decodable, so no resume path; the provider is the path's.
    expect(res.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=b",
    );
  });

  it("names the provider and the resume path when a callback fails", async () => {
    idpB.failTokenEndpoint = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await signIn(t, "b", "/projects");
      expect(res.headers.get("location")).toBe(
        "/login?error=exchange_failed&provider=b&redirect=%2Fprojects",
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  it("asks for credentials again at whichever provider follows a logout", async () => {
    const out = await t.app.request("/api/auth/logout", { method: "POST" });
    const jar = cookieOf(out, "todou_oidc_reauth");
    expect(jar).not.toBe("");
    const b = await start(t, "/api/auth/login/b", jar);
    expect(b.location.searchParams.get("prompt")).toBe("login");
    const done = await t.app.request(
      `/api/auth/callback/b?code=c&state=${encodeURIComponent(
        b.location.searchParams.get("state") ?? "",
      )}`,
      { headers: { cookie: `${b.cookie}; ${jar}` } },
    );
    expect(done.headers.get("location")).toBe("/");
    expect(
      done.headers
        .getSetCookie()
        .find((v) => v.startsWith("todou_oidc_reauth=")),
    ).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
  });
});

describe("each provider's own admission and auto_create", () => {
  let gated: TestApp;

  beforeAll(async () => {
    gated = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: twoProviderToml(idpA, idpB, "auto_create = false").replace(
        'label = "Home SSO"',
        'label = "Home SSO"\nallowed_groups = ["staff"]',
      ),
    });
  });

  afterAll(async () => {
    await gated.cleanup();
  });

  it("applies the groups gate of [auth.oidc] to it alone", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      idpA.subject = "outsider";
      idpA.idTokenClaims = { preferred_username: "o", groups: ["guests"] };
      expect((await signIn(gated, "oidc")).headers.get("location")).toBe(
        "/login?error=admission_denied&provider=oidc",
      );
      idpA.idTokenClaims = { preferred_username: "o", groups: ["staff"] };
      expect((await signIn(gated, "oidc")).headers.get("location")).toBe("/");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("applies auto_create = false of providers.b to it alone", async () => {
    idpB.subject = "newcomer-sub";
    // No groups claim: refused for want of an account, not by the groups
    // gate of [auth.oidc], which b does not inherit.
    idpB.idTokenClaims = { preferred_username: "newcomer" };
    expect((await signIn(gated, "b")).headers.get("location")).toBe(
      "/login?error=provision_denied&provider=b&subject=newcomer-sub",
    );
    // While [auth.oidc] still creates accounts.
    idpA.subject = "insider";
    idpA.idTokenClaims = { preferred_username: "i", groups: ["staff"] };
    const viaA = await signIn(gated, "oidc");
    expect(viaA.headers.get("location")).toBe("/");
    expect((await meOf(gated, viaA)).login).toBe("i");
  });
});

describe("a provider whose IdP cannot be reached", () => {
  it("sends the person back to the chooser, naming it", async () => {
    const live = await startStubIssuer(CLIENT_ID);
    const gone = await startStubIssuer(CLIENT_ID);
    await gone.close();
    const app = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: twoProviderToml(live, gone),
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await app.app.request("/api/auth/login/b?redirect=/projects");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(
        "/login?error=provider_unavailable&provider=b&redirect=%2Fprojects",
      );
      expect(cookieOf(res, "__Host-todou_oidc")).toBe("");
      // The other one still works.
      const a = await start(app, "/api/auth/login/oidc");
      expect(a.location.origin).toBe(live.origin);
    } finally {
      errSpy.mockRestore();
      await app.cleanup();
      await live.close();
    }
  });
});

describe("one provider configured under providers", () => {
  it("lets the bare login go straight to it", async () => {
    const only = await startStubIssuer(CLIENT_ID);
    const app = await makeTestApp("shared", {
      publicOrigin: PUBLIC_ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc.providers.cloud]",
        `issuer = "${only.origin}"`,
        `client_id = "${CLIENT_ID}"`,
        'client_secret = "s"',
      ].join("\n"),
    });
    try {
      const flow = await start(app, "/api/auth/login?redirect=/projects");
      expect(flow.location.origin).toBe(only.origin);
      expect(flow.location.searchParams.get("redirect_uri")).toBe(
        `${PUBLIC_ORIGIN}/api/auth/callback/cloud`,
      );
      const bare = await callback(
        app,
        "/api/auth/callback",
        flow.location.searchParams.get("state") ?? "",
        flow.cookie,
      );
      // The bare path is the provider oidc's, which this server lacks.
      expect(bare.headers.get("location")).toBe(
        "/login?error=state_mismatch&provider=cloud&redirect=%2Fprojects",
      );
    } finally {
      await app.cleanup();
      await only.close();
    }
  });
});
