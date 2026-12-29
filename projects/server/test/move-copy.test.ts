import { and, eq, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/driver.ts";
import { microIso } from "../src/db/micro-iso.ts";
import * as projectSchema from "../src/db/project-schema.ts";
import {
  activityEvidence,
  attachments,
  comments,
  issueEvents,
  issueHistories,
  issueReads,
  issues,
  pendingUploads,
  revisions,
  specVersionFiles,
  specVersions,
  statuses,
} from "../src/db/project-schema.ts";
import { routeInfoOf } from "../src/services/access.ts";
import {
  clearIssueChildren,
  copyIssueTree,
  ISSUE_CHILD_TABLES,
  remapPayload,
} from "../src/services/move/copy.ts";
import { makeTestApp, skipInsightsCheck, type TestApp } from "./helpers.ts";
import { PNG } from "./image-fixtures.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const A = "copy-src";
const B = "copy-dst";

/**
 * `copyIssueTree` against a real database, table by table off the same
 * checklist the copier walks — the point being that a table nobody copied
 * and nobody deleted is invisible to every other test in the suite.
 */
describe("copyIssueTree", () => {
  let t: TestApp;
  let cookie: string;
  let db: Db;
  let idA = 0;
  let idB = 0;
  let issue: { id: number; number: number };
  let commentIds: number[] = [];
  let attachmentId = 0;
  let draftId = 0;

  const headers = () => ({ "content-type": "application/json", cookie });
  const req = (path: string, init?: RequestInit) =>
    t.app.request(`/api${path}`, {
      ...init,
      headers: init?.body ? headers() : { cookie },
    });

  beforeAll(async () => {
    t = await makeTestApp("shared");
    cookie = await t.login();
    for (const slug of [A, B]) {
      const res = await req("/projects", {
        method: "POST",
        body: JSON.stringify({ slug, name: slug }),
      });
      expect(res.status).toBe(201);
      const project = (await json(res)) as { id: number };
      if (slug === A) idA = project.id;
      else idB = project.id;
    }
    db = await t.ctx.router.forProject(
      routeInfoOf({ id: idA, slug: A, databaseUrl: null } as Parameters<
        typeof routeInfoOf
      >[0]),
    );

    const created = await json(
      await req(`/projects/${A}/issues`, {
        method: "POST",
        body: JSON.stringify({ title: "travels well", body: "first body" }),
      }),
    );
    issue = { id: created.id, number: created.number };

    // Four comments, then a deleted one in the middle: identity columns never
    // reuse the gap, so the surviving ids are non-contiguous and a copier
    // that pairs by row order rather than by id will mispair them.
    for (const body of ["one", "two", "three", "four"]) {
      const res = await req(`/projects/${A}/issues/${issue.number}/comments`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      expect(res.status).toBe(201);
      commentIds.push((await json(res)).id as number);
    }
    const doomed = commentIds[1] as number;
    expect(
      (
        await req(`/projects/${A}/issues/${issue.number}/comments/${doomed}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(204);
    commentIds = commentIds.filter((id) => id !== doomed);

    // An edit on each of the two subject kinds, so both revision shapes move.
    await req(`/projects/${A}/issues/${issue.number}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "second body" }),
    });
    await req(
      `/projects/${A}/issues/${issue.number}/comments/${commentIds[0]}`,
      { method: "PATCH", body: JSON.stringify({ body: "one, edited" }) },
    );

    const form = new FormData();
    form.set("file", new File([PNG], "a.png", { type: "image/png" }));
    form.set("issue_number", String(issue.number));
    const uploaded = await t.app.request(`/api/projects/${A}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    attachmentId = (await json(uploaded)).id as number;

    // A draft rides along as a draft (T-568): copying must not publish it.
    const draftForm = new FormData();
    draftForm.set(
      "file",
      new File(["unsent"], "d.txt", { type: "text/plain" }),
    );
    draftForm.set("issue_number", String(issue.number));
    draftForm.set("draft", "true");
    const drafted = await t.app.request(`/api/projects/${A}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: draftForm,
    });
    expect(drafted.status).toBe(201);
    draftId = (await json(drafted)).id as number;
    // The state no upload through this route leaves: not measured yet.
    await db
      .update(attachments)
      .set({ measured: false })
      .where(eq(attachments.id, draftId));

    const pushed = await req(
      `/projects/${A}/issues/${issue.number}/spec/push`,
      {
        method: "POST",
        body: JSON.stringify({
          message: "v1",
          files: [
            { path: "design.md", body: "# design" },
            { path: "plan.md", body: "# plan" },
          ],
        }),
      },
    );
    expect(pushed.status).toBe(200);

    // Rows on the two tables that are deliberately not copied.
    await db.insert(issueReads).values({
      projectId: idA,
      issueId: issue.id,
      userId: 1,
      lastSeenAt: new Date(),
    });
    await db.insert(pendingUploads).values({
      projectId: idA,
      issueId: issue.id,
      uploaderId: 1,
      filename: "half.bin",
      contentType: "application/octet-stream",
      declaredSize: 10,
      storageKey: "pending/half",
      expiresAt: new Date(Date.now() + 60_000),
    });
  });

  afterAll(async () => {
    skipInsightsCheck(
      t,
      "copies and clears cards without the `moved_in` that settles them",
    );
    await t.cleanup();
  });

  it("copies every child table, keeps the ones that must not travel", async () => {
    const [status] = await db
      .select()
      .from(statuses)
      .where(eq(statuses.projectId, idB))
      .limit(1);
    const row = (
      await db.select().from(issues).where(eq(issues.id, issue.id))
    )[0];
    if (row === undefined || status === undefined) throw new Error("fixture");

    const before = {
      comments: await db
        .select({
          id: comments.id,
          body: comments.body,
          ts: microIso(comments.createdAt),
        })
        .from(comments)
        .where(eq(comments.issueId, issue.id)),
      events: await db
        .select({ type: issueEvents.type, payload: issueEvents.payload })
        .from(issueEvents)
        .where(eq(issueEvents.issueId, issue.id)),
    };

    const map = await copyIssueTree(
      db,
      db,
      {
        row,
        source: { project: { id: idA } },
        target: { project: { id: idB } },
        status: { to: { id: status.id } },
        labelIds: [],
        assigneeIds: [],
        movedAt: new Date(),
        sameProjectDb: true,
      },
      { number: 1, reinhabit: false },
    );

    // The map pairs by id, not by position: each new comment must carry the
    // body of the source comment it claims to come from.
    const sourceBodies = new Map(before.comments.map((c) => [c.id, c.body]));
    expect(map.comments.size).toBe(3);
    for (const [oldId, newId] of map.comments) {
      const [copied] = await db
        .select({ body: comments.body })
        .from(comments)
        .where(eq(comments.id, newId));
      expect(copied?.body).toBe(sourceBodies.get(oldId));
    }
    expect(map.attachments.get(attachmentId)).toBeDefined();
    const copiedAttachments = await db
      .select()
      .from(attachments)
      .where(eq(attachments.issueId, map.issueId));
    expect(
      copiedAttachments.find((r) => r.id === map.attachments.get(draftId)),
    ).toMatchObject({
      draft: true,
      width: null,
      height: null,
      measured: false,
    });
    expect(
      copiedAttachments.find((r) => r.id === map.attachments.get(attachmentId)),
    ).toMatchObject({ draft: false, width: 40, height: 24, measured: true });

    const copiedComments = await db
      .select({
        id: comments.id,
        body: comments.body,
        ts: microIso(comments.createdAt),
      })
      .from(comments)
      .where(eq(comments.issueId, map.issueId));
    expect(copiedComments).toHaveLength(3);
    // Timeline cursors are (created_at µs, kind, id): a rounded copy would
    // reorder the card's own history against cursors clients already hold.
    expect(copiedComments.map((c) => c.ts).sort()).toEqual(
      before.comments.map((c) => c.ts).sort(),
    );

    const copiedVersions = await db
      .select({ id: specVersions.id })
      .from(specVersions)
      .where(eq(specVersions.issueId, map.issueId));
    expect(copiedVersions).toHaveLength(1);
    const copiedFiles = await db
      .select({ path: specVersionFiles.path })
      .from(specVersionFiles)
      .where(eq(specVersionFiles.versionId, copiedVersions[0]?.id as number));
    expect(copiedFiles.map((f) => f.path).sort()).toEqual([
      "design.md",
      "plan.md",
    ]);

    const copiedBodyRevisions = await db
      .select({ id: revisions.id, body: revisions.body })
      .from(revisions)
      .where(
        and(
          eq(revisions.projectId, idB),
          eq(revisions.subjectType, "issue_body"),
          eq(revisions.subjectId, map.issueId),
        ),
      );
    expect(copiedBodyRevisions.map((r) => r.body)).toEqual(["first body"]);

    const editedNewId = map.comments.get(commentIds[0] as number) as number;
    const copiedCommentRevisions = await db
      .select({ id: revisions.id, body: revisions.body })
      .from(revisions)
      .where(
        and(
          eq(revisions.projectId, idB),
          eq(revisions.subjectType, "comment"),
          eq(revisions.subjectId, editedNewId),
        ),
      );
    expect(copiedCommentRevisions.map((r) => r.body)).toEqual(["one"]);

    const copiedEvents = await db
      .select({
        id: issueEvents.id,
        type: issueEvents.type,
        payload: issueEvents.payload,
      })
      .from(issueEvents)
      .where(eq(issueEvents.issueId, map.issueId));
    expect(copiedEvents).toHaveLength(before.events.length);
    const added = copiedEvents.find((e) => e.type === "attachment_added");
    const payload = added?.payload as { attachment?: { id?: number } };
    expect(payload.attachment?.id).toBe(map.attachments.get(attachmentId));

    expect(map.activityImportedMaxIds).toStrictEqual({
      v: 1,
      events: Math.max(...copiedEvents.map((event) => event.id)),
      comments: Math.max(...copiedComments.map((comment) => comment.id)),
      revisions: Math.max(
        ...copiedBodyRevisions.map((revision) => revision.id),
        ...copiedCommentRevisions.map((revision) => revision.id),
      ),
    });
    expect(copiedBodyRevisions).toHaveLength(1);
    expect(copiedCommentRevisions).toHaveLength(1);

    // Neither of the two travels, and the copy must not invent rows either.
    expect(
      await db
        .select()
        .from(issueReads)
        .where(eq(issueReads.issueId, map.issueId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(pendingUploads)
        .where(eq(pendingUploads.issueId, map.issueId)),
    ).toHaveLength(0);
  });

  it("keeps all-null copy boundaries distinct from unrelated activity and rolls them back atomically", async () => {
    const source = await json(
      await req(`/projects/${A}/issues`, {
        method: "POST",
        body: JSON.stringify({ title: "empty source", body: "" }),
      }),
    );
    // The destination already contains the first test's copied history.
    // None of its nonempty tables belongs in this issue's empty watermark.
    expect(await db.select().from(comments)).not.toHaveLength(0);
    expect(await db.select().from(revisions)).not.toHaveLength(0);
    expect(await db.select().from(issueEvents)).not.toHaveLength(0);
    await db.delete(issueEvents).where(eq(issueEvents.issueId, source.id));
    const [row] = await db
      .select()
      .from(issues)
      .where(eq(issues.id, source.id));
    const [status] = await db
      .select()
      .from(statuses)
      .where(eq(statuses.projectId, idB))
      .limit(1);
    if (row === undefined || status === undefined) throw new Error("fixture");
    const plan = {
      row,
      source: { project: { id: idA } },
      target: { project: { id: idB } },
      status: { to: { id: status.id } },
      labelIds: [],
      assigneeIds: [],
      movedAt: new Date(),
      sameProjectDb: true,
    };
    const empty = { v: 1, events: null, comments: null, revisions: null };
    await expect(
      db.transaction(async (tx) => {
        const copied = await copyIssueTree(tx, tx, plan, {
          number: 2,
          reinhabit: false,
        });
        expect(copied.activityImportedMaxIds).toStrictEqual(empty);
        throw new Error("rollback after captured boundary");
      }),
    ).rejects.toThrow("rollback after captured boundary");
    expect(
      await db
        .select()
        .from(issues)
        .where(and(eq(issues.projectId, idB), eq(issues.number, 2))),
    ).toHaveLength(0);
    const copied = await db.transaction((tx) =>
      copyIssueTree(tx, tx, plan, { number: 2, reinhabit: false }),
    );
    expect(copied.activityImportedMaxIds).toStrictEqual(empty);
    expect(Object.hasOwn(copied, "activityImportedMaxIds")).toBe(true);
    expect(copied.comments.size).toBe(0);
    expect(copied.attachments.size).toBe(0);
  });

  it("leaves nothing under the source but its pending uploads once the children are cleared", async () => {
    const stored = () =>
      Promise.all([
        db
          .select()
          .from(activityEvidence)
          .where(eq(activityEvidence.issueId, issue.id)),
        db
          .select()
          .from(issueHistories)
          .where(eq(issueHistories.issueId, issue.id)),
      ]);
    for (const rows of await stored()) expect(rows).not.toHaveLength(0);
    await clearIssueChildren(db, issue.id);
    for (const rows of await stored()) expect(rows).toHaveLength(0);

    // The one exception: a ticket outlives the move, and its row is what
    // the reaper finds the upload key by (T-671).
    const kept = await db
      .select()
      .from(pendingUploads)
      .where(eq(pendingUploads.issueId, issue.id));
    expect(kept).toHaveLength(1);

    const counts = await Promise.all([
      db.select().from(comments).where(eq(comments.issueId, issue.id)),
      db.select().from(issueEvents).where(eq(issueEvents.issueId, issue.id)),
      db.select().from(attachments).where(eq(attachments.issueId, issue.id)),
      db.select().from(specVersions).where(eq(specVersions.issueId, issue.id)),
      db.select().from(issueReads).where(eq(issueReads.issueId, issue.id)),
      db
        .select()
        .from(revisions)
        .where(
          and(
            eq(revisions.projectId, idA),
            eq(revisions.subjectType, "issue_body"),
            eq(revisions.subjectId, issue.id),
          ),
        ),
    ]);
    for (const rows of counts) expect(rows).toHaveLength(0);

    // The spec files hang off the version rather than the issue, which is the
    // one that would survive a checklist walked by foreign key alone.
    const orphanFiles = await db
      .select()
      .from(specVersionFiles)
      .where(eq(specVersionFiles.projectId, idA));
    expect(orphanFiles).toHaveLength(0);
  });

  it("keeps the copy and clear checklists in step", () => {
    // Both halves read this list; a table added to the schema and forgotten
    // here leaves rows under a tombstone permanently.
    expect(ISSUE_CHILD_TABLES.map((entry) => entry.name).sort()).toEqual([
      "activity_evidence",
      "attachments",
      "comments",
      "issue_assignees",
      "issue_events",
      "issue_histories",
      "issue_labels",
      "issue_mentions",
      "issue_metadata",
      "issue_mutes",
      "issue_reads",
      "pending_uploads",
      "revisions",
      "spec_version_files",
      "spec_versions",
    ]);
    expect(
      ISSUE_CHILD_TABLES.filter((entry) => !entry.copied).map((e) => e.name),
    ).toEqual([
      "activity_evidence",
      "issue_histories",
      "issue_reads",
      "issue_mutes",
      "issue_mentions",
      "pending_uploads",
    ]);
  });

  it("covers every table the schema hangs off an issue", () => {
    // The list above is a list; this asks the schema. A new child table added
    // to project-schema.ts and forgotten in copy.ts fails here rather than
    // years later, as rows nobody can reach under a tombstone.
    const listed = new Set(ISSUE_CHILD_TABLES.map((entry) => entry.name));
    const missing: string[] = [];
    for (const exported of Object.values(projectSchema)) {
      if (!is(exported, PgTable)) continue;
      const config = getTableConfig(exported);
      const referencesIssues = config.foreignKeys.some(
        (fk) => getTableConfig(fk.reference().foreignTable).name === "issues",
      );
      if (referencesIssues && !listed.has(config.name)) {
        missing.push(config.name);
      }
    }
    expect(missing).toEqual([]);
    // `spec_version_files` and `revisions` reach the issue indirectly — one
    // through its version, one through a polymorphic subject with no key at
    // all — so the loop above cannot see them and the list must name them.
    expect(listed).toContain("spec_version_files");
    expect(listed).toContain("revisions");
  });
});

describe("remapPayload", () => {
  it("points a question withdrawal at the copied comment", () => {
    expect(
      remapPayload(
        "question_withdrawn",
        { comment_id: 7, reason: "answered by the code" },
        { commentMap: new Map([[7, 70]]), attachmentMap: new Map() },
      ),
    ).toEqual({ comment_id: 70, reason: "answered by the code" });
  });
});
