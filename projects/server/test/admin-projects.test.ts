import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectMembers, projects } from "../src/db/system-schema.ts";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Administration → Projects lists every project (T-909). */
describe.each(PLACEMENTS)("GET /api/admin/projects (%s)", (placement) => {
  let t: TestApp;
  let cookie: string;
  const tag = placement.replaceAll(/[^a-z]/g, "");

  beforeAll(async () => {
    t = await makeTestApp(placement);
    cookie = await t.login();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const create = async (headers: Record<string, string>, slug: string) => {
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ slug, name: `Project ${slug}` }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).id as number;
  };

  it("names each project's creator and counts its members", async () => {
    const alice = await addUserWithToken(t.ctx, `alice-${tag}`);
    const bot = await addUserWithToken(t.ctx, `alice-${tag}-bot`, {
      kind: "machine",
      ownerId: alice.user.id,
    });
    const byPerson = await create(alice.headers, `by-person-${tag}`);
    const byAgent = await create(bot.headers, `by-agent-${tag}`);
    const byNobody = await create({ cookie }, `by-nobody-${tag}`);
    const system = t.ctx.router.system();
    await system
      .update(projects)
      .set({ createdBy: null })
      .where(eq(projects.id, byNobody));

    const res = await t.app.request("/api/admin/projects", {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    const list = await json(res);
    const ids = list.map((p: { id: number }) => p.id);
    expect(ids).toEqual([byPerson, byAgent, byNobody]);

    const at = (id: number) => list.find((p: { id: number }) => p.id === id);
    expect(at(byPerson)).toMatchObject({
      slug: `by-person-${tag}`,
      name: `Project by-person-${tag}`,
      icon_url: null,
      created_by: { id: alice.user.id, login: alice.user.login, owner: null },
    });
    expect(at(byAgent).created_by).toMatchObject({
      id: bot.user.id,
      kind: "machine",
      owner: { id: alice.user.id, login: alice.user.login },
    });
    expect(at(byNobody).created_by).toBeNull();
    expect(typeof at(byNobody).created_at).toBe("string");

    for (const id of ids) {
      const [row] = await system
        .select({ n: count() })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, id));
      expect(at(id).member_count, `project ${id}`).toBe(Number(row?.n));
    }
    // The agent's project holds the agent and the owner it brought in.
    expect(at(byAgent).member_count).toBe(2);
  });

  it("is for instance admins only", async () => {
    const carol = await addUserWithToken(t.ctx, `carol-${tag}`);
    const res = await t.app.request("/api/admin/projects", {
      headers: carol.headers,
    });
    expect(res.status).toBe(403);
  });
});
