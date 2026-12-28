import { ACT_AS_HEADER } from "@todou/shared";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tokens, users } from "../src/db/system-schema.ts";
import { issueToken } from "../src/services/tokens.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Headers = Record<string, string>;
const jsonHeaders = { "content-type": "application/json" };

/**
 * An agent stops while its owner is disabled, without its own row or tokens
 * being touched (T-909). The owner's `disabled_at` is written straight to
 * the database: this file is about who honours it, not who sets it.
 */
describe("an agent whose owner is disabled", () => {
  let t: TestApp;
  let cookie: string;
  let adminId: number;
  /** The instance admin's token with agents:act. */
  let adminActs: Headers;
  let fixture = 0;

  beforeAll(async () => {
    t = await makeTestApp();
    // The single-mode built-in account: the first human, so instance admin.
    cookie = await t.login();
    adminId = (
      await json(await t.app.request("/api/me", { headers: { cookie } }))
    ).id;
    const token = await issueToken(t.ctx.router.system(), adminId, {
      name: "admin-acts",
      scopes: ["agents:act"],
    });
    adminActs = { authorization: `Bearer ${token.token}` };
  });

  afterAll(async () => {
    await t.cleanup();
  });

  /** A fresh owner, with a token that may act as their agents, and one agent. */
  async function ownerWithAgent() {
    const n = ++fixture;
    const owner = await addUserWithToken(t.ctx, `owner-${n}`, {
      scopes: ["agents:act"],
    });
    const agent = await addUserWithToken(t.ctx, `owned-bot-${n}`, {
      kind: "machine",
      ownerId: owner.user.id,
    });
    return { owner, agent };
  }

  const setDisabled = (userId: number, at: Date | null) =>
    t.ctx.router
      .system()
      .update(users)
      .set({ disabledAt: at })
      .where(eq(users.id, userId));

  const me = (headers: Headers) => t.app.request("/api/me", { headers });
  const actAs = (headers: Headers, login: string) =>
    me({ ...headers, [ACT_AS_HEADER]: login });
  const issueFor = (agentId: number) =>
    t.app.request(`/api/agents/${agentId}/tokens`, {
      method: "POST",
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ name: "issued-by-admin" }),
    });

  async function cliRequest(name: string) {
    const res = await t.app.request("/api/auth/cli/requests", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name }),
    });
    expect(res.status).toBe(201);
    return json(res);
  }
  const approve = (code: string, agentId: number) =>
    t.app.request(`/api/auth/cli/requests/by-code/${code}/approve`, {
      method: "POST",
      headers: { ...jsonHeaders, cookie },
      body: JSON.stringify({ target: { kind: "agent", id: agentId } }),
    });
  const poll = (id: number, secret: string) =>
    t.app.request(`/api/auth/cli/requests/${id}/poll`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ poll_secret: secret }),
    });

  it("refuses the agent's own token, and takes it back once the owner is enabled", async () => {
    const { owner, agent } = await ownerWithAgent();
    await setDisabled(owner.user.id, new Date());
    expect((await me(agent.headers)).status).toBe(401);

    await setDisabled(owner.user.id, null);
    const back = await me(agent.headers);
    expect(back.status).toBe(200);
    expect((await json(back)).login).toBe(agent.user.login);
  });

  it("refuses an instance admin acting as it, with the agent-disabled message", async () => {
    const { owner, agent } = await ownerWithAgent();
    await setDisabled(owner.user.id, new Date());
    const res = await actAs(adminActs, agent.user.login);
    expect(res.status).toBe(401);
    expect((await json(res)).error.message).toBe(
      `agent "${agent.user.login}" is deactivated`,
    );
    // The owner's own token fails before act-as is even asked.
    expect((await actAs(owner.headers, agent.user.login)).status).toBe(401);
  });

  it("refuses to issue it a token, naming the owner", async () => {
    const { owner, agent } = await ownerWithAgent();
    await setDisabled(owner.user.id, new Date());
    const res = await issueFor(agent.user.id);
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe(
      `agent's owner "${owner.user.login}" is deactivated`,
    );
  });

  it("denies a CLI login an instance admin approved for it, when the owner is disabled before collection", async () => {
    const { owner, agent } = await ownerWithAgent();
    const name = `cli @ ${agent.user.login}`;
    const created = await cliRequest(name);
    // Approved by the instance admin, not the owner: an approver who is the
    // owner is already caught by the approver-disabled check.
    expect((await approve(created.code, agent.user.id)).status).toBe(200);
    await setDisabled(owner.user.id, new Date());

    expect(await json(await poll(created.id, created.poll_secret))).toEqual({
      status: "denied",
    });
    const minted = await t.ctx.router
      .system()
      .select()
      .from(tokens)
      .where(and(eq(tokens.userId, agent.user.id), eq(tokens.name, name)));
    expect(minted).toHaveLength(1);
    expect(minted[0]?.revokedAt).not.toBeNull();
  });

  it("works throughout while the owner is not disabled", async () => {
    const { owner, agent } = await ownerWithAgent();
    expect((await me(agent.headers)).status).toBe(200);
    expect((await actAs(adminActs, agent.user.login)).status).toBe(200);
    expect((await actAs(owner.headers, agent.user.login)).status).toBe(200);
    expect((await issueFor(agent.user.id)).status).toBe(201);

    const name = `cli @ ${agent.user.login} (control)`;
    const created = await cliRequest(name);
    expect((await approve(created.code, agent.user.id)).status).toBe(200);
    expect(
      (await json(await poll(created.id, created.poll_secret))).status,
    ).toBe("approved");
    const live = await t.ctx.router
      .system()
      .select()
      .from(tokens)
      .where(
        and(
          eq(tokens.userId, agent.user.id),
          eq(tokens.name, name),
          isNull(tokens.revokedAt),
        ),
      );
    expect(live).toHaveLength(1);
  });
});
