import type { ActivityCalendarResponse, BurnResponse } from "@todou/shared";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activityEvidence,
  issueEvents,
  issueHistories,
  issues,
  projectMeta,
} from "../src/db/project-schema.ts";
import { projects } from "../src/db/system-schema.ts";
import { INSIGHTS_VERSION } from "../src/services/insights-store/version.ts";
import {
  addUserWithToken,
  makeTestApp,
  settleInsights,
  type TestApp,
} from "./helpers.ts";

const HOUR = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();
const dateOf = (at: number) => iso(at).slice(0, 10);

/** What a page shows straight after a change, without anything run between. */
describe("the insights a write leaves behind (T-1226)", () => {
  let t: TestApp;
  let who: Record<string, string>;
  let status: Record<string, number>;

  const send = async <T>(
    method: string,
    path: string,
    body?: unknown,
    headers = who,
  ): Promise<T> => {
    const response = await t.app.request(`/api${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return response.status === 204
      ? (undefined as T)
      : (response.json() as Promise<T>);
  };

  beforeEach(async () => {
    t = await makeTestApp();
    who = (await addUserWithToken(t.ctx, "alice", { instanceAdmin: true }))
      .headers;
    for (const slug of ["here", "there"]) {
      await send("POST", "/projects", { slug, name: slug });
    }
    // Born well before anything that happens in them.
    await t.ctx.router
      .system()
      .update(projects)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") });
    await t.ctx.router
      .system()
      .update(projectMeta)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") });
    const all = await send<Array<{ id: number; name: string }>>(
      "GET",
      "/projects/here/statuses",
    );
    status = Object.fromEntries(all.map(({ id, name }) => [name, id]));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.cleanup();
  });

  const card = (title: string, more: object = {}) =>
    send<{ id: number; number: number }>("POST", "/projects/here/issues", {
      title,
      ...more,
    });
  const burn = async (slug = "here") => {
    const now = Date.now();
    const body = await send<BurnResponse>(
      "GET",
      `/projects/${slug}/insights/burn?${new URLSearchParams({ from: iso(now - 2 * HOUR), to: iso(now + HOUR), grain: "1h", tz: "UTC" })}`,
    );
    const last = body.buckets.at(-1);
    return {
      body,
      cohort: body.cohort.count,
      remaining: last?.stock?.remaining.value,
      scope: last?.stock?.scope.value,
      sum: (key: "completed" | "moved_in_remaining" | "created_remaining") =>
        body.buckets.reduce(
          (sum, bucket) => sum + (bucket.flow?.[key].value ?? 0),
          0,
        ),
    };
  };
  const calendar = async (
    path: string,
    { day, tz = "UTC" }: { day?: string; tz?: string } = {},
  ) => {
    const now = Date.now();
    const query = new URLSearchParams({
      from: day === undefined ? dateOf(now - 48 * HOUR) : "2026-03-01",
      to: day === undefined ? dateOf(now + 48 * HOUR) : "2026-04-01",
      tz,
      ...(day === undefined ? {} : { day }),
    });
    const body = await send<ActivityCalendarResponse>(
      "GET",
      `${path}?${query}`,
    );
    return {
      total: body.days.reduce((sum, { count }) => sum + (count ?? 0), 0),
      on: (date: string) => body.days.find((one) => one.date === date)?.count,
      cards: body.selection?.items.map((item) => item.title) ?? [],
    };
  };
  const HERE = "/projects/here/insights/activity";

  it("follow a card into the trash, out of it and to another project", async () => {
    const { number } = await card("one", { status_id: status.Todo });
    await card("two", { status_id: status.Todo });
    expect(await burn()).toMatchObject({ cohort: 2, remaining: 2 });
    expect((await calendar(HERE)).total).toBe(2);

    await send("DELETE", `/projects/here/issues/${number}`);
    expect(await burn()).toMatchObject({ cohort: 1, remaining: 1 });
    expect((await calendar(HERE)).total).toBe(1);

    await send("POST", `/projects/here/issues/${number}/restore`);
    expect(await burn()).toMatchObject({ cohort: 2, remaining: 2 });
    expect((await calendar(HERE)).total).toBe(2);

    const { moved_to } = await send<{ moved_to: { number: number } }>(
      "POST",
      `/projects/here/issues/${number}/move`,
      { to_project: "there" },
    );
    expect(await burn()).toMatchObject({ cohort: 1, remaining: 1 });
    expect((await calendar(HERE)).total).toBe(1);
    const there = await burn("there");
    expect(there).toMatchObject({ cohort: 1, remaining: 1 });
    expect(there.sum("moved_in_remaining")).toBe(1);
    expect(there.sum("created_remaining")).toBe(0);
    // What was done on it before is not the other project's.
    const THERE = "/projects/there/insights/activity";
    expect((await calendar(THERE)).total).toBe(0);
    await send("POST", `/projects/there/issues/${moved_to.number}/comments`, {
      body: "hello",
    });
    expect((await calendar(THERE)).total).toBe(1);

    // And home again, where its first stay does not count either.
    await send("POST", `/projects/there/issues/${moved_to.number}/move`, {
      to_project: "here",
    });
    expect((await burn("there")).cohort).toBe(0);
    expect((await calendar(THERE)).total).toBe(0);
    expect(await burn()).toMatchObject({ cohort: 2, remaining: 2 });
    expect((await calendar(HERE)).total).toBe(1);
  });

  it("go by the names, roles and categories there are when they are read", async () => {
    const { number } = await card("one", { status_id: status.Todo });
    await send("PATCH", `/projects/here/issues/${number}`, {
      status_id: status.Done,
    });
    const before = await burn();
    expect(before).toMatchObject({ remaining: 0, scope: 1 });
    expect(before.sum("completed")).toBe(1);

    await send("PATCH", `/projects/here/statuses/${status.Done}`, {
      name: "Finished",
    });
    const renamed = await burn();
    expect(renamed.body.statuses.map((one) => one.name)).toContain("Finished");
    expect(renamed.body.statuses.map((one) => one.name)).not.toContain("Done");
    expect(renamed.sum("completed")).toBe(1);

    const settings = await send<{
      version: string;
      roles: Array<{ status_id: number; role: string }>;
    }>("GET", "/projects/here/insights/settings");
    await send("PUT", "/projects/here/insights/settings", {
      version: settings.version,
      roles: settings.roles.map(({ status_id, role }) => ({
        status_id,
        role: status_id === status.Done ? "excluded" : role,
      })),
    });
    const excluded = await burn();
    expect(excluded).toMatchObject({ remaining: 0, scope: 0 });
    expect(excluded.sum("completed")).toBe(0);
  });

  it("put an instant on the day it is in the reader's own time zone", async () => {
    const { id } = await card("one");
    const db = t.ctx.router.system();
    await db
      .update(issues)
      .set({ createdAt: new Date("2026-02-01T00:00:00Z") })
      .where(eq(issues.id, id));
    // In New York the clocks go forward on the 8th of March 2026, at 2.
    const at = "2026-03-09T03:59:59.999999Z";
    await db
      .update(issueEvents)
      .set({ createdAt: sql`${at}::timestamptz` })
      .where(eq(issueEvents.issueId, id));
    await settleInsights(t.ctx);
    for (const [tz, day, not] of [
      ["UTC", "2026-03-09", "2026-03-08"],
      ["Asia/Shanghai", "2026-03-09", "2026-03-08"],
      ["America/New_York", "2026-03-08", "2026-03-09"],
      ["America/Los_Angeles", "2026-03-08", "2026-03-09"],
    ] as const) {
      const shown = await calendar(HERE, { day, tz });
      expect([shown.on(day), shown.on(not), shown.cards], tz).toEqual([
        1,
        0,
        ["one"],
      ]);
    }
  });

  it("are filled in before the first look at an earlier version's project", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const me = await send<{ id: number }>("GET", "/me");
    await card("one", { status_id: status.Todo });
    // Nothing has been read yet, so this process does not know them for filled.
    const db = t.ctx.router.system();
    await db.delete(activityEvidence);
    await db.delete(issueHistories);
    await db.update(projectMeta).set({ insightsVersion: 0 });

    // A fill that fails fails the read, and the next one tries again.
    await db.execute(
      sql`alter table issue_histories add constraint never check (issue_id < 0)`,
    );
    const path = `/api/projects/here/insights/activity?from=${dateOf(Date.now() - 48 * HOUR)}&to=${dateOf(Date.now() + 48 * HOUR)}&tz=UTC`;
    const failed = await t.app.request(path, { headers: who });
    expect(failed.status).toBe(500);
    expect(error).toHaveBeenCalled();
    await db.execute(sql`alter table issue_histories drop constraint never`);

    const mine = `/users/${me.id}/activity`;
    const [charts, project, person] = await Promise.all([
      burn(),
      calendar(HERE),
      calendar(mine),
    ]);
    expect(charts).toMatchObject({ cohort: 1, remaining: 1 });
    expect([project.total, person.total]).toEqual([1, 1]);
    const versions = await db
      .select({ version: projectMeta.insightsVersion })
      .from(projectMeta);
    expect(versions.map(({ version }) => version)).toEqual([
      INSIGHTS_VERSION,
      INSIGHTS_VERSION,
    ]);
  });

  it("are read for everybody in turn, whoever asks for how many", async () => {
    const bob = await addUserWithToken(t.ctx, "bob", { instanceAdmin: true });
    await card("one");
    // This process has not looked at the project yet, which is not at issue.
    await burn();
    const now = Date.now();
    const path = (n: number) =>
      `/projects/here/insights/burn?${new URLSearchParams({ from: iso(now - (n + 2) * HOUR), to: iso(now), grain: "1h", tz: "UTC" })}`;
    const done: string[] = [];
    const ask = (name: string, n: number, headers = who) =>
      send("GET", path(n), undefined, headers).then(() => done.push(name));
    const all = Array.from({ length: 20 }, (_, n) => ask(`alice ${n}`, n));
    // The last thing she asked for, which is not left behind the rest of hers.
    const his = ask("bob", 19, bob.headers);
    await Promise.all([...all, his]);
    expect(done.indexOf("bob")).toBeLessThan(4);
    expect(done).toHaveLength(21);
  });
});
