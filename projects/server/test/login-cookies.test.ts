import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieWarnings } from "../src/auth/cookies.ts";
import { createSession, validateSession } from "../src/auth/session.ts";
import { loadConfig } from "../src/config.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";
import { type StubIssuer, startStubIssuer } from "./stub-issuer.ts";

const ORIGIN = "https://todou.example";

/** A request that reaches the app through the (fake) node socket. */
const fromPeer = (remoteAddress: string) => ({
  incoming: { socket: { remoteAddress } },
});

/** The Set-Cookie line (attributes included) a response wrote for `name`. */
function setCookieFor(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`));
}

const pairOf = (line: string | undefined) => (line ?? "").split(";")[0] ?? "";
const attributesOf = (line: string | undefined) =>
  (line ?? "")
    .split("; ")
    .slice(1)
    .filter((a) => !a.startsWith("Expires=") && !a.startsWith("Max-Age="))
    .sort();

const HOST_ATTRIBUTES = ["HttpOnly", "Path=/", "SameSite=Lax", "Secure"];

const login = (
  t: TestApp,
  env: unknown = {},
  headers: Record<string, string> = {},
) => t.app.request("/api/auth/login", { method: "POST", headers }, env);

const me = (t: TestApp, cookie: string, headers: Record<string, string> = {}) =>
  t.app.request("/api/me", { headers: { cookie, ...headers } });

/** A session of another account, as somebody planting their own would hold. */
async function someoneElses(t: TestApp, name: string): Promise<string> {
  const { user } = await addUserWithToken(t.ctx, name);
  return (await createSession(t.ctx.router.system(), user.id)).value;
}

describe("the session cookie where public_origin is https (T-635)", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await makeTestApp(
      "shared",
      { publicOrigin: ORIGIN },
      { sse: { heartbeatMs: 20 } },
    );
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("is a Secure __Host- cookie though no proxy says https", async () => {
    for (const env of [{}, fromPeer("127.0.0.1"), fromPeer("10.9.9.9")]) {
      const res = await login(t, env);
      const line = setCookieFor(res, "__Host-todou_session");
      expect(attributesOf(line)).toEqual(HOST_ATTRIBUTES);
      expect(res.headers.getSetCookie()).toHaveLength(1);
      expect((await me(t, pairOf(line))).status).toBe(200);
    }
  });

  it("does not take a session from the unprefixed name", async () => {
    const planted = `todou_session=${await someoneElses(t, "planter")}`;
    expect((await me(t, planted)).status).toBe(401);

    const own = await t.login();
    for (const jar of [`${planted}; ${own}`, `${own}; ${planted}`]) {
      const res = await me(t, jar);
      expect(((await res.json()) as { login: string }).login).toBe("user");
    }
  });

  it("is deleted by logout with the attributes a browser asks of the name", async () => {
    const cookie = await t.login();
    const out = await t.app.request("/api/auth/logout", {
      method: "POST",
      headers: { cookie },
    });
    const line = setCookieFor(out, "__Host-todou_session");
    expect(line).toContain("Max-Age=0");
    expect(attributesOf(line)).toEqual(["Path=/", "Secure"]);
    expect((await me(t, cookie)).status).toBe(401);
  });

  it("ends the unprefixed session a browser still held when it signs in", async () => {
    const db = t.ctx.router.system();
    const left = await someoneElses(t, "upgraded");
    expect(await validateSession(db, left)).not.toBeNull();

    const res = await login(t, {}, { cookie: `todou_session=${left}` });
    expect(await validateSession(db, left)).toBeNull();
    expect(setCookieFor(res, "todou_session")).toContain("Max-Age=0");
    const fresh = pairOf(setCookieFor(res, "__Host-todou_session"));
    expect((await me(t, fresh)).status).toBe(200);
  });

  it("keeps an event stream open across re-checks", async () => {
    const cookie = await t.login();
    const res = await t.app.request("/api/events", { headers: { cookie } });
    expect(res.status).toBe(200);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const ended = (async () => {
      while (!(await reader.read()).done) {
        // Only the end matters.
      }
      return "ended";
    })();
    expect(await Promise.race([ended, delay(300).then(() => "open")])).toBe(
      "open",
    );
    await reader.cancel();
  });
});

describe("the session cookie elsewhere (T-635)", () => {
  it("follows a trusted proxy's https, request by request", async () => {
    const t = await makeTestApp();
    try {
      const https = { "X-Forwarded-Proto": "https" };
      const peer = fromPeer("127.0.0.1");
      const proxied = await login(t, peer, https);
      const prefixed = pairOf(setCookieFor(proxied, "__Host-todou_session"));
      expect(prefixed).not.toBe("");
      const plain = await login(t, peer);
      const bare = setCookieFor(plain, "todou_session");
      expect(attributesOf(bare)).toEqual([
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
      ]);

      const status = async (cookie: string, headers = {}) =>
        (
          await t.app.request(
            "/api/me",
            { headers: { cookie, ...headers } },
            peer,
          )
        ).status;
      expect(await status(prefixed, https)).toBe(200);
      expect(await status(pairOf(bare))).toBe(200);
      expect(await status(pairOf(bare), https)).toBe(401);
    } finally {
      await t.cleanup();
    }
  });

  it("keeps the bare name when cookie_secure = false overrides an https origin", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: ORIGIN,
      extraToml: "[auth]\ncookie_secure = false",
    });
    try {
      const line = setCookieFor(await login(t), "todou_session");
      expect(attributesOf(line)).toEqual([
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
      ]);
      expect((await me(t, pairOf(line))).status).toBe(200);
    } finally {
      await t.cleanup();
    }
  });

  it("does not turn Secure on for an http public_origin", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: "http://todou.example",
    });
    try {
      const line = setCookieFor(await login(t), "todou_session");
      expect(attributesOf(line)).toEqual([
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
      ]);
    } finally {
      await t.cleanup();
    }
  });
});

describe("the oidc flow cookie where public_origin is https (T-635)", () => {
  let idp: StubIssuer;
  let t: TestApp;

  beforeAll(async () => {
    idp = await startStubIssuer("todou-test");
    idp.idTokenClaims = { preferred_username: "alice" };
    t = await makeTestApp("shared", {
      publicOrigin: ORIGIN,
      extraToml: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        `issuer = "${idp.origin}"`,
        'client_id = "todou-test"',
        'client_secret = "test-secret"',
      ].join("\n"),
    });
  });

  afterAll(async () => {
    await t.cleanup();
    await idp.close();
  });

  const start = async () => {
    const res = await t.app.request("/api/auth/login/oidc");
    const location = new URL(res.headers.get("location") ?? "");
    return {
      line: setCookieFor(res, "__Host-todou_oidc"),
      state: location.searchParams.get("state") ?? "",
    };
  };

  const callback = (state: string, cookie: string) =>
    t.app.request(
      `/api/auth/callback?code=c&state=${encodeURIComponent(state)}`,
      { headers: { cookie } },
    );

  it("is a Secure __Host- cookie, deleted by the callback", async () => {
    const flow = await start();
    expect(attributesOf(flow.line)).toEqual(HOST_ATTRIBUTES);
    const done = await callback(flow.state, pairOf(flow.line));
    expect(done.headers.get("location")).toBe("/");
    expect(attributesOf(setCookieFor(done, "__Host-todou_session"))).toEqual(
      HOST_ATTRIBUTES,
    );
    const cleared = setCookieFor(done, "__Host-todou_oidc");
    expect(cleared).toContain("Max-Age=0");
    expect(attributesOf(cleared)).toEqual(["Path=/", "Secure"]);
  });

  it("does not finish a flow carried under the unprefixed name", async () => {
    const flow = await start();
    const planted = pairOf(flow.line).replace("__Host-", "");
    const done = await callback(flow.state, planted);
    expect(done.headers.get("location")).toBe(
      "/login?error=state_mismatch&provider=oidc",
    );
    expect(setCookieFor(done, "__Host-todou_session")).toBeUndefined();
  });
});

describe("the startup warning about cookie_secure = false (T-1032)", () => {
  const WARNING =
    "auth.cookie_secure is false while http.public_origin is https: the session cookie also travels over plain http, and another host on the same domain can replace it — remove the setting unless people sign in at a plain http address";

  const toml = (origin: string | null, ...auth: string[]) =>
    [
      "[auth]",
      ...auth,
      "[http]",
      ...(origin === null ? [] : [`public_origin = "${origin}"`]),
    ].join("\n");
  const warningsFor = (tomlSource: string) =>
    cookieWarnings(loadConfig({ tomlSource, env: {} }));

  it("is given for an https public_origin, and only then", () => {
    const off = "cookie_secure = false";
    expect(warningsFor(toml(ORIGIN, off))).toEqual([WARNING]);
    expect(warningsFor(toml("http://todou.example", off))).toEqual([]);
    expect(warningsFor(toml(null, off))).toEqual([]);
    expect(warningsFor(toml(ORIGIN))).toEqual([]);
    expect(warningsFor(toml(ORIGIN, "cookie_secure = true"))).toEqual([]);
  });

  it("is not given in forward mode, which has no session cookie", () => {
    expect(
      warningsFor(
        toml(
          ORIGIN,
          'mode = "forward"',
          "cookie_secure = false",
          "[auth.forward]",
          'user_header = "Remote-User"',
        ),
      ),
    ).toEqual([]);
  });

  it("reaches stderr before the server touches its database", () => {
    const config = join(testTmpDir("todou-cookie-warning-"), "config.toml");
    // Nothing listens on port 1, so `serve` ends by itself.
    writeFileSync(
      config,
      `${toml(ORIGIN, "cookie_secure = false")}\n[database]\nsystem = "postgres://u@127.0.0.1:1/x"\n`,
    );
    const run = spawnSync(
      process.execPath,
      ["src/index.ts", "serve", "--config", config, "--port", "0"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    expect(run.stderr.split("\n")).toContain(WARNING);
    expect(run.status).toBe(1);
  });
});
