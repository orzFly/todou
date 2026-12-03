import { ACT_AS_HEADER } from "@todou/shared";
import { count } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { projects } from "../src/db/system-schema.ts";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Headers = Record<string, string>;
type Person = {
  id: number;
  login: string;
  headers: Headers;
  agent: { id: number; login: string; headers: Headers };
};

const EVERYONE = { who: "everyone", per_user_limit: null };

/** Who may create projects, and how many (T-660). */
describe.each(PLACEMENTS)("project creation rules (%s)", (placement) => {
  let t: TestApp;
  let admin: Person;
  let people = 0;
  let slugs = 0;

  const sending = (headers: Headers): Headers => ({
    "content-type": "application/json",
    ...headers,
  });

  /** A person with an agent of their own, both holding tokens. */
  const person = async (
    opts: { instanceAdmin?: boolean } = {},
  ): Promise<Person> => {
    const login = `p${++people}`;
    const human = await addUserWithToken(t.ctx, login, {
      instanceAdmin: opts.instanceAdmin,
      scopes: opts.instanceAdmin ? ["agents:act"] : undefined,
    });
    const agent = await addUserWithToken(t.ctx, `${login}-bot`, {
      kind: "machine",
      ownerId: human.user.id,
    });
    return {
      id: human.user.id,
      login,
      headers: human.headers,
      agent: {
        id: agent.user.id,
        login: agent.user.login,
        headers: agent.headers,
      },
    };
  };

  const create = (headers: Headers, slug = `s${++slugs}`) =>
    t.app.request("/api/projects", {
      method: "POST",
      headers: sending(headers),
      body: JSON.stringify({ slug, name: slug }),
    });

  const created = async (headers: Headers): Promise<string> => {
    const res = await create(headers);
    expect(res.status).toBe(201);
    return (await json(res)).slug as string;
  };

  const mine = async (headers: Headers) => {
    const res = await t.app.request("/api/me/project-creation", { headers });
    expect(res.status).toBe(200);
    return json(res);
  };

  const putSettings = (body: unknown, headers: Headers = admin.headers) =>
    t.app.request("/api/admin/project-creation", {
      method: "PUT",
      headers: sending(headers),
      body: JSON.stringify(body),
    });

  const settle = async (body: unknown) => {
    expect((await putSettings(body)).status).toBe(200);
  };

  const limitPath = (ref: string | number) =>
    `/api/admin/users/${ref}/project-limit`;

  const putLimit = (
    ref: string | number,
    body: unknown,
    headers: Headers = admin.headers,
  ) =>
    t.app.request(limitPath(ref), {
      method: "PUT",
      headers: sending(headers),
      body: JSON.stringify(body),
    });

  const registryRows = async () =>
    (await t.ctx.router.system().select({ n: count() }).from(projects))[0]?.n;

  const expectRefusal = async (
    res: Response,
    code: string,
  ): Promise<{ message: string; details?: unknown }> => {
    expect(res.status).toBe(403);
    const { error } = await json(res);
    expect(error.code).toBe(code);
    return error;
  };

  beforeAll(async () => {
    t = await makeTestApp(placement);
    admin = await person({ instanceAdmin: true });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  // Every case states the rule it needs; this keeps one case's rule from
  // deciding the next one's outcome.
  afterEach(async () => {
    await settle(EVERYONE);
  });

  it("lets everyone create when no rule was ever set", async () => {
    const p = await person();
    await created(p.headers);
    await created(p.agent.headers);
    const free = { allowed: true, reason: null, limit: null, used: null };
    expect(await mine(p.headers)).toEqual(free);
    expect(await mine(p.agent.headers)).toEqual(free);
  });

  describe("the deployment-wide setting", () => {
    it("reads back what an instance admin stored", async () => {
      const read = () =>
        t.app.request("/api/admin/project-creation", {
          headers: admin.headers,
        });
      expect(await json(await read())).toEqual(EVERYONE);
      const stored = { who: "everyone", per_user_limit: 7 };
      const res = await putSettings(stored);
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual(stored);
      expect(await json(await read())).toEqual(stored);
    });

    it("is closed to everyone else, agents included", async () => {
      const p = await person();
      const actingAs = {
        ...admin.headers,
        [ACT_AS_HEADER]: p.agent.login,
      };
      for (const headers of [p.headers, p.agent.headers, actingAs]) {
        const read = await t.app.request("/api/admin/project-creation", {
          headers,
        });
        expect(read.status).toBe(403);
        expect((await putSettings(EVERYONE, headers)).status).toBe(403);
      }
    });

    it.each([
      { who: "admins", per_user_limit: 3 },
      { who: "everyone", per_user_limit: 0 },
      { who: "everyone", per_user_limit: 1001 },
      { who: "everyone", per_user_limit: 2.5 },
    ])("refuses %o", async (body) => {
      const res = await putSettings(body);
      expect(res.status).toBe(422);
      expect((await json(res)).error.code).toBe("validation_failed");
    });
  });

  it("instance admins only: everyone else is refused before anything is written", async () => {
    const p = await person();
    await settle({ who: "admins", per_user_limit: null });
    expect((await putLimit(p.login, { override: { limit: 5 } })).status).toBe(
      200,
    );
    const before = await registryRows();
    const slug = `s${++slugs}`;
    await expectRefusal(
      await create(p.headers, slug),
      "project_creation_restricted",
    );
    await expectRefusal(
      await create(p.agent.headers, slug),
      "project_creation_restricted",
    );
    expect(await registryRows()).toBe(before);
    expect(await mine(p.headers)).toEqual({
      allowed: false,
      reason: "admins_only",
      limit: null,
      used: null,
    });
    expect((await create(admin.headers, slug)).status).toBe(201);
    await created(admin.agent.headers);
  });

  it("a limit counts a person's projects and their agents' together", async () => {
    const p = await person();
    await settle({ who: "everyone", per_user_limit: 2 });
    const own = await created(p.headers);
    await created(p.agent.headers);

    const human = await expectRefusal(
      await create(p.headers),
      "project_limit_reached",
    );
    expect(human.details).toEqual({ limit: 2, used: 2 });
    expect(human.message).toBe(
      "project limit reached: you have 2 projects and the limit is 2",
    );
    const agent = await expectRefusal(
      await create(p.agent.headers),
      "project_limit_reached",
    );
    expect(agent.details).toEqual({ limit: 2, used: 2 });
    expect(agent.message).toBe(
      `project limit reached: ${p.login} and their agents have 2 projects and the limit is 2`,
    );
    expect(await mine(p.agent.headers)).toEqual({
      allowed: false,
      reason: "limit_reached",
      limit: 2,
      used: 2,
    });

    const removed = await t.app.request(`/api/projects/${own}`, {
      method: "DELETE",
      headers: p.headers,
    });
    expect(removed.status).toBe(204);
    expect(await mine(p.headers)).toEqual({
      allowed: true,
      reason: null,
      limit: 2,
      used: 1,
    });
    await created(p.headers);

    for (let i = 0; i < 3; i++) await created(admin.headers);

    await settle({ who: "everyone", per_user_limit: 1 });
    expect(await mine(p.headers)).toEqual({
      allowed: false,
      reason: "limit_reached",
      limit: 1,
      used: 2,
    });
  });

  describe("one person's own limit", () => {
    it("replaces the deployment's, and binds their agents too", async () => {
      const alice = await person();
      const bob = await person();
      expect(
        (await putLimit(alice.login, { override: { limit: 1 } })).status,
      ).toBe(200);
      await created(alice.headers);
      const refused = await expectRefusal(
        await create(alice.headers),
        "project_limit_reached",
      );
      expect(refused.details).toEqual({ limit: 1, used: 1 });
      expect(refused.message).toBe(
        "project limit reached: you have 1 project and the limit is 1",
      );
      await expectRefusal(
        await create(alice.agent.headers),
        "project_limit_reached",
      );
      await created(bob.headers);
      await created(bob.headers);
    });

    it("can lift the deployment's limit for one person", async () => {
      const alice = await person();
      await settle({ who: "everyone", per_user_limit: 1 });
      expect(
        (await putLimit(alice.login, { override: { limit: null } })).status,
      ).toBe(200);
      for (let i = 0; i < 3; i++) await created(alice.headers);
    });

    it("goes back to the deployment's once cleared", async () => {
      const alice = await person();
      await settle({ who: "everyone", per_user_limit: 1 });
      await putLimit(alice.login, { override: { limit: 5 } });
      expect((await mine(alice.headers)).limit).toBe(5);
      expect((await putLimit(alice.login, { override: null })).status).toBe(
        200,
      );
      expect((await mine(alice.headers)).limit).toBe(1);
    });

    it("is read and written by instance admins only", async () => {
      const alice = await person();
      const stored = { override: { limit: 20 } };
      const put = await putLimit(alice.login, stored);
      expect(put.status).toBe(200);
      expect(await json(put)).toEqual(stored);
      for (const ref of [alice.login, alice.id]) {
        const read = await t.app.request(limitPath(ref), {
          headers: admin.headers,
        });
        expect(read.status).toBe(200);
        expect(await json(read)).toEqual(stored);
      }

      const theirs = await t.app.request(limitPath(alice.login), {
        headers: alice.headers,
      });
      expect(theirs.status).toBe(403);
      expect((await putLimit(alice.login, stored, alice.headers)).status).toBe(
        403,
      );

      const missing = await t.app.request(limitPath("no-such-login"), {
        headers: admin.headers,
      });
      expect(missing.status).toBe(404);

      const agentRead = await t.app.request(limitPath(alice.agent.login), {
        headers: admin.headers,
      });
      expect(agentRead.status).toBe(422);
      expect((await json(agentRead)).error.message).toBe(
        `${alice.agent.login} is an agent and counts against its owner ${alice.login}; set the limit on the owner`,
      );
      expect((await putLimit(alice.agent.login, stored)).status).toBe(422);

      for (const limit of [0, 1001, 2.5]) {
        const res = await putLimit(alice.login, { override: { limit } });
        expect(res.status).toBe(422);
      }
    });
  });

  it("concurrent creations cannot overshoot a limit", async () => {
    const p = await person();
    await settle({ who: "everyone", per_user_limit: 1 });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => create(p.headers)),
    );
    const statuses = results.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 403, 403, 403, 403]);
  });

  it("refuses before saying anything about the slug", async () => {
    const p = await person();
    const taken = await created(admin.headers);
    await settle({ who: "admins", per_user_limit: null });
    await expectRefusal(
      await create(p.headers, taken),
      "project_creation_restricted",
    );
  });
});
