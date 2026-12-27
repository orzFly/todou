import { OpenAPIHono } from "@hono/zod-openapi";
import { SSE_BATCH_ITEM_EVENT } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { identityHeaders } from "../src/auth/middleware.ts";
import { createSession, validateSession } from "../src/auth/session.ts";
import type { AppContext } from "../src/bootstrap.ts";
import { type Config, loadConfig } from "../src/config.ts";
import {
  clientAddress,
  peerTrust,
  type RequestLike,
  requestHost,
  requestHostname,
  requestProto,
  selfHosts,
} from "../src/http/proxy.ts";
import { batchRoutes } from "../src/routes/batch.ts";
import {
  addUserWithToken,
  makeTestApp,
  type TestApp,
  testConfig,
} from "./helpers.ts";

/** A request that reaches the app through the (fake) node socket. */
const fromPeer = (remoteAddress: string) => ({
  incoming: { socket: { remoteAddress } },
});
const PROXY = fromPeer("127.0.0.1");
const STRANGER = fromPeer("10.9.9.9");

type Item = { status: number; body: { login?: string } };

/** What `/me` answers in a batch, as JSON and as an event stream. */
async function meInBatch(
  t: TestApp,
  env: unknown,
  headers: Record<string, string>,
): Promise<{ json: Item; stream: Item }> {
  const post = (accept: string) =>
    t.app.request(
      "/api/batch",
      {
        method: "POST",
        headers: { "content-type": "application/json", accept, ...headers },
        body: JSON.stringify({ requests: [{ url: "/me" }] }),
      },
      env,
    );
  const envelope = (await (await post("application/json")).json()) as {
    responses: [Item];
  };
  const text = await (await post("text/event-stream")).text();
  const frame = new RegExp(`^event: ${SSE_BATCH_ITEM_EVENT}\ndata: (.+)$`, "m");
  return {
    json: envelope.responses[0],
    stream: JSON.parse(frame.exec(text)?.[1] ?? "null") as Item,
  };
}

const meDirect = (t: TestApp, env: unknown, headers: Record<string, string>) =>
  t.app.request("/api/me", { headers }, env);

/** The browser's jar after `Set-Cookie`: "name=value; …", deletions gone. */
function jarAfter(res: Response, before = ""): string {
  const jar = new Map(
    before
      .split("; ")
      .filter((pair) => pair !== "")
      .map((pair) => pair.split("=") as [string, string]),
  );
  for (const line of res.headers.getSetCookie()) {
    const [name = "", value = ""] = (line.split(";")[0] ?? "").split("=");
    if (line.includes("Max-Age=0")) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

describe("a session cookie in a batch (T-1124)", () => {
  let t: TestApp;

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    t = await makeTestApp();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.cleanup();
  });

  const login = (env: unknown, headers: Record<string, string>) =>
    t.app.request("/api/auth/login", { method: "POST", headers }, env);

  it.each<[string, unknown, Record<string, string>, string]>([
    [
      "a trusted proxy that ends TLS",
      PROXY,
      { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "todou.example" },
      "__Host-todou_session",
    ],
    [
      "two trusted proxies, the outer one ending TLS",
      PROXY,
      { "X-Forwarded-Proto": "https, http" },
      "__Host-todou_session",
    ],
    [
      "a trusted proxy that speaks plain http",
      PROXY,
      { "X-Forwarded-Proto": "http" },
      "todou_session",
    ],
    [
      "a proxy that sends only Forwarded",
      PROXY,
      { Forwarded: "for=192.0.2.1;proto=https;host=todou.example" },
      "todou_session",
    ],
    [
      "a proxy trusted_proxies does not list",
      STRANGER,
      { "X-Forwarded-Proto": "https" },
      "todou_session",
    ],
    ["no proxy at all", fromPeer("192.168.1.20"), {}, "todou_session"],
  ])("signs in behind %s", async (_label, env, headers, name) => {
    const cookie = jarAfter(await login(env, headers));
    expect(cookie.split("=")[0]).toBe(name);
    expect((await meDirect(t, env, { ...headers, cookie })).status).toBe(200);
    const { json, stream } = await meInBatch(t, env, { ...headers, cookie });
    expect(json).toMatchObject({ status: 200, body: { login: "user" } });
    expect(stream).toEqual({ index: 0, ...json });
  });

  it("is not read from a name another host on the domain can set", async () => {
    const { user } = await addUserWithToken(t.ctx, "planter");
    const { value } = await createSession(t.ctx.router.system(), user.id);
    const https = { "X-Forwarded-Proto": "https" };
    const planted = { ...https, cookie: `todou_session=${value}` };
    expect((await meDirect(t, PROXY, planted)).status).toBe(401);
    const { json, stream } = await meInBatch(t, PROXY, planted);
    expect([json.status, stream.status]).toEqual([401, 401]);

    const own = jarAfter(await login(PROXY, https));
    for (const cookie of [
      `${planted.cookie}; ${own}`,
      `${own}; ${planted.cookie}`,
    ]) {
      const both = await meInBatch(t, PROXY, { ...https, cookie });
      expect([both.json.body.login, both.stream.body.login]).toEqual([
        "user",
        "user",
      ]);
    }
  });

  it("signs in a browser that still holds v0.6.8's cookie, and leaves one", async () => {
    const db = t.ctx.router.system();
    const { user } = await addUserWithToken(t.ctx, "upgraded");
    const { value: old } = await createSession(db, user.id);
    const https = { "X-Forwarded-Proto": "https" };
    const before = `todou_session=${old}`;
    const cookie = jarAfter(
      await login(PROXY, { ...https, cookie: before }),
      before,
    );
    expect(cookie).toMatch(/^__Host-todou_session=[^;]+$/);
    expect(await validateSession(db, old)).toBeNull();
    const { json, stream } = await meInBatch(t, PROXY, { ...https, cookie });
    expect([json.status, stream.status]).toEqual([200, 200]);
  });
});

