import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  projectMembers,
  projects,
  slugHistory,
} from "../src/db/system-schema.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const CANONICAL = "x-todou-canonical-slug";

describe("project slug rename", () => {
  let t: TestApp;
  let cookie: string;
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp("shared");
    cookie = await t.login();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  async function create(slug: string) {
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug, name: `Project ${slug}` }),
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  const patch = (slug: string, body: Record<string, unknown>) =>
    t.app.request(`/api/projects/${slug}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify(body),
    });

  const addIssue = (slug: string, title: string) =>
    t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title }),
    });

  it("renames, records the history row, and keeps the old slug routing", async () => {
    await create("rename-a");
    await addIssue("rename-a", "still here");

    const res = await patch("rename-a", { slug: "rename-a2" });
    expect(res.status).toBe(200);
    expect((await json(res)).slug).toBe("rename-a2");

    const row = (
      await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, "rename-a2"))
    )[0];
    expect(row).toBeDefined();
    const history = await t.ctx.router
      .system()
      .select({ slug: slugHistory.slug })
      .from(slugHistory)
      .where(eq(slugHistory.projectId, row?.id as number));
    expect(history.map((h) => h.slug).sort()).toEqual([
      "rename-a",
      "rename-a2",
    ]);

    const viaOld = await t.app.request("/api/projects/rename-a/issues", {
      headers: { cookie },
    });
    expect(viaOld.status).toBe(200);
    expect((await json(viaOld)).items[0].title).toBe("still here");
    expect(viaOld.headers.get(CANONICAL)).toBe("rename-a2");

    const viaNew = await t.app.request("/api/projects/rename-a2/issues", {
      headers: { cookie },
    });
    expect(viaNew.status).toBe(200);
    expect(viaNew.headers.get(CANONICAL)).toBeNull();
  });

  it("reports retired slugs that still route here", async () => {
    await create("former-a");
    expect((await patch("former-a", { slug: "former-b" })).status).toBe(200);
    expect((await patch("former-b", { slug: "former-c" })).status).toBe(200);

    const res = await t.app.request("/api/projects/former-c", {
      headers: { cookie },
    });
    expect((await json(res)).former_slugs).toEqual(["former-a", "former-b"]);

    // Reached by an alias, the payload still describes the project itself.
    const alias = await t.app.request("/api/projects/former-a", {
      headers: { cookie },
    });
    const body = await json(alias);
    expect(body.slug).toBe("former-c");
    expect(alias.headers.get(CANONICAL)).toBe("former-c");
  });

  it("refuses a slug another project currently holds", async () => {
    await create("taken-a");
    await create("taken-b");
    const res = await patch("taken-a", { slug: "taken-b" });
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("conflict");
  });

  it("reserves a retired slug until it is explicitly reclaimed", async () => {
    await create("reserve-a");
    await addIssue("reserve-a", "old holder");
    expect((await patch("reserve-a", { slug: "reserve-a2" })).status).toBe(200);
    await create("reserve-b");

    const refused = await patch("reserve-b", { slug: "reserve-a" });
    expect(refused.status).toBe(409);
    const error = (await json(refused)).error;
    expect(error.code).toBe("slug_reserved");
    expect(error.details).toEqual({ slug: "reserve-a" });

    const taken = await patch("reserve-b", {
      slug: "reserve-a",
      reclaim: true,
    });
    expect(taken.status).toBe(200);

    // The spelling now belongs to the reclaimer, with no header saying so.
    const routed = await t.app.request("/api/projects/reserve-a/issues", {
      headers: { cookie },
    });
    expect((await json(routed)).items).toEqual([]);
    expect(routed.headers.get(CANONICAL)).toBeNull();

    const original = await t.app.request("/api/projects/reserve-a2", {
      headers: { cookie },
    });
    expect((await json(original)).former_slugs).toEqual([]);
  });

  it("lets a project take its own old slug back without reclaiming", async () => {
    await create("back-a");
    expect((await patch("back-a", { slug: "back-b" })).status).toBe(200);
    const back = await patch("back-b", { slug: "back-a" });
    expect(back.status).toBe(200);
    expect((await json(back)).slug).toBe("back-a");
  });

  it("applies the same three states to project creation", async () => {
    await create("create-a");
    expect((await patch("create-a", { slug: "create-a2" })).status).toBe(200);

    const refused = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug: "create-a", name: "Squatter" }),
    });
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("slug_reserved");

    const allowed = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        slug: "create-a",
        name: "Squatter",
        reclaim: true,
      }),
    });
    expect(allowed.status).toBe(201);
  });

  it("keeps autolinks and slugs from shadowing each other, both ways", async () => {
    await create("shadow-a");
    await create("shadow-b");
    const link = await t.app.request(
      "/api/projects/shadow-b/references/autolinks",
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          prefix: "shadow-x#",
          url_template: "https://example.com/<num>",
        }),
      },
    );
    expect(link.status).toBe(201);

    const renamed = await patch("shadow-a", { slug: "shadow-x" });
    expect(renamed.status).toBe(422);
    expect((await json(renamed)).error.message).toContain("shadow-x#");

    // The mirror direction: an autolink may not claim a retired slug either.
    expect((await patch("shadow-a", { slug: "shadow-a2" })).status).toBe(200);
    const shadowing = await t.app.request(
      "/api/projects/shadow-b/references/autolinks",
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          prefix: "shadow-a#",
          url_template: "https://example.com/<num>",
        }),
      },
    );
    expect(shadowing.status).toBe(422);
    expect((await json(shadowing)).error.message).toContain("shadow-a2");
  });

  it("refuses a rename into a slug a slash-spelled autolink holds (T-784)", async () => {
    await create("slash-a");
    await create("slash-b");
    const autolink = (prefix: string) =>
      t.app.request("/api/projects/slash-b/references/autolinks", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          prefix,
          url_template: "https://example.com/<num>",
        }),
      });
    expect((await autolink("slash-x/")).status).toBe(201);
    // Caught by the LIKE, cleared by the grammar: `y-` is no prefix shape.
    expect((await autolink("slash-y/y-")).status).toBe(201);

    const renamed = await patch("slash-a", { slug: "slash-x" });
    expect(renamed.status).toBe(422);
    expect((await json(renamed)).error.message).toContain('"slash-x/"');

    expect((await patch("slash-a", { slug: "slash-y" })).status).toBe(200);
  });

  it("serves attachments through the old slug", async () => {
    await create("attach-a");
    await addIssue("attach-a", "has a file");
    const form = new FormData();
    form.set("file", new File(["potato bytes"], "notes.txt"));
    form.set("issue_number", "1");
    const uploaded = await t.app.request("/api/projects/attach-a/attachments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const url = (await json(uploaded)).url as string;

    expect((await patch("attach-a", { slug: "attach-a2" })).status).toBe(200);

    // The URL pasted into a comment before the rename, byte for byte.
    const download = await t.app.request(url, { headers: { cookie } });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("potato bytes");
    expect(download.headers.get(CANONICAL)).toBe("attach-a2");
  });

  it("never confirms an alias to someone who cannot read the project", async () => {
    await create("private-a");
    expect((await patch("private-a", { slug: "private-a2" })).status).toBe(200);
    const stranger = await addUserWithToken(t.ctx, "slug-stranger");

    const res = await t.app.request("/api/projects/private-a/issues", {
      headers: stranger.headers,
    });
    expect(res.status).toBe(404);
    expect(res.headers.get(CANONICAL)).toBeNull();
  });
});

describe("slug refusals seen from outside the previous holder (T-662)", () => {
  let t: TestApp;
  let owner: { authorization: string };
  let stranger: { authorization: string };

  // Neither is an instance admin: what either may learn has to come from a
  // membership row, not from being able to see every project.
  beforeAll(async () => {
    t = await makeTestApp("shared");
    owner = (await addUserWithToken(t.ctx, "slug-owner")).headers;
    stranger = (await addUserWithToken(t.ctx, "slug-prober")).headers;
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const send = (
    who: { authorization: string },
    method: "POST" | "PATCH",
    path: string,
    body: Record<string, unknown>,
  ) =>
    t.app.request(path, {
      method,
      headers: { ...who, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const create = (
    who: { authorization: string },
    slug: string,
    extra: Record<string, unknown> = {},
  ) => send(who, "POST", "/api/projects", { slug, name: slug, ...extra });

  const rename = (
    who: { authorization: string },
    from: string,
    slug: string,
    extra: Record<string, unknown> = {},
  ) => send(who, "PATCH", `/api/projects/${from}`, { slug, ...extra });

  const taken = (slug: string) => ({
    error: { code: "conflict", message: `slug "${slug}" is already taken` },
  });

  /** `old` only routes to the owner's project afterwards; `now` holds it. */
  async function retire(old: string, now: string) {
    expect((await create(owner, old)).status).toBe(201);
    expect((await rename(owner, old, now)).status).toBe(200);
  }

  it("refuses a slug in use and a slug that only routes alike", async () => {
    await retire("hidden-old", "hidden-now");
    expect((await create(stranger, "prober-own")).status).toBe(201);

    for (const slug of ["hidden-now", "hidden-old"]) {
      const created = await create(stranger, slug);
      expect(created.status).toBe(409);
      expect(await json(created)).toEqual(taken(slug));

      const renamed = await rename(stranger, "prober-own", slug);
      expect(renamed.status).toBe(409);
      expect(await json(renamed)).toEqual(taken(slug));
    }
  });

  it("still tells any member of the previous holder, who can reclaim", async () => {
    await retire("keep-a", "keep-a2");
    await retire("keep-b", "keep-b2");
    expect((await create(owner, "keep-c")).status).toBe(201);

    // A reader, not only the admin that created it: any role can see the
    // project, so any role may learn that the slug still routes there.
    const reader = await addUserWithToken(t.ctx, "slug-reader");
    const [held] = await t.ctx.router
      .system()
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, "keep-b2"));
    await t.ctx.router
      .system()
      .insert(projectMembers)
      .values({
        projectId: held?.id as number,
        userId: reader.user.id,
        role: "reader",
      });
    const asReader = await create(reader.headers, "keep-b");
    expect(asReader.status).toBe(409);
    expect((await json(asReader)).error.code).toBe("slug_reserved");

    const refusedRename = await rename(owner, "keep-c", "keep-a");
    expect(refusedRename.status).toBe(409);
    expect((await json(refusedRename)).error.code).toBe("slug_reserved");
    expect(
      (await rename(owner, "keep-c", "keep-a", { reclaim: true })).status,
    ).toBe(200);

    const refusedCreate = await create(owner, "keep-b");
    expect(refusedCreate.status).toBe(409);
    expect((await json(refusedCreate)).error.code).toBe("slug_reserved");
    expect((await create(owner, "keep-b", { reclaim: true })).status).toBe(201);
  });

  /** An autolink rule in `slug`, created by `who`. */
  const autolink = (
    who: { authorization: string },
    slug: string,
    prefix: string,
  ) =>
    send(who, "POST", `/api/projects/${slug}/references/autolinks`, {
      prefix,
      url_template: "https://example.com/<num>",
    });

  it("refuses an autolink on such a slug in one way, and names no project (T-1053)", async () => {
    await retire("veiled-old", "veiled-now");
    expect((await create(stranger, "linker")).status).toBe(201);
    for (const tail of ["#", "/", "/#", "/T-"]) {
      const said = [];
      for (const slug of ["veiled-now", "veiled-old"]) {
        const res = await autolink(stranger, "linker", `${slug}${tail}`);
        expect(res.status, `${slug}${tail}`).toBe(422);
        said.push((await res.text()).replaceAll(slug, "<slug>"));
      }
      expect(said[1], tail).toBe(said[0]);
      expect(said[0], tail).toContain("already taken");
      expect(said[0], tail).not.toContain("veiled");
    }
    expect((await autolink(stranger, "linker", "unveiled#")).status).toBe(201);
  });

  it("still names the project to anyone in it (T-1053)", async () => {
    await retire("known-old", "known-now");
    const [known] = await t.ctx.router
      .system()
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, "known-now"));
    for (const role of ["guest", "reader"] as const) {
      const member = await addUserWithToken(t.ctx, `known-${role}`);
      await t.ctx.router
        .system()
        .insert(projectMembers)
        .values({
          projectId: known?.id as number,
          userId: member.user.id,
          role,
        });
      const own = `own-of-${role}`;
      expect((await create(member.headers, own)).status).toBe(201);
      for (const prefix of ["known-now#", "known-old#"]) {
        const res = await autolink(member.headers, own, prefix);
        expect(res.status).toBe(422);
        expect((await json(res)).error.message, `${role} ${prefix}`).toContain(
          'project "known-now"',
        );
      }
    }
  });

  it("refuses a rename onto somebody else's autolink as taken (T-1053)", async () => {
    expect((await create(owner, "rules")).status).toBe(201);
    expect((await create(owner, "owner-moves")).status).toBe(201);
    expect((await create(stranger, "prober-moves")).status).toBe(201);
    for (const [slug, prefix] of [
      ["ruled-a", "ruled-a#"],
      ["ruled-b", "ruled-b/T-"],
    ] as const) {
      expect((await autolink(owner, "rules", prefix)).status).toBe(201);
      const refused = await rename(stranger, "prober-moves", slug);
      expect(refused.status).toBe(409);
      expect(await json(refused)).toEqual(taken(slug));

      // Whoever can read the rule is told which one it is, and where.
      const told = await rename(owner, "owner-moves", slug);
      expect(told.status).toBe(422);
      const { message } = (await json(told)).error;
      expect(message).toContain(`"${prefix}"`);
      expect(message).toContain('project "rules"');
    }
    // Their own rule is named even where a hidden one stands behind it.
    expect((await autolink(stranger, "prober-moves", "ruled-c#")).status).toBe(
      201,
    );
    expect((await autolink(owner, "rules", "ruled-c#")).status).toBe(201);
    const both = await rename(stranger, "prober-moves", "ruled-c");
    expect(both.status).toBe(422);
    const { message } = (await json(both)).error;
    expect(message).toContain('project "prober-moves"');
    expect(message).not.toContain("rules");
  });

  it("still lets anyone take a slug nobody has used", async () => {
    expect((await create(stranger, "free-a")).status).toBe(201);
    expect((await rename(stranger, "free-a", "free-b")).status).toBe(200);
  });

  it("refuses a create or rename that loses the race the same way", async () => {
    // Plays the concurrent writer: after the availability check has passed,
    // and just before the losing statement lands, another project takes the
    // slug.
    const system = t.ctx.router.system();
    await system.execute(sql`
      create function t662_race() returns trigger language plpgsql as $$
      begin
        if NEW.slug like 'race-%' and NEW.name <> 'race winner'
          and not exists (select 1 from projects where slug = NEW.slug) then
          insert into projects (slug, name) values (NEW.slug, 'race winner');
        end if;
        return NEW;
      end $$
    `);
    await system.execute(sql`
      create trigger t662_race_insert before insert on projects
      for each row execute function t662_race()
    `);
    await system.execute(sql`
      create trigger t662_race_update before update of slug on projects
      for each row execute function t662_race()
    `);
    try {
      const created = await create(stranger, "race-a");
      expect(created.status).toBe(409);
      expect(await json(created)).toEqual(taken("race-a"));

      expect((await create(stranger, "lost-race")).status).toBe(201);
      const renamed = await rename(stranger, "lost-race", "race-b");
      expect(renamed.status).toBe(409);
      expect(await json(renamed)).toEqual(taken("race-b"));
    } finally {
      await system.execute(sql`drop trigger t662_race_insert on projects`);
      await system.execute(sql`drop trigger t662_race_update on projects`);
      await system.execute(sql`drop function t662_race()`);
    }
  });
});

describe("rename under a slug-keyed database template", () => {
  let t: TestApp;
  let cookie: string;

  beforeAll(async () => {
    t = await makeTestApp("dedicated", {
      urlTemplate: "pglite://memory/slugkeyed-${project.slug}",
    });
    cookie = await t.login();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("pins the project to the database it is already using", async () => {
    const headers = { "content-type": "application/json", cookie };
    await t.app.request("/api/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "pin-a", name: "Pinned" }),
    });
    await t.app.request("/api/projects/pin-a/issues", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "must survive the rename" }),
    });

    const res = await t.app.request("/api/projects/pin-a", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ slug: "pin-b" }),
    });
    expect(res.status).toBe(200);

    const row = (
      await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, "pin-b"))
    )[0];
    expect(row?.databaseUrl).toBe("pglite://memory/slugkeyed-pin-a");

    const issues = await t.app.request("/api/projects/pin-b/issues", {
      headers: { cookie },
    });
    expect((await json(issues)).items[0].title).toBe("must survive the rename");
  });
});
