import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

const ORIGIN = "https://todou.example";
const COOKIE = "__Host-todou_oidc_refused";
const PROVIDERS = [
  { id: "oidc", label: "Home SSO" },
  { id: "cloud", label: "Cloud SSO" },
];

let home: StubIssuer;
let cloud: StubIssuer;
let t: TestApp;

beforeAll(async () => {
  [home, cloud] = await Promise.all([
    startStubIssuer("todou-test"),
    startStubIssuer("todou-test"),
  ]);
  const provider = (idp: StubIssuer, label: string) => [
    `issuer = "${idp.origin}"`,
    'client_id = "todou-test"',
    'client_secret = "test-secret"',
    `label = "${label}"`,
  ];
  t = await makeTestApp("shared", {
    publicOrigin: ORIGIN,
    extraToml: [
      "[auth]",
      'mode = "oidc"',
      "[auth.oidc]",
      ...provider(home, "Home SSO"),
      "[auth.oidc.providers.cloud]",
      ...provider(cloud, "Cloud SSO"),
      "auto_create = false",
    ].join("\n"),
  });
});

afterAll(async () => {
  await t.cleanup();
  await Promise.all([home.close(), cloud.close()]);
});

beforeEach(() => {
  home.subject = "home-sub";
  cloud.subject = "cloud-sub";
  for (const idp of [home, cloud]) {
    idp.failTokenEndpoint = false;
    idp.idTokenClaims = { preferred_username: "newcomer" };
  }
});

/** The Set-Cookie line (attributes included) a response wrote for `name`. */
const setCookieFor = (res: Response, name: string) =>
  res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`));
const pairOf = (line: string | undefined) => (line ?? "").split(";")[0] ?? "";

async function signIn(provider: "oidc" | "cloud", jar = ""): Promise<Response> {
  const start = await t.app.request(`/api/auth/login/${provider}`);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get(
    "state",
  );
  const flow = pairOf(setCookieFor(start, "__Host-todou_oidc"));
  return t.app.request(
    `/api/auth/callback${provider === "oidc" ? "" : `/${provider}`}?code=c&state=${state}`,
    { headers: { cookie: jar === "" ? flow : `${flow}; ${jar}` } },
  );
}

/** What a browser holding `cookie` is told by the login page's own request. */
async function modeFor(cookie?: string) {
  const res = await t.app.request(
    "/api/auth/mode",
    cookie === undefined ? undefined : { headers: { cookie } },
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

describe("a sign-in refused for want of an account (T-1051)", () => {
  it("leaves the subject with the browser and out of the address", async () => {
    const res = await signIn("cloud");
    expect(res.headers.get("location")).toBe(
      "/login?error=provision_denied&provider=cloud",
    );
    expect(
      (setCookieFor(res, COOKIE) ?? "").split("; ").slice(1).sort(),
    ).toEqual(["HttpOnly", "Max-Age=3600", "Path=/", "SameSite=Lax", "Secure"]);
  });

  it("is told to that browser, and to no cache", async () => {
    const { res, body } = await modeFor(
      pairOf(setCookieFor(await signIn("cloud"), COOKIE)),
    );
    expect(body).toEqual({
      mode: "oidc",
      providers: PROVIDERS,
      refused_sign_in: { provider: "cloud", subject: "cloud-sub" },
    });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is told to no other browser", async () => {
    await signIn("cloud");
    expect((await modeFor()).body).toEqual({
      mode: "oidc",
      providers: PROVIDERS,
    });
  });

  it("is told in a batch as well, which is how the page asks", async () => {
    const cookie = pairOf(setCookieFor(await signIn("cloud"), COOKIE));
    const res = await t.app.request("/api/batch", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ requests: [{ url: "/auth/mode" }] }),
    });
    const { responses } = (await res.json()) as {
      responses: { body: { refused_sign_in?: unknown } }[];
    };
    expect(responses[0]?.body.refused_sign_in).toEqual({
      provider: "cloud",
      subject: "cloud-sub",
    });
  });

  it.each([
    "104273519846120384756",
    "007",
    "true",
    "null",
    "a+b/c=d&e?f#g%20",
    'quote " and \\',
    "名字",
    "x".repeat(255),
  ])("keeps the subject %s as it was sent", async (subject) => {
    cloud.subject = subject;
    const { body } = await modeFor(
      pairOf(setCookieFor(await signIn("cloud"), COOKIE)),
    );
    expect(body.refused_sign_in).toEqual({ provider: "cloud", subject });
  });

  it("is the last one where there were several", async () => {
    const first = pairOf(setCookieFor(await signIn("cloud"), COOKIE));
    cloud.subject = "second-sub";
    const again = await signIn("cloud", first);
    const { body } = await modeFor(pairOf(setCookieFor(again, COOKIE)));
    expect(body.refused_sign_in).toEqual({
      provider: "cloud",
      subject: "second-sub",
    });
  });

  it("is forgotten once somebody signs in", async () => {
    const refused = pairOf(setCookieFor(await signIn("cloud"), COOKIE));
    const done = await signIn("oidc", refused);
    expect(done.headers.get("location")).toBe("/");
    expect(setCookieFor(done, COOKIE)).toContain("Max-Age=0");
  });

  it("is not taken from the unprefixed name", async () => {
    const refused = pairOf(setCookieFor(await signIn("cloud"), COOKIE));
    const { body } = await modeFor(refused.replace("__Host-", ""));
    expect(body).toEqual({ mode: "oidc", providers: PROVIDERS });
  });

  it.each([
    "",
    "%",
    "bm90IGpzb24",
    Buffer.from('{"provider":"cloud"}').toString("base64url"),
    Buffer.from('{"provider":"cloud","subject":7}').toString("base64url"),
  ])("reads the mangled cookie %j as none", async (value) => {
    const { res, body } = await modeFor(`${COOKIE}=${value}`);
    expect(res.status).toBe(200);
    expect(body).toEqual({ mode: "oidc", providers: PROVIDERS });
  });
});

describe("a sign-in that failed some other way (T-1051)", () => {
  it("leaves no subject behind", async () => {
    cloud.idTokenClaims = {};
    const res = await signIn("cloud");
    expect(res.headers.get("location")).toBe(
      "/login?error=claim_missing&provider=cloud",
    );
    expect(setCookieFor(res, COOKIE)).toBeUndefined();
  });
});
