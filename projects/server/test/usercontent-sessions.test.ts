import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashToken } from "../src/auth/pat.ts";
import { destroySession } from "../src/auth/session.ts";
import { tokens, usercontentSessions, users } from "../src/db/system-schema.ts";
import type { StreamCredential } from "../src/events/stream-credential.ts";
import {
  mintTicket,
  redeemTicket,
  SESSION_TTL_MS,
  sessionUser,
  TICKET_TTL_MS,
} from "../src/usercontent/sessions.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

/** T-873 design 4.3: a frame's ticket and the session it becomes. */
describe("user content tickets and sessions", () => {
  let t: TestApp;
  let adminId: number;
  const card = { projectId: 2, number: 873 };
  const otherCards = [
    { projectId: 3, number: 873 },
    { projectId: 2, number: 874 },
  ];

  beforeAll(async () => {
    t = await makeTestApp("shared");
    const cookie = await t.login();
    const me = await t.app.request("/api/me", { headers: { cookie } });
    adminId = ((await me.json()) as { id: number }).id;
  });

  afterAll(async () => {
    await t.cleanup();
  });

  /** A fresh todou login, as the credential `/view` would record. */
  const freshSession = async () => {
    const cookie = await t.login();
    const value = cookie.slice(cookie.indexOf("=") + 1);
    return {
      value,
      credential: { kind: "session", hash: hashToken(value) } as const,
    };
  };

  const mint = async (
    credential: StreamCredential,
    userId = adminId,
    now = Date.now(),
    on = card,
  ) =>
    mintTicket(
      t.ctx,
      credential,
      { ...on, userId, landingPath: "/index.html" },
      now,
    );

  const rows = () => t.ctx.router.system().select().from(usercontentSessions);

  it("redeems a ticket once", async () => {
    const { credential } = await freshSession();
    const ticket = await mint(credential);
    const first = await redeemTicket(t.ctx, ticket, card, null);
    expect(first).toEqual({
      token: expect.any(String),
      landingPath: "/index.html",
    });
    expect(await redeemTicket(t.ctx, ticket, card, null)).toBeNull();
    expect((await sessionUser(t.ctx, first?.token ?? "", card))?.id).toBe(
      adminId,
    );
  });

  it("takes a ticket for 60 seconds and a session for 12 hours", async () => {
    const { credential } = await freshSession();
    const at = Date.now();
    const late = await mint(credential, adminId, at);
    expect(await redeemTicket(t.ctx, late, card, null, at + 60_000)).toBeNull();
    expect(TICKET_TTL_MS).toBe(60_000);

    const ticket = await mint(credential, adminId, at);
    const redeemed = await redeemTicket(t.ctx, ticket, card, null, at + 59_000);
    const token = redeemed?.token ?? "";
    expect(token).not.toBe("");
    const end = at + 59_000 + 12 * 60 * 60_000;
    expect(SESSION_TTL_MS).toBe(12 * 60 * 60_000);
    expect((await sessionUser(t.ctx, token, card, end - 1_000))?.id).toBe(
      adminId,
    );
    expect(await sessionUser(t.ctx, token, card, end)).toBeNull();
  });

  it("lets exactly one of two concurrent redemptions through", async () => {
    const { credential } = await freshSession();
    const ticket = await mint(credential);
    const results = await Promise.all([
      redeemTicket(t.ctx, ticket, card, null),
      redeemTicket(t.ctx, ticket, card, null),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it("refuses a ticket on another card's host, and keeps it", async () => {
    const { credential } = await freshSession();
    const ticket = await mint(credential);
    for (const other of otherCards) {
      expect(await redeemTicket(t.ctx, ticket, other, null)).toBeNull();
    }
    const redeemed = await redeemTicket(t.ctx, ticket, card, null);
    expect(redeemed).not.toBeNull();
    for (const other of otherCards) {
      expect(await sessionUser(t.ctx, redeemed?.token ?? "", other)).toBeNull();
    }
  });

  describe("follows the todou credential", () => {
    const sessionOn = async (credential: StreamCredential, userId: number) => {
      const ticket = await mint(credential, userId);
      const redeemed = await redeemTicket(t.ctx, ticket, card, null);
      if (redeemed === null) throw new Error("redeem failed");
      return redeemed.token;
    };

    it("ends with the login it came from", async () => {
      const { value, credential } = await freshSession();
      const token = await sessionOn(credential, adminId);
      expect((await sessionUser(t.ctx, token, card))?.id).toBe(adminId);
      await destroySession(t.ctx.router.system(), value);
      expect(await sessionUser(t.ctx, token, card)).toBeNull();
    });

    it("ends with a revoked token", async () => {
      const holder = await addUserWithToken(t.ctx, "uc-pat");
      const pat = holder.headers.authorization.slice("Bearer ".length);
      const token = await sessionOn(
        { kind: "pat", hash: hashToken(pat), actingAs: false },
        holder.user.id,
      );
      expect((await sessionUser(t.ctx, token, card))?.id).toBe(holder.user.id);
      await t.ctx.router
        .system()
        .update(tokens)
        .set({ revokedAt: new Date() })
        .where(eq(tokens.tokenHash, hashToken(pat)));
      expect(await sessionUser(t.ctx, token, card)).toBeNull();
    });

    it("ends acting as an agent once the token loses agents:act (T-640)", async () => {
      const holder = await addUserWithToken(t.ctx, "uc-holder", {
        scopes: ["agents:act", "auth"],
      });
      const agent = await addUserWithToken(t.ctx, "uc-holder-bot", {
        kind: "machine",
        ownerId: holder.user.id,
      });
      const pat = holder.headers.authorization.slice("Bearer ".length);
      const hash = hashToken(pat);
      const acting = await sessionOn(
        { kind: "pat", hash, actingAs: true },
        agent.user.id,
      );
      const own = await sessionOn(
        { kind: "pat", hash, actingAs: false },
        holder.user.id,
      );
      expect((await sessionUser(t.ctx, acting, card))?.id).toBe(agent.user.id);

      const [row] = await t.ctx.router
        .system()
        .select({ id: tokens.id })
        .from(tokens)
        .where(eq(tokens.tokenHash, hash));
      const res = await t.app.request(`/api/me/tokens/${row?.id}`, {
        method: "PATCH",
        headers: { ...holder.headers, "content-type": "application/json" },
        body: JSON.stringify({ scopes: ["auth"] }),
      });
      expect(res.status).toBe(200);
      expect(await sessionUser(t.ctx, acting, card)).toBeNull();
      expect((await sessionUser(t.ctx, own, card))?.id).toBe(holder.user.id);
    });

    it("ends with a disabled account, which is all forward mode has", async () => {
      const holder = await addUserWithToken(t.ctx, "uc-forward");
      const token = await sessionOn({ kind: "identity" }, holder.user.id);
      expect((await sessionUser(t.ctx, token, card))?.id).toBe(holder.user.id);
      await t.ctx.router
        .system()
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, holder.user.id));
      expect(await sessionUser(t.ctx, token, card)).toBeNull();
    });
  });

  it("replaces the session a frame already held on this card", async () => {
    const { credential } = await freshSession();
    const old = await redeemTicket(t.ctx, await mint(credential), card, null);
    const elsewhere = otherCards[1] as (typeof otherCards)[1];
    const foreign = await redeemTicket(
      t.ctx,
      await mint(credential, adminId, Date.now(), elsewhere),
      elsewhere,
      null,
    );
    const oldToken = old?.token ?? "";
    const foreignToken = foreign?.token ?? "";

    const next = await redeemTicket(
      t.ctx,
      await mint(credential),
      card,
      oldToken,
    );
    expect(next).not.toBeNull();
    // Another card's cookie is not this host's to end.
    await redeemTicket(t.ctx, await mint(credential), card, foreignToken);

    // A frame opened beside this one may still be on its way to its file.
    const at = Date.now();
    const holder = async (token: string, on: typeof card, now: number) =>
      (await sessionUser(t.ctx, token, on, now))?.id;
    expect(await holder(oldToken, card, at)).toBe(adminId);
    const later = at + TICKET_TTL_MS;
    expect(await holder(oldToken, card, later)).toBeUndefined();
    expect(await holder(next?.token ?? "", card, later)).toBe(adminId);
    expect(await holder(foreignToken, elsewhere, later)).toBe(adminId);
  });

  it("gives a session no more time by replacing it", async () => {
    const { credential } = await freshSession();
    const at = Date.now();
    const old = await redeemTicket(
      t.ctx,
      await mint(credential),
      card,
      null,
      at - SESSION_TTL_MS + 1_000,
    );
    const token = old?.token ?? "";
    await redeemTicket(t.ctx, await mint(credential), card, token, at);
    expect(await sessionUser(t.ctx, token, card, at)).not.toBeNull();
    expect(await sessionUser(t.ctx, token, card, at + 1_000)).toBeNull();
  });

  it("sweeps expired rows when it mints, and only those", async () => {
    const { credential } = await freshSession();
    const at = Date.now();
    const stale = await mint(credential, adminId, at - 2 * TICKET_TTL_MS);
    const live = await mint(credential, adminId, at - TICKET_TTL_MS / 2);
    await mint(credential, adminId, at);
    const hashes = (await rows()).map((r) => r.ticketHash);
    expect(hashes).not.toContain(hashToken(stale));
    expect(hashes).toContain(hashToken(live));
  });

  it("stores neither a ticket nor a cookie in the clear", async () => {
    const { credential } = await freshSession();
    const ticket = await mint(credential);
    const pending = await mint(credential);
    const redeemed = await redeemTicket(t.ctx, ticket, card, null);
    const dump = JSON.stringify(await rows());
    expect(dump).not.toContain(pending);
    expect(dump).not.toContain(redeemed?.token);
    expect(dump).toContain(hashToken(pending));
  });
});