describe("a forward identity in a batch (T-1124)", () => {
  let t: TestApp;

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    t = await makeTestApp("shared", {
      extraToml: [
        "[auth]",
        'mode = "forward"',
        "[auth.forward]",
        'user_header = "X-Forwarded-Preferred-Username"',
        'subject_header = "X-Forwarded-User"',
        'name_header = "X-Forwarded-Name"',
        'email_header = "X-Forwarded-Email"',
        'groups_header = "X-Forwarded-Groups"',
        'allowed_groups = ["ops"]',
        'allowed_email_domains = ["corp.example"]',
      ].join("\n"),
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.cleanup();
  });

  const alice = {
    "X-Forwarded-Preferred-Username": "alice",
    "X-Forwarded-User": "sub-alice",
    "X-Forwarded-Name": "Alice",
    "X-Forwarded-Email": "alice@corp.example",
    "X-Forwarded-Groups": "everyone,ops",
    "X-Forwarded-Proto": "https",
  };
  const without = (name: keyof typeof alice) =>
    Object.fromEntries(Object.entries(alice).filter(([key]) => key !== name));

  it.each<[string, unknown, Record<string, string>, number]>([
    ["every header the settings name", PROXY, alice, 200],
    ["no stable id", PROXY, without("X-Forwarded-User"), 401],
    ["no group", PROXY, without("X-Forwarded-Groups"), 403],
    ["no address", PROXY, without("X-Forwarded-Email"), 403],
    ["headers the client wrote itself", STRANGER, alice, 401],
  ])("is what it is outside one: %s", async (_label, env, headers, status) => {
    expect((await meDirect(t, env, headers)).status).toBe(status);
    const { json, stream } = await meInBatch(t, env, headers);
    expect([json.status, stream.status]).toEqual([status, status]);
  });
});

describe("the headers an identity is resolved from (T-1124)", () => {
  const names = (...auth: string[]) =>
    identityHeaders(
      loadConfig({ tomlSource: ["[auth]", ...auth].join("\n"), env: {} }),
    );
  const always = ["cookie", "authorization", "x-todou-act-as"];

  it("leaves out the forward ones in another mode", () => {
    expect(names("[auth.forward]", 'user_header = "Remote-User"')).toEqual(
      always,
    );
  });

  it("leaves out a setting that is blank, which counts as unset", () => {
    expect(
      names(
        'mode = "forward"',
        "[auth.forward]",
        'user_header = "Remote-User"',
        'groups_header = ""',
      ),
    ).toEqual([...always, "Remote-User"]);
  });
});

/**
 * Every answer http/proxy.ts gives about a request. A function added there
 * belongs in here.
 */
const answers = (c: RequestLike, config: Config) => ({
  trust: peerTrust(c, config),
  proto: requestProto(c, config),
  host: requestHost(c, config),
  hostname: requestHostname(c, config),
  selfHosts: selfHosts(c, config),
  clientAddress: clientAddress(c, config),
});

describe("what a batched request says about where it came from (T-1124)", () => {
  const forwarded = {
    host: "internal.example:8637",
    "X-Forwarded-Proto": "https",
    "X-Forwarded-Host": "todou.example",
    "X-Forwarded-For": "192.0.2.7, 198.51.100.9",
  };

  it.each<[string, unknown, Record<string, string>]>([
    ["a trusted proxy", PROXY, forwarded],
    ["a trusted proxy that adds nothing", PROXY, { host: "todou.example" }],
    ["a peer that wrote the headers itself", STRANGER, forwarded],
    ["no socket", {}, forwarded],
  ])("is what its envelope says: %s", async (_label, env, headers) => {
    const config = testConfig("shared", { publicOrigin: "http://a.example" });
    let outer: ReturnType<typeof answers> | undefined;
    const inner: ReturnType<typeof answers>[] = [];
    const sent: string[] = [];
    const app = new OpenAPIHono<{ Variables: { appCtx: AppContext } }>();
    app.use("*", async (c, next) => {
      c.set("appCtx", { config } as AppContext);
      outer = answers(c, config);
      await next();
    });
    app.route(
      "/api",
      batchRoutes(() => ({
        fetch: (request: Request, itemEnv?: unknown) => {
          sent.push(...request.headers.keys());
          inner.push(
            answers(
              {
                req: {
                  header: (name) => request.headers.get(name) ?? undefined,
                  url: request.url,
                },
                env: itemEnv,
              },
              config,
            ),
          );
          return Response.json({});
        },
      })),
    );
    await app.request(
      "/api/batch",
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ requests: [{ url: "/me" }, { url: "/x" }] }),
      },
      env as Record<string, unknown>,
    );
    expect(outer).toBeDefined();
    expect(inner).toEqual([outer, outer]);
    // Settled once, on the envelope: nothing is left for an item to believe.
    expect(sent.filter((name) => /forwarded|^host$/.test(name))).toEqual([]);
  });
});
