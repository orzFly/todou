import { TodouClient } from "@todou/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/driver.ts";
import { microIso } from "../src/db/micro-iso.ts";
import {
  activityEvidence,
  comments,
  issueEvents,
  issueHistories,
  issues,
  projectMeta,
  revisions,
} from "../src/db/project-schema.ts";
import { projects } from "../src/db/system-schema.ts";
import { type ProjectRow, routeInfoOf } from "../src/services/access.ts";
import {
  checkProject,
  ensureFilled,
  runInsightsUpkeep,
} from "../src/services/insights-store/upkeep.ts";
import { INSIGHTS_VERSION } from "../src/services/insights-store/version.ts";
import {
  insertComments,
  insertEvents,
  recordRevision,
} from "../src/services/insights-store/write.ts";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type PlacementMode,
  settleInsights,
  type TestApp,
} from "./helpers.ts";
import { randomHistory } from "./random-history.ts";

type Person = { id: number; client: TodouClient };

async function person(t: TestApp, login: string): Promise<Person> {
  const { user, headers } = await addUserWithToken(t.ctx, login, {
    instanceAdmin: true,
  });
  return {
    id: user.id,
    client: new TodouClient({
      baseUrl: "http://todou.example",
      token: headers.authorization.slice("Bearer ".length),
      fetch: (async (url: string | URL | Request, init?: RequestInit) =>
        t.app.request(String(url), init)) as typeof fetch,
    }),
  };
}

type Home = { row: ProjectRow; db: Db };
async function project(t: TestApp, by: Person, slug: string): Promise<Home> {
  const { id } = await by.client.createProject({
    slug,
    name: slug,
    description: "",
  });
  const [row] = await t.ctx.router
    .system()
    .select()
    .from(projects)
    .where(eq(projects.id, id));
  if (!row) throw new Error("no project row");
  return { row, db: await t.ctx.router.forProject(routeInfoOf(row)) };
}

const evidenceOf = (db: Db, issueId: number) =>
  db
    .select({
      source: activityEvidence.source,
      id: activityEvidence.sourceId,
      comment: activityEvidence.commentId,
      actor: activityEvidence.actorId,
      at: microIso(activityEvidence.at),
    })
    .from(activityEvidence)
    .where(eq(activityEvidence.issueId, issueId))
    .orderBy(asc(activityEvidence.source), asc(activityEvidence.sourceId));

const historyOf = async (db: Db, issueId: number) =>
  (
    await db
      .select()
      .from(issueHistories)
      .where(eq(issueHistories.issueId, issueId))
  )[0];

/** Where each point says the card went, in order. */
const stepsOf = async (db: Db, issueId: number) =>
  (await historyOf(db, issueId))?.points.map((point) => [
    point[3],
    point[4],
    point[5],
  ]);

const versionOf = async ({ db, row }: Home) =>
  (
    await db
      .select({ version: projectMeta.insightsVersion })
      .from(projectMeta)
      .where(eq(projectMeta.projectId, row.id))
  )[0]?.version;

/** As a database is before the upgrade: nothing stored, and no version. */
async function forget({ db, row }: Home): Promise<void> {
  await db.delete(activityEvidence);
  await db.delete(issueHistories);
  await db
    .update(projectMeta)
    .set({ insightsVersion: 0 })
    .where(eq(projectMeta.projectId, row.id));
}

