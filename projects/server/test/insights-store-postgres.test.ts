import { TodouClient } from "@todou/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/driver.ts";
import {
  activityEvidence,
  issueHistories,
  issues,
  projectMeta,
} from "../src/db/project-schema.ts";
import { projects } from "../src/db/system-schema.ts";
import { settleCards } from "../src/services/insights-store/settle.ts";
import {
  checkProject,
  ensureFilled,
} from "../src/services/insights-store/upkeep.ts";
import { insertEvents } from "../src/services/insights-store/write.ts";
import {
  addUserWithToken,
  makeTestApp,
  settleInsights,
  type TestApp,
} from "./helpers.ts";
import { createTestDatabase, type TestDatabase } from "./postgres-database.ts";
import { randomHistory } from "./random-history.ts";

/**
 * What only shows with several connections at once: writers of one card
 * against each other, and against the pass that fills old cards in. Opt in with
 * TODOU_TEST_POSTGRES_URL.
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

describe.skipIf(!PG_URL)("the insights' rows on real postgres", () => {
  let database: TestDatabase;
  let t: TestApp;
  /** Another server on the same database, as while one replaces the other. */
  let beside: TestApp;
  const people: Array<{ id: number; client: TodouClient }> = [];
  const slugs = ["pg-here", "pg-there"];

  beforeAll(async () => {
    database = await createTestDatabase(PG_URL as string, "t1226");
    t = await makeTestApp("shared", { systemUrl: database.url });
    beside = await makeTestApp("shared", { systemUrl: database.url });
    for (const login of ["alice", "bob", "carol", "dave"]) {
      const { user, headers } = await addUserWithToken(t.ctx, login, {
        instanceAdmin: true,
      });
      const app = people.length % 2 === 0 ? t : beside;
      people.push({
        id: user.id,
        client: new TodouClient({
          baseUrl: "http://todou.example",
          token: headers.authorization.slice("Bearer ".length),
          fetch: (async (url: string | URL | Request, init?: RequestInit) =>
            app.app.request(String(url), init)) as typeof fetch,
        }),
      });
    }
    const [alice, ...others] = people;
    for (const slug of slugs) {
      await alice?.client.createProject({ slug, name: slug, description: "" });
      for (const { id } of others) {
        await alice?.client.setMember(slug, id, "admin");
      }
    }
  }, 60_000);

  afterAll(async () => {
    try {
      await beside?.ctx.router.close();
      await t?.cleanup();
    } finally {
      await database?.drop();
    }
  }, 60_000);

  const db = (): Db => t.ctx.router.system();
  const homes = () => t.ctx.router.system().select().from(projects);

  async function card() {
    const [alice] = people;
    const [home] = await homes();
    if (!alice || !home) throw new Error("no fixtures");
    const made = await alice.client.createIssue(home.slug, {
      title: "a card",
      body: "",
      assignee_ids: [],
      label_ids: [],
    });
    const states = await alice.client.listStatuses(home.slug);
    return {
      home,
      id: made.id,
      number: made.number,
      from: made.status,
      others: states.filter((state) => state.id !== made.status.id),
    };
  }

  it("keeps both of two changes of status that overlap", async () => {
    const { home, id, from, others } = await card();
    const [one, two] = others as [(typeof others)[0], (typeof others)[0]];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = () => {};
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const change = (to: { id: number; name: string }) => ({
      projectId: home.id,
      issueId: id,
      actorId: 1,
      type: "status_changed" as const,
      payload: { from: { id: from.id, name: from.name }, to },
    });
    const first = db().transaction(async (tx) => {
      await insertEvents(tx, [change({ id: one.id, name: one.name })]);
      entered();
      await held;
      await tx
        .update(issues)
        .set({ statusId: one.id })
        .where(eq(issues.id, id));
    });
    await inside;
    // As `updateIssue` does: the event first, the card's row after it.
    const second = beside.ctx.router.system().transaction(async (tx) => {
      await insertEvents(tx, [change({ id: two.id, name: two.name })]);
      await tx
        .update(issues)
        .set({ statusId: two.id })
        .where(eq(issues.id, id));
    });
    // Until the second is held up by the first, which both have to be for the
    // one to have written its event without the other's in sight.
    await vi.waitFor(async () => {
      const { rows } = (await db().execute(
        sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      )) as unknown as { rows: unknown[] };
      expect(rows).toHaveLength(1);
    });
    release();
    await Promise.all([first, second]);
    const [history] = await db()
      .select()
      .from(issueHistories)
      .where(eq(issueHistories.issueId, id));
    expect(history?.points).toHaveLength(3);
    expect(await settleInsights(t.ctx, { reportOnly: true })).toEqual([]);
  });

  it("passes over a card somebody is writing to, and never waits for one", async () => {
    const { home, id, number } = await card();
    const [alice] = people;
    await alice?.client.createComment(home.slug, number, "hello");
    await db().delete(activityEvidence).where(eq(activityEvidence.issueId, id));
    const settled = await db().transaction(async (tx) => {
      await tx
        .select({ id: issues.id })
        .from(issues)
        .where(eq(issues.id, id))
        .for("key share");
      // What an event being inserted holds; on this connection it is held for
      // as long as the other one works.
      return settleCards(beside.ctx, beside.ctx.router.system(), home.id, [id]);
    });
    expect(settled.busy).toEqual([id]);
    expect(settled.corrected).toEqual([]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await checkProject(t.ctx, home)).corrected).toEqual([id]);
    vi.restoreAllMocks();
  });

  it("is right after filling in under four people's writes, two servers at it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const write = (seed: number, steps: number) =>
      randomHistory({
        people: people.map((one) => one.client),
        slugs,
        steps,
        seed,
        join: true,
      });
    await write(1, 60);
    for (let round = 0; round < 3; round++) {
      // As a server of the version before would have left it.
      await db().execute(sql`truncate activity_evidence, issue_histories`);
      await db().update(projectMeta).set({ insightsVersion: 0 });
      // Each round a process that has not seen these filled in.
      const fresh = await makeTestApp("shared", { systemUrl: database.url });
      try {
        const all = await homes();
        await Promise.all([
          write(10 + round, 50),
          write(20 + round, 50),
          ...all.map((home) => ensureFilled(fresh.ctx, home)),
          ...all.map((home) => settleAll(beside, home.id)),
        ]);
      } finally {
        await fresh.ctx.router.close();
      }
      expect(await settleInsights(t.ctx, { reportOnly: true })).toEqual([]);
    }
    vi.restoreAllMocks();
  }, 120_000);

  async function settleAll(app: TestApp, projectId: number): Promise<void> {
    const system = app.ctx.router.system();
    const rows = await system
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.projectId, projectId));
    for (const { id } of rows) {
      await settleCards(app.ctx, system, projectId, [id]);
    }
  }
});
