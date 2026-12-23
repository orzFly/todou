import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
type Account = { id: number; login: string; headers: Headers };

/** Whose limit a project counts against once its creator is gone (T-660). */
describe.each(PLACEMENTS)("project creators (%s)", (placement) => {
  let t: TestApp;
  let accounts = 0;
  let slugs = 0;

  const sending = (headers: Headers): Headers => ({
    "content-type": "application/json",
    ...headers,
  });

  const account = async (owner?: Account): Promise<Account> => {
    const login = `u${++accounts}`;
    const { user, headers } = await addUserWithToken(
      t.ctx,
      owner === undefined ? login : `${login}-bot`,
      owner === undefined ? undefined : { kind: "machine", ownerId: owner.id },
    );
    return { id: user.id, login: user.login, headers };
  };

  const create = async (by: Account): Promise<string> => {
    const slug = `c${++slugs}`;
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: sending(by.headers),
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(res.status).toBe(201);
    return slug;
  };

  /** The accounts here are strangers to each other, so they join by login. */
  const join = async (
    slug: string,
    by: Account,
    who: Account,
    role: string,
  ) => {
    const res = await t.app.request(`/api/projects/${slug}/members`, {
      method: "POST",
      headers: sending(by.headers),
      body: JSON.stringify({ login: who.login, role }),
    });
    expect(res.status).toBe(201);
  };

  const setRole = async (
    slug: string,
    by: Account,
    who: Account,
    role: string,
  ) => {
    const res = await t.app.request(`/api/projects/${slug}/members/${who.id}`, {
      method: "PUT",
      headers: sending(by.headers),
      body: JSON.stringify({ role }),
    });
    expect(res.status).toBe(204);
  };

  const remove = async (slug: string, by: Account, who: Account) => {
    const res = await t.app.request(`/api/projects/${slug}/members/${who.id}`, {
      method: "DELETE",
      headers: by.headers,
    });
    expect(res.status).toBe(204);
  };

  const creatorOf = async (slug: string) =>
    (
      await t.ctx.router
        .system()
        .select({ createdBy: projects.createdBy })
        .from(projects)
        .where(eq(projects.slug, slug))
    )[0]?.createdBy;

  const used = async (who: Account) =>
    (
      await json(
        await t.app.request("/api/me/project-creation", {
          headers: who.headers,
        }),
      )
    ).used as number;

  beforeAll(async () => {
    t = await makeTestApp(placement);
    const admin = await addUserWithToken(t.ctx, "root", {
      instanceAdmin: true,
    });
    // A limit, so /me/project-creation reports the counts.
    const res = await t.app.request("/api/admin/project-creation", {
      method: "PUT",
      headers: sending(admin.headers),
      body: JSON.stringify({ who: "everyone", per_user_limit: 5 }),
    });
    expect(res.status).toBe(200);
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("goes to the earliest-joined admin when the creator is removed", async () => {
    const h = await account();
    const w = await account();
    const x = await account();
    const y = await account();
    const slug = await create(h);
    await join(slug, h, w, "writer");
    await join(slug, h, x, "admin");
    await join(slug, h, y, "admin");
    expect([await used(h), await used(x)]).toEqual([1, 0]);

    await remove(slug, y, h);
    expect(await creatorOf(slug)).toBe(x.id);
    expect([await used(h), await used(x)]).toEqual([0, 1]);
  });

  it("goes to the owner when an agent's own project loses the agent", async () => {
    const h = await account();
    const a = await account(h);
    const slug = await create(a);
    expect(await creatorOf(slug)).toBe(a.id);
    await remove(slug, h, a);
    expect(await creatorOf(slug)).toBe(h.id);
  });

  it("moves on when the agent leaves with its owner", async () => {
    const h = await account();
    const a = await account(h);
    const x = await account();
    const slug = await create(a);
    await join(slug, h, x, "admin");
    await remove(slug, x, h);
    expect(await creatorOf(slug)).toBe(x.id);
  });

  it("stays with a creator whose role changed", async () => {
    const h = await account();
    const x = await account();
    const slug = await create(h);
    await join(slug, h, x, "admin");
    await setRole(slug, x, h, "writer");
    expect(await creatorOf(slug)).toBe(h.id);
  });

  it("stays put when someone else is removed", async () => {
    const h = await account();
    const x = await account();
    const w = await account();
    const slug = await create(h);
    await join(slug, h, x, "admin");
    await join(slug, h, w, "writer");
    await remove(slug, h, w);
    expect(await creatorOf(slug)).toBe(h.id);
  });
});
