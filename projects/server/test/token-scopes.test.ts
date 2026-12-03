import type { TokenScope } from "@todou/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tokens } from "../src/db/system-schema.ts";
import { issueToken } from "../src/services/tokens.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Headers = Record<string, string>;
const bearer = (token: string): Headers => ({
  authorization: `Bearer ${token}`,
});

/** PATCH /me/tokens/{id}, and the auth scope it can grant (T-640). */
describe("changing a token's scopes", () => {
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

  const patch = (id: number, headers: Headers, scopes: unknown) =>
    t.app.request(`/api/me/tokens/${id}`, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ scopes }),
    });
  const issueVia = (headers: Headers, name: string) =>
    t.app.request("/api/me/tokens", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
  const mine = (name: string, scopes: TokenScope[] = []) =>
    issueToken(t.ctx.router.system(), sessionUserId, { name, scopes });
  const storedScopes = async (id: number) =>
    (
      await t.ctx.router
        .system()
        .select({ scopes: tokens.scopes })
        .from(tokens)
        .where(eq(tokens.id, id))
    )[0]?.scopes;

  it("gives a token auth from a session, after which it can issue tokens", async () => {
    const plain = await mine("plain");
    expect((await issueVia(bearer(plain.token), "refused")).status).toBe(403);

    const res = await patch(plain.id, { cookie }, ["auth"]);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: plain.id, scopes: ["auth"] });
    expect((await issueVia(bearer(plain.token), "allowed")).status).toBe(201);
  });

  it("will not let a token without auth give itself auth", async () => {
    const plain = await mine("climber", ["agents:act"]);
    const res = await patch(plain.id, bearer(plain.token), ["auth"]);
    expect(res.status).toBe(403);
    expect((await json(res)).error.code).toBe("scope_required");
    expect(await storedScopes(plain.id)).toEqual(["agents:act"]);
  });

  it("lets a token with auth drop its own, after which it is refused", async () => {
    const scoped = await mine("dropper", ["auth"]);
    const res = await patch(scoped.id, bearer(scoped.token), []);
    expect(res.status).toBe(200);
    expect((await json(res)).scopes).toEqual([]);
    const list = await t.app.request("/api/me/tokens", {
      headers: bearer(scoped.token),
    });
    expect(list.status).toBe(403);
    expect((await json(list)).error.code).toBe("scope_required");
  });

  it("finds no token of someone else's, nor a revoked one of mine", async () => {
    const alice = await addUserWithToken(t.ctx, "alice");
    const [theirs] = await t.ctx.router
      .system()
      .select({ id: tokens.id })
      .from(tokens)
      .where(eq(tokens.userId, alice.user.id));
    const res = await patch(theirs?.id ?? 0, { cookie }, ["auth"]);
    expect(res.status).toBe(404);
    expect(await storedScopes(theirs?.id ?? 0)).toEqual([]);

    const gone = await mine("gone");
    await t.app.request(`/api/me/tokens/${gone.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect((await patch(gone.id, { cookie }, ["auth"])).status).toBe(404);
  });

  it("refuses agents:create without agents:act", async () => {
    const token = await mine("half");
    const res = await patch(token.id, { cookie }, ["agents:create"]);
    expect(res.status).toBe(422);
    expect(await storedScopes(token.id)).toEqual([]);
  });

  it("stores and returns the scopes deduplicated, in TOKEN_SCOPES order", async () => {
    const token = await mine("messy");
    const res = await patch(token.id, { cookie }, [
      "auth",
      "agents:create",
      "auth",
      "agents:act",
    ]);
    const expected = ["agents:act", "agents:create", "auth"];
    expect((await json(res)).scopes).toEqual(expected);
    expect(await storedScopes(token.id)).toEqual(expected);
  });

  // The card's own report: a leaked short-lived token minted a lasting one.
  describe("the reported leak", () => {
    it("cannot mint a token from a 60-second token with no scopes", async () => {
      const leaked = await issueToken(t.ctx.router.system(), sessionUserId, {
        name: "leaked",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      const before = await t.ctx.router.system().select().from(tokens);
      const res = await t.app.request("/api/me/tokens", {
        method: "POST",
        headers: {
          ...bearer(leaked.token),
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "forever", expires_at: null }),
      });
      expect(res.status).toBe(403);
      expect((await json(res)).error.code).toBe("scope_required");
      const after = await t.ctx.router.system().select().from(tokens);
      expect(after).toHaveLength(before.length);
    });

    it("cannot approve a CLI login without auth; a token with auth can", async () => {
      const created = await json(
        await t.app.request("/api/auth/cli/requests", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "cli @ elsewhere" }),
        }),
      );
      const approve = (headers: Headers) =>
        t.app.request(
          `/api/auth/cli/requests/by-code/${created.code}/approve`,
          {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ target: { kind: "me" } }),
          },
        );
      const poll = async () =>
        json(
          await t.app.request(`/api/auth/cli/requests/${created.id}/poll`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ poll_secret: created.poll_secret }),
          }),
        );

      const plain = await mine("no-auth");
      const refused = await approve(bearer(plain.token));
      expect(refused.status).toBe(403);
      expect((await json(refused)).error.code).toBe("scope_required");
      expect(await poll()).toEqual({ status: "pending" });

      const scoped = await mine("with-auth", ["auth"]);
      expect((await approve(bearer(scoped.token))).status).toBe(200);
      expect((await poll()).status).toBe("approved");
    });
  });
});