describe("what the insights are counted from (T-1226)", () => {
  let t: TestApp;
  let alice: Person;
  let bob: Person;
  let home: Home;
  let states: number[];

  beforeEach(async () => {
    t = await makeTestApp();
    alice = await person(t, "alice");
    bob = await person(t, "bob");
    home = await project(t, alice, "home");
    states = (await alice.client.listStatuses("home")).map(({ id }) => id);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.cleanup();
  });

  const card = (title = "a card") =>
    alice.client.createIssue("home", {
      title,
      body: "",
      assignee_ids: [],
      label_ids: [],
    });

  it("is written with an event, a comment and an edit, to the microsecond", async () => {
    const { id, number } = await card();
    const said = await bob.client.createComment("home", number, "first");
    await alice.client.updateComment("home", number, said.id, "second");
    await bob.client.updateIssue("home", number, { body: "a body" });

    const [opened] = await home.db
      .select({ id: issueEvents.id, at: microIso(issueEvents.createdAt) })
      .from(issueEvents);
    const [comment] = await home.db
      .select({ at: microIso(comments.createdAt) })
      .from(comments);
    const edits = await home.db
      .select({ id: revisions.id, at: microIso(revisions.createdAt) })
      .from(revisions)
      .orderBy(asc(revisions.id));
    const row = (
      source: string,
      from: { id?: number; at: string } | undefined,
      actor: number,
      onComment: number | null,
    ) => ({
      source,
      id: from?.id ?? said.id,
      comment: onComment,
      actor,
      at: from?.at,
    });
    expect(await evidenceOf(home.db, id)).toEqual([
      row("comment", comment, bob.id, said.id),
      row("event", opened, alice.id, null),
      // The editor, and not whose text it was.
      row("revision", edits[0], alice.id, said.id),
      row("revision", edits[1], bob.id, null),
    ]);
  });

  it("keeps an instant no Date can hold", async () => {
    const { id } = await card();
    const at = "2026-01-02T03:04:05.678901Z";
    const [event] = await insertEvents(home.db, [
      {
        projectId: home.row.id,
        issueId: id,
        actorId: bob.id,
        type: "title_changed",
        payload: { from: "a", to: "b" },
        // biome-ignore lint/suspicious/noExplicitAny: a SQL expression
        createdAt: sql`${at}::timestamptz` as any,
      },
    ]);
    expect(event?.ts).toBe(at);
    const kept = async () =>
      (await evidenceOf(home.db, id)).map((row) => row.at);
    expect(await kept()).toContain(at);
    // It is dated before its card, which the check does not let stand.
    await settleInsights(t.ctx);
    expect(await kept()).not.toContain(at);
    await home.db
      .update(issues)
      .set({ createdAt: sql`${at}::timestamptz` })
      .where(eq(issues.id, id));
    await settleInsights(t.ctx);
    expect(await kept()).toContain(at);
  });

  it("goes with a comment that is deleted, and its edits, and nothing else does", async () => {
    const { id, number } = await card();
    const gone = await bob.client.createComment("home", number, "gone");
    const stays = await bob.client.createComment("home", number, "stays");
    for (const { id: one } of [gone, stays]) {
      await bob.client.updateComment("home", number, one, "edited");
    }
    await bob.client.deleteComment("home", number, gone.id);
    const left = await evidenceOf(home.db, id);
    expect(left.map((row) => [row.source, row.comment])).toEqual([
      ["comment", stays.id],
      ["event", null],
      ["revision", stays.id],
    ]);
    const edits = await home.db.select().from(revisions);
    expect(edits.map((edit) => edit.subjectId)).toEqual([stays.id]);
  });

  it("follows the status before the card's own row does", async () => {
    const { id, number, status } = await card();
    const [todo, next, doing] = states.filter((one) => one !== status.id) as [
      number,
      number,
      number,
    ];
    await alice.client.updateIssue("home", number, { status_id: todo });
    expect(await stepsOf(home.db, id)).toEqual([
      [null, status.id, 1],
      [status.id, todo, 1],
    ]);
    // Twice in one submission: the row changes once, after both.
    await alice.client.submitCommands("home", number, {
      body: "",
      commands: [
        { type: "status", status_id: next },
        { type: "status", status_id: doing },
      ],
    });
    expect((await stepsOf(home.db, id))?.slice(-2)).toEqual([
      [todo, next, 1],
      [next, doing, 1],
    ]);
  });

  it("does not take another status for a change that did not happen", async () => {
    const { id, number } = await card();
    await alice.client.deleteIssue("home", number);
    await alice.client.restoreIssue("home", number);
    const kinds = (await historyOf(home.db, id))?.points.map((p) => p[2]);
    expect(kinds).toEqual([0, 3, 4]);
    expect((await evidenceOf(home.db, id)).map((row) => row.source)).toEqual([
      "event",
    ]);
  });

  it("is written along with its source or not at all, inside a transaction or not", async () => {
    const { id } = await card();
    const before = await evidenceOf(home.db, id);
    const steps = await stepsOf(home.db, id);
    const written = {
      projectId: home.row.id,
      issueId: id,
      actorId: bob.id,
      type: "status_changed" as const,
      payload: {
        from: { id: states[0], name: "a" },
        to: { id: states[1], name: "b" },
      },
    };
    await expect(
      home.db.transaction(async (tx) => {
        await insertEvents(tx, [written]);
        throw new Error("something later failed");
      }),
    ).rejects.toThrow("something later failed");
    // No transaction given, as when an edge lands on the card at its far end.
    await home.db.execute(
      sql`alter table activity_evidence add constraint never check (actor_id <> ${sql.raw(String(bob.id))})`,
    );
    for (const write of [
      () => insertEvents(home.db, [written]),
      () =>
        insertComments(home.db, [
          { projectId: home.row.id, issueId: id, authorId: bob.id, body: "x" },
        ]),
      () =>
        recordRevision(home.db, {
          projectId: home.row.id,
          issueId: id,
          subjectType: "issue_body",
          subjectId: id,
          body: "x",
          actorId: bob.id,
          agentContext: null,
        }),
    ]) {
      await expect(write()).rejects.toThrow();
    }
    expect(await home.db.select().from(issueEvents)).toHaveLength(1);
    expect(await home.db.select().from(comments)).toEqual([]);
    expect(await home.db.select().from(revisions)).toEqual([]);
    expect(await evidenceOf(home.db, id)).toEqual(before);
    expect(await stepsOf(home.db, id)).toEqual(steps);
  });

  describe("a card that moved here", () => {
    /** Written by hand, as moves of earlier versions left them. */
    const movedIn = async (issueId: number, payload: object, at?: string) => {
      await home.db.insert(issueEvents).values({
        projectId: home.row.id,
        issueId,
        actorId: alice.id,
        type: "moved_in",
        payload,
        ...(at === undefined ? {} : { createdAt: new Date(at) }),
      });
      await settleInsights(t.ctx);
    };

    it("counts what is written on it since, and nothing it brought", async () => {
      const { id, number } = await card();
      const brought = await bob.client.createComment("home", number, "before");
      await movedIn(id, {
        move_token: "old",
        id_map: { comments: { "900": brought.id } },
      });
      expect(await evidenceOf(home.db, id)).toEqual([]);
      const said = await bob.client.createComment("home", number, "after");
      await bob.client.updateIssue("home", number, { title: "renamed" });
      const kept = await evidenceOf(home.db, id);
      expect(kept.map((row) => [row.source, row.comment])).toEqual([
        ["comment", said.id],
        ["event", null],
      ]);
    });

    it("counts none of its comments if the move did not say which it brought", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { id, number } = await card();
      await bob.client.createComment("home", number, "before");
      await movedIn(id, { move_token: "old" });
      // Whoever writes a comment does not look into it; the check does.
      await bob.client.createComment("home", number, "after");
      expect(await evidenceOf(home.db, id)).toHaveLength(1);
      expect((await checkProject(t.ctx, home.row)).corrected).toEqual([id]);
      expect(await evidenceOf(home.db, id)).toEqual([]);
    });

    it("goes by its latest move, by id and not by time", async () => {
      const { id, number } = await card();
      await movedIn(id, { move_token: "one" }, "2026-09-02T00:00:00Z");
      await bob.client.updateIssue("home", number, { title: "in between" });
      await movedIn(id, { move_token: "two" }, "2026-09-01T00:00:00Z");
      expect(await evidenceOf(home.db, id)).toEqual([]);
      await bob.client.updateIssue("home", number, { title: "after both" });
      expect(await evidenceOf(home.db, id)).toHaveLength(1);
    });
  });

  describe("an earlier version's database", () => {
    const busy = async (cards: number) => {
      const made: number[] = [];
      for (let n = 0; n < cards; n++) {
        const { id, number } = await card(`card ${n}`);
        await bob.client.createComment("home", number, "hello");
        await alice.client.updateIssue("home", number, {
          status_id: states[2 + (n % 3)],
        });
        made.push(id);
      }
      return made;
    };
    const everything = async () => ({
      evidence: await home.db
        .select()
        .from(activityEvidence)
        .orderBy(asc(activityEvidence.source), asc(activityEvidence.sourceId)),
      histories: await home.db
        .select()
        .from(issueHistories)
        .orderBy(asc(issueHistories.issueId)),
    });

    it("is filled in as it would have been written", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      await busy(4);
      const written = await everything();
      expect(written.evidence).toHaveLength(12);
      expect(await versionOf(home)).toBe(INSIGHTS_VERSION);
      await forget(home);
      await ensureFilled(t.ctx, home.row);
      expect(await everything()).toEqual(written);
      expect(await versionOf(home)).toBe(INSIGHTS_VERSION);
    });

    it("gains what version 1 left out: a first title, one taken away, a withdrawn spec pushed again (T-1303)", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const { id, number } = await alice.client.createIssue("home", {
        title: "",
        body: "a body",
        assignee_ids: [],
        label_ids: [],
      });
      const files = [{ path: "plan.md", body: "a plan" }];
      await alice.client.pushSpec("home", number, { files });
      await alice.client.withdrawSpec("home", number, { version: 1 });
      await bob.client.updateIssue("home", number, { title: "a title" });
      await bob.client.updateIssue("home", number, { title: "" });
      await bob.client.pushSpec("home", number, { files });
      const written = await evidenceOf(home.db, id);
      // Alice's are the card and the first push, and not her withdrawal.
      const [a, b] = [alice.id, bob.id];
      expect(written.map((row) => row.actor)).toEqual([a, a, b, b, b]);
      await home.db
        .delete(activityEvidence)
        .where(eq(activityEvidence.actorId, bob.id));
      await home.db
        .update(projectMeta)
        .set({ insightsVersion: 1 })
        .where(eq(projectMeta.projectId, home.row.id));
      await ensureFilled(t.ctx, home.row);
      expect(await evidenceOf(home.db, id)).toEqual(written);
      expect(await versionOf(home)).toBe(INSIGHTS_VERSION);
    });

    it("is taken up where a fill was cut short", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      await busy(30);
      const written = await everything();
      await forget(home);
      // Of its three batches the first is written, and then the process dies.
      const transaction = home.db.transaction.bind(home.db);
      const died = vi
        .spyOn(home.db, "transaction")
        .mockImplementationOnce(transaction)
        .mockImplementationOnce(() => {
          throw new Error("cut short");
        });
      await expect(ensureFilled(t.ctx, home.row)).rejects.toThrow("cut short");
      expect(died).toHaveBeenCalledTimes(2);
      died.mockRestore();
      const { histories } = await everything();
      expect(histories).toHaveLength(10);
      expect(await versionOf(home)).toBe(0);
      // Some of what was written is gone as well, and some says otherwise.
      await home.db.delete(issueHistories).where(sql`issue_id % 2 = 0`);
      await home.db
        .update(activityEvidence)
        .set({ actorId: 999 })
        .where(eq(activityEvidence.source, "comment"));
      await ensureFilled(t.ctx, home.row);
      expect(await everything()).toEqual(written);
    });

    it("is filled in once, however many ask, and stops when the server does", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await busy(2);
      await forget(home);
      await Promise.all(
        Array.from({ length: 5 }, () => ensureFilled(t.ctx, home.row)),
      );
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0]?.[0]).toMatch(
        /^insights: filled in 2 card\(s\) of project home in [\d.]+ s$/,
      );
      t.ctx.shutdown.abort();
      // It comes to an end of itself, with a day's rest ahead of it.
      await runInsightsUpkeep(t.ctx);
    });

    it("is set right by the check, which says so", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const [first, second] = (await busy(3)) as [number, number];
      const right = await everything();
      expect((await checkProject(t.ctx, home.row)).corrected).toEqual([]);
      expect(error).not.toHaveBeenCalled();

      await home.db
        .delete(activityEvidence)
        .where(
          and(
            eq(activityEvidence.issueId, first),
            eq(activityEvidence.source, "comment"),
          ),
        );
      await home.db
        .update(issueHistories)
        .set({ points: [] })
        .where(eq(issueHistories.issueId, second));
      const { corrected } = await checkProject(t.ctx, home.row);
      expect(corrected.sort((a, b) => a - b)).toEqual([first, second]);
      expect(error.mock.calls).toEqual([
        [
          "insights: corrected 2 card(s) of project home that did not match their history",
        ],
      ]);
      expect(await everything()).toEqual(right);
    });
  });

  it("fails a test file whose writes went past the functions, on cleanup", async () => {
    const { id } = await card();
    await home.db.insert(comments).values({
      projectId: home.row.id,
      issueId: id,
      authorId: bob.id,
      body: "past them",
    });
    const reported = await settleInsights(t.ctx, { reportOnly: true });
    expect(reported).toEqual([`home: issue id ${id}`]);
    // Reporting changes nothing.
    expect(await evidenceOf(home.db, id)).toHaveLength(1);
    await expect(t.cleanup()).rejects.toThrow("do not match their history");
    // The databases were closed all the same.
    t = await makeTestApp();
  });
});

