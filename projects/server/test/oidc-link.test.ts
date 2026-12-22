import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hashToken } from "../src/auth/pat.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const CLIENT_ID = "todou-test";
const PUBLIC_ORIGIN = "https://todou.example";

let idpA: StubIssuer;
let idpB: StubIssuer;
let t: TestApp;

/**
 * [auth.oidc] is idpA. b is idpB. c is idpB again under another id, with a
 * groups gate and no auto_create.
 */
beforeAll(async () => {
  idpA = await startStubIssuer(CLIENT_ID);
  idpB = await startStubIssuer(CLIENT_ID);
  const client = (idp: StubIssuer) => [
    `issuer = "${idp.origin}"`,
    `client_id = "${CLIENT_ID}"`,
    'client_secret = "s"',
  ];
  t = await makeTestApp("shared", {
    publicOrigin: PUBLIC_ORIGIN,
    extraToml: [
      "[auth]",
      'mode = "oidc"',
      "[auth.oidc]",
      ...client(idpA),
      "[auth.oidc.providers.b]",
      ...client(idpB),
      "[auth.oidc.providers.c]",
      ...client(idpB),
      'allowed_groups = ["staff"]',
      "auto_create = false",
    ].join("\n"),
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
    idp.idTokenClaims = {};
    idp.userinfoClaims = {};
  }
});

function cookieOf(res: Response, name: string): string {
  const line = res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`));
  return (line ?? "").split(";")[0] as string;
}

const callbackPath = (provider: string) =>
  provider === "oidc" ? "/api/auth/callback" : `/api/auth/callback/${provider}`;

/** A fresh account signed in through A; its session cookie. */
async function signedInThroughA(name: string): Promise<string> {
  idpA.subject = `a-${name}`;
  idpA.idTokenClaims = { preferred_username: name };
  const start = await t.app.request("/api/auth/login/oidc");
  const state = new URL(start.headers.get("location") ?? "").searchParams.get(
    "state",
  );
  const done = await t.app.request(
    `/api/auth/callback?code=c&state=${encodeURIComponent(state ?? "")}`,
    { headers: { cookie: cookieOf(start, "__Host-todou_oidc") } },
  );
  expect(done.headers.get("location")).toBe("/");
  return cookieOf(done, "__Host-todou_session");
}

/** GET /api/auth/link/<provider> as that session. */
async function startLink(
  session: string,
  provider = "b",
  headers: Record<string, string> = {},
) {
  const res = await t.app.request(`/api/auth/link/${provider}`, {
    headers: { cookie: session, ...headers },
  });
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "", PUBLIC_ORIGIN);
  return {
    res,
    location,
    state: location.searchParams.get("state") ?? "",
    cookie: cookieOf(res, "__Host-todou_oidc"),
  };
}

function finishLink(
  flow: { state: string; cookie: string },
  session: string,
  provider = "b",
) {
  return t.app.request(
    `${callbackPath(provider)}?code=c&state=${encodeURIComponent(flow.state)}`,
    { headers: { cookie: `${flow.cookie}; ${session}` } },
  );
}

async function meOf(session: string) {
  return json(await t.app.request("/api/me", { headers: { cookie: session } }));
}

async function identitiesOf(session: string) {
  const res = await t.app.request("/api/me/identities", {
    headers: { cookie: session },
  });
  expect(res.status).toBe(200);
  return (await json(res)).identities as {
    provider: string;
    subject: string;
    upstream_name: string | null;
  }[];
}

/** A whole sign-in through b; the session cookie, or the failure location. */
async function signInThroughB(subject: string) {
  idpB.subject = subject;
  idpB.idTokenClaims = { preferred_username: "someone" };
  const start = await t.app.request("/api/auth/login/b");
  const state = new URL(start.headers.get("location") ?? "").searchParams.get(
    "state",
  );
  const done = await t.app.request(
    `/api/auth/callback/b?code=c&state=${encodeURIComponent(state ?? "")}`,
    { headers: { cookie: cookieOf(start, "__Host-todou_oidc") } },
  );
  return {
    location: done.headers.get("location"),
    session: cookieOf(done, "__Host-todou_session"),
  };
}

describe("linking another provider", () => {
  it("lets the new provider sign in to the same account", async () => {
    const session = await signedInThroughA("lena");
    const flow = await startLink(session);
    expect(flow.location.origin).toBe(idpB.origin);
    expect(flow.location.searchParams.get("prompt")).toBe("login");
    expect(flow.location.searchParams.get("redirect_uri")).toBe(
      `${PUBLIC_ORIGIN}/api/auth/callback/b`,
    );

    idpB.subject = "b-lena";
    idpB.idTokenClaims = { preferred_username: "Lena@b.example" };
    const done = await finishLink(flow, session);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe("/settings/sign-in");
    // The link leaves the session alone.
    expect(cookieOf(done, "__Host-todou_session")).toBe("");

    expect(await identitiesOf(session)).toEqual([
      expect.objectContaining({
        provider: "b",
        subject: "b-lena",
        upstream_name: "Lena@b.example",
      }),
      expect.objectContaining({ provider: "oidc", subject: "a-lena" }),
    ]);
    const viaB = await signInThroughB("b-lena");
    expect(viaB.location).toBe("/");
    expect((await meOf(viaB.session)).id).toBe((await meOf(session)).id);
  });

  it("refuses an identity another account holds", async () => {
    const holder = await signInThroughB("b-taken");
    expect(holder.location).toBe("/");
    const session = await signedInThroughA("mona");
    const flow = await startLink(session);
    idpB.subject = "b-taken";
    const done = await finishLink(flow, session);
    expect(done.headers.get("location")).toBe(
      "/settings/sign-in?error=identity_taken&provider=b",
    );
    expect((await identitiesOf(session)).map((i) => i.provider)).toEqual([
      "oidc",
    ]);
  });

  it("refuses at the start when the account already has the provider", async () => {
    const session = await signedInThroughA("nils");
    idpB.subject = "b-nils";
    await finishLink(await startLink(session), session);
    const again = await t.app.request("/api/auth/link/b", {
      headers: { cookie: session },
    });
    expect(again.headers.get("location")).toBe(
      "/settings/sign-in?error=already_linked&provider=b",
    );
    expect(cookieOf(again, "__Host-todou_oidc")).toBe("");
  });

  it("refuses at the callback when another tab linked the provider first", async () => {
    const session = await signedInThroughA("olga");
    const first = await startLink(session);
    const second = await startLink(session);
    idpB.subject = "b-olga-1";
    expect((await finishLink(first, session)).headers.get("location")).toBe(
      "/settings/sign-in",
    );
    idpB.subject = "b-olga-2";
    expect((await finishLink(second, session)).headers.get("location")).toBe(
      "/settings/sign-in?error=already_linked&provider=b",
    );
    expect(
      (await identitiesOf(session)).find((i) => i.provider === "b")?.subject,
    ).toBe("b-olga-1");
  });

  it("checks the provider's admission, but not its auto_create", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const session = await signedInThroughA("pia");
      idpB.subject = "c-pia";
      idpB.idTokenClaims = { preferred_username: "pia", groups: ["guests"] };
      const refused = await finishLink(
        await startLink(session, "c"),
        session,
        "c",
      );
      expect(refused.headers.get("location")).toBe(
        "/settings/sign-in?error=admission_denied&provider=c",
      );
      idpB.idTokenClaims = { preferred_username: "pia", groups: ["staff"] };
      const linked = await finishLink(
        await startLink(session, "c"),
        session,
        "c",
      );
      expect(linked.headers.get("location")).toBe("/settings/sign-in");
      expect((await identitiesOf(session)).map((i) => i.provider)).toEqual([
        "c",
        "oidc",
      ]);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("links without a login claim, leaving the upstream name empty", async () => {
    const session = await signedInThroughA("quin");
    idpB.subject = "b-quin";
    idpB.idTokenClaims = {};
    idpB.userinfoClaims = {};
    const done = await finishLink(await startLink(session), session);
    expect(done.headers.get("location")).toBe("/settings/sign-in");
    expect(
      (await identitiesOf(session)).find((i) => i.provider === "b"),
    ).toMatchObject({ subject: "b-quin", upstream_name: null });
  });

  it("refuses when the session changed between start and callback", async () => {
    const victim = await signedInThroughA("rita");
    const other = await signedInThroughA("sven");
    const flow = await startLink(victim);
    idpB.subject = "b-sven";
    const done = await finishLink(flow, other);
    expect(done.headers.get("location")).toBe(
      "/settings/sign-in?error=session_changed&provider=b",
    );
    expect((await identitiesOf(other)).map((i) => i.provider)).toEqual([
      "oidc",
    ]);
    expect((await identitiesOf(victim)).map((i) => i.provider)).toEqual([
      "oidc",
    ]);
  });

  it("refuses a planted cookie whose session hash is another session's", async () => {
    const victim = await signedInThroughA("tove");
    const attacker = await signedInThroughA("ugo");
    // What a sibling subdomain could write: a real flow's state and
    // verifier, bound to the session the planter knows — its own.
    const flow = await startLink(attacker);
    const payload = JSON.parse(
      Buffer.from(flow.cookie.split("=")[1] as string, "base64url").toString(),
    );
    expect(payload.session).toBe(hashToken(attacker.split("=")[1] as string));
    idpB.subject = "b-ugo";
    const done = await finishLink(flow, victim);
    expect(done.headers.get("location")).toBe(
      "/settings/sign-in?error=session_changed&provider=b",
    );
    expect((await identitiesOf(victim)).map((i) => i.provider)).toEqual([
      "oidc",
    ]);
  });

  it("sends a visitor without a session to sign in first", async () => {
    for (const headers of [{}, { cookie: "__Host-todou_session=stale" }]) {
      const res = await t.app.request("/api/auth/link/b", { headers });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(
        "/login?redirect=%2Fsettings%2Fsign-in",
      );
    }
  });

  it("sends an unknown provider back to the settings page", async () => {
    const session = await signedInThroughA("vera");
    const res = await t.app.request("/api/auth/link/nope", {
      headers: { cookie: session },
    });
    expect(res.headers.get("location")).toBe("/settings/sign-in");
  });

  it("refuses a token, and another site", async () => {
    const pat = await addUserWithToken(t.ctx, "link-pat");
    const byToken = await t.app.request("/api/auth/link/b", {
      headers: pat.headers,
    });
    expect(byToken.status).toBe(403);
    expect((await json(byToken)).error.code).toBe("session_required");

    const session = await signedInThroughA("walt");
    const crossSite = await t.app.request("/api/auth/link/b", {
      headers: { cookie: session, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
    expect((await json(crossSite)).error.code).toBe("cross_origin_request");
    const sameOrigin = await startLink(session, "b", {
      "sec-fetch-site": "same-origin",
    });
    expect(sameOrigin.location.origin).toBe(idpB.origin);
  });
});

describe("linking outside oidc mode", () => {
  it("is a 400", async () => {
    const single = await makeTestApp();
    try {
      const cookie = await single.login();
      const res = await single.app.request("/api/auth/link/b", {
        headers: { cookie },
      });
      expect(res.status).toBe(400);
      expect((await json(res)).error.code).toBe("wrong_auth_mode");
    } finally {
      await single.cleanup();
    }
  });
});
