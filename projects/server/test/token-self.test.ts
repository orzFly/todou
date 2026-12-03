import { ACT_AS_HEADER } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueToken } from "../src/services/tokens.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Headers = Record<string, string>;
const bearer = (token: string): Headers => ({
  authorization: `Bearer ${token}`,
});

/** GET /me/token, POST /me/token/rotate, DELETE /me/token (T-640). */
describe("the token a request was sent with", () => {
  let t: TestApp;
  let cookie: string;
  let sessionUserId: number;

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    const me = await t.app.request("/api/me", { headers: { cookie } });
    sessionUserId = (await json(me)).id;
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const current = (headers: Headers) =>
    t.app.request("/api/me/token", { headers });
  const rotate = (headers: Headers) =>
    t.app.request("/api/me/token/rotate", { method: "POST", headers });
  const revoke = (headers: Headers) =>
    t.app.request("/api/me/token", { method: "DELETE", headers });
  const whoami = (headers: Headers) => t.app.request("/api/me", { headers });

  it("reads itself without any scope", async () => {
    const alice = await addUserWithToken(t.ctx, "alice");
    const res = await current(alice.headers);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({
      name: "alice-token",
      scopes: [],
      revoked_at: null,
      holder: { id: alice.user.id, login: "alice" },
    });
    expect(alice.headers.authorization).toContain(body.prefix);
  });

  it("rotates in place: same row, new secret, old secret dead", async () => {
    const bob = await addUserWithToken(t.ctx, "bob", {
      scopes: ["agents:act"],
    });
    const before = await json(await current(bob.headers));

    const res = await rotate(bob.headers);
    expect(res.status).toBe(200);
    const rotated = await json(res);
    expect(rotated).toMatchObject({
      id: before.id,
      name: before.name,
      scopes: ["agents:act"],
      expires_at: null,
    });
    expect(rotated.prefix).not.toBe(before.prefix);
    expect(rotated.token.startsWith(rotated.prefix)).toBe(true);

    expect((await whoami(bob.headers)).status).toBe(401);
    expect((await whoami(bearer(rotated.token))).status).toBe(200);
    const after = await json(await current(bearer(rotated.token)));
    expect(after).toMatchObject({
      id: before.id,
      created_at: before.created_at,
      prefix: rotated.prefix,
    });
  });

  it("keeps the expiry, so rotating never extends a token's life", async () => {
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const short = await issueToken(t.ctx.router.system(), sessionUserId, {
      name: "short",
      expires_at: expires,
    });
    const rotated = await json(await rotate(bearer(short.token)));
    expect(rotated.expires_at).toBe(expires);
    const read = await json(await current(bearer(rotated.token)));
    expect(read.expires_at).toBe(expires);
  });

  it("leaves the row revocable by id, which revokes the new secret", async () => {
    const own = await issueToken(t.ctx.router.system(), sessionUserId, {
      name: "listed",
    });
    const rotated = await json(await rotate(bearer(own.token)));
    const res = await t.app.request(`/api/me/tokens/${own.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(res.status).toBe(204);
    expect((await whoami(bearer(rotated.token))).status).toBe(401);
  });

  it("lets exactly one of two concurrent rotations through", async () => {
    const carol = await addUserWithToken(t.ctx, "carol");
    const results = await Promise.all([
      rotate(carol.headers),
      rotate(carol.headers),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    const won = await json(results.find((r) => r.status === 200) as Response);
    expect((await whoami(bearer(won.token))).status).toBe(200);
  });

  it("revokes itself", async () => {
    const dave = await addUserWithToken(t.ctx, "dave");
    expect((await revoke(dave.headers)).status).toBe(204);
    expect((await whoami(dave.headers)).status).toBe(401);
  });

  it("serves an agent's own token, which has no other way in", async () => {
    const owner = await addUserWithToken(t.ctx, "erin");
    const bot = await addUserWithToken(t.ctx, "erin-bot", {
      kind: "machine",
      ownerId: owner.user.id,
    });
    expect((await json(await current(bot.headers))).holder.login).toBe(
      "erin-bot",
    );
    const rotated = await json(await rotate(bot.headers));
    expect((await whoami(bot.headers)).status).toBe(401);
    expect((await revoke(bearer(rotated.token))).status).toBe(204);
    expect((await whoami(bearer(rotated.token))).status).toBe(401);
  });

  it("refuses a session and an act-as request on all three routes", async () => {
    const owner = await addUserWithToken(t.ctx, "fay", {
      scopes: ["agents:act", "auth"],
    });
    await addUserWithToken(t.ctx, "fay-bot", {
      kind: "machine",
      ownerId: owner.user.id,
    });
    const callers: [string, Headers, string][] = [
      ["session", { cookie }, "this request was not authenticated"],
      [
        "act-as",
        { ...owner.headers, [ACT_AS_HEADER]: "fay-bot" },
        `${ACT_AS_HEADER} makes this request the agent's`,
      ],
    ];
    for (const [who, headers, message] of callers) {
      for (const send of [current, rotate, revoke]) {
        const res = await send(headers);
        expect(res.status, who).toBe(400);
        const { error } = await json(res);
        expect(error.code, who).toBe("no_token");
        expect(error.message, who).toContain(message);
      }
    }
    // Refused, not acted on: the token still works.
    expect((await whoami(owner.headers)).status).toBe(200);
  });
});