describe.each(PLACEMENTS)("over a long random history (%s)", (placement) => {
  it("stays what a reading of the whole history gives", async () => {
    const t = await makeTestApp(placement as PlacementMode);
    const people = await Promise.all(
      ["alice", "bob", "carol"].map((login) => person(t, login)),
    );
    const slugs = ["here", "there", "elsewhere"];
    const homes: Home[] = [];
    for (const slug of slugs) {
      const [first, ...others] = people as [Person, ...Person[]];
      homes.push(await project(t, first, slug));
      for (const { id } of others) {
        await first.client.setMember(slug, id, "admin");
      }
    }
    const seed = Number(process.env.TODOU_TEST_SEED ?? 1226);
    const steps = Number(process.env.TODOU_TEST_STEPS ?? 250);
    const tally = await randomHistory({
      people: people.map((one) => one.client),
      slugs,
      steps,
      seed,
      after: async (what, step) => {
        if (step % 50 !== 0) return;
        const wrong = await settleInsights(t.ctx, { reportOnly: true });
        expect(wrong, `seed ${seed}, after step ${step} (${what})`).toEqual([]);
      },
    });
    // Were most of it refused, it would show nothing.
    for (const [what, { done }] of Object.entries(tally)) {
      expect(done, `${what} was never let through`).toBeGreaterThan(0);
    }
    const [moved] = await (homes[0] as Home).db
      .select()
      .from(issueEvents)
      .where(eq(issueEvents.type, "moved_in"))
      .orderBy(desc(issueEvents.id))
      .limit(1);
    expect(moved).toBeDefined();
    // And that is what `cleanup` compares.
    await t.cleanup();
  }, 120_000);
});
