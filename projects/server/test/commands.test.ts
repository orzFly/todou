import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

describe.each(PLACEMENTS)("issue commands (%s placement)", (placement) => {
  let t: TestApp;
  let cookie: string;
  let slug: string;
  let me: { id: number; login: string };
  let statuses: { id: number; name: string; category: string }[];
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp(placement);
    cookie = await t.login();
    slug = `cmds-${placement.replaceAll(/[^a-z]/g, "")}`;
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug, name: "Commands" }),
    });
    expect(res.status).toBe(201);
    me = await json(await t.app.request("/api/me", { headers: { cookie } }));
    statuses = await json(
      await t.app.request(`/api/projects/${slug}/statuses`, {
        headers: { cookie },
      }),
    );
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const statusNamed = (name: string) => {
    const found = statuses.find((s) => s.name === name);
    if (!found) throw new Error(`no status ${name}`);
    return found;
  };

  async function createIssue(title: string) {
    const res = await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  async function createLabel(name: string) {
    const res = await t.app.request(`/api/projects/${slug}/labels`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ name, color: "#ff0000" }),
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  const submit = (
    number: number,
    body: unknown,
    who: Record<string, string> = { cookie },
  ) =>
    t.app.request(`/api/projects/${slug}/issues/${number}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", ...who },
      body: JSON.stringify(body),
    });

  async function timelineOf(number: number, qs = "") {
    return json(
      await t.app.request(
        `/api/projects/${slug}/issues/${number}/timeline${qs}`,
        { headers: { cookie } },
      ),
    );
  }

  it("lands the comment and the status change together", async () => {
    const issue = await createIssue("Comment and close");
    const done = statusNamed("Done");
    const res = await submit(issue.number, {
      body: "shipping this",
      commands: [{ type: "status", status_id: done.id }],
    });
    expect(res.status).toBe(200);
    const result = await json(res);
    expect(result.comment.body).toBe("shipping this");
    expect(result.issue.status.id).toBe(done.id);

    const timeline = await timelineOf(issue.number);
    expect(
      timeline.items.map((i: { type: string; event_type?: string }) =>
        i.type === "event" ? i.event_type : "comment",
      ),
    ).toEqual(["opened", "comment", "closed"]);
  });

  it("rolls the comment back when a command is invalid", async () => {
    const issue = await createIssue("Atomic failure");
    const before = await timelineOf(issue.number);
    const res = await submit(issue.number, {
      body: "should never land",
      commands: [{ type: "label_add", label_id: 999_999 }],
    });
    expect(res.status).toBe(422);
    expect((await json(res)).error.message).toBe(
      "command[0]: unknown label_id",
    );

    const after = await timelineOf(issue.number);
    expect(after.items).toHaveLength(before.items.length);
    const issueAfter = await json(
      await t.app.request(`/api/projects/${slug}/issues/${issue.number}`, {
        headers: { cookie },
      }),
    );
    expect(issueAfter.labels).toEqual([]);
  });

  it("points at the offending command by index", async () => {
    const issue = await createIssue("Indexed errors");
    const done = statusNamed("Done");
    const res = await submit(issue.number, {
      body: "",
      commands: [
        { type: "status", status_id: done.id },
        { type: "status", status_id: 999_999 },
      ],
    });
    expect(res.status).toBe(422);
    expect((await json(res)).error.message).toBe(
      "command[1]: unknown status_id",
    );
    const issueAfter = await json(
      await t.app.request(`/api/projects/${slug}/issues/${issue.number}`, {
        headers: { cookie },
      }),
    );
    expect(issueAfter.status.name).toBe("Todo");
  });

  it("accepts commands with no body at all", async () => {
    const issue = await createIssue("Commands only");
    const progress = statusNamed("In Progress");
    const res = await submit(issue.number, {
      body: "",
      commands: [
        { type: "status", status_id: progress.id },
        { type: "assign", user_id: me.id },
      ],
    });
    expect(res.status).toBe(200);
    const result = await json(res);
    expect(result.comment).toBeNull();
    expect(result.issue.status.id).toBe(progress.id);
    expect(result.issue.assignees.map((a: { id: number }) => a.id)).toEqual([
      me.id,
    ]);

    const timeline = await timelineOf(issue.number);
    expect(
      timeline.items.map((i: { event_type?: string }) => i.event_type),
    ).toEqual(["opened", "status_changed", "assigned"]);
  });

  it("takes a body with no commands, like the plain comment path", async () => {
    const issue = await createIssue("Body only");
    const res = await submit(issue.number, {
      body: "just talking",
      commands: [],
    });
    expect(res.status).toBe(200);
    const result = await json(res);
    expect(result.comment.body).toBe("just talking");

    const timeline = await timelineOf(issue.number);
    expect(timeline.items.map((i: { type: string }) => i.type)).toEqual([
      "event",
      "comment",
    ]);
  });

  it("rejects a submission that is empty on both sides", async () => {
    const issue = await createIssue("Nothing at all");
    expect(
      (await submit(issue.number, { body: "", commands: [] })).status,
    ).toBe(422);
  });

  it("adds a label without dropping labels someone else added", async () => {
    const issue = await createIssue("Incremental labels");
    const mine = await createLabel(`mine-${placement}`);
    const theirs = await createLabel(`theirs-${placement}`);
    // Someone else's label is already on the card; an incremental add must
    // not compile into a whole-set replacement that drops it.
    await t.app.request(`/api/projects/${slug}/issues/${issue.number}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ label_ids: [theirs.id] }),
    });

    const res = await submit(issue.number, {
      body: "",
      commands: [{ type: "label_add", label_id: mine.id }],
    });
    expect(res.status).toBe(200);
    const result = await json(res);
    expect(result.issue.labels.map((l: { id: number }) => l.id).sort()).toEqual(
      [mine.id, theirs.id].sort(),
    );

    const removed = await submit(issue.number, {
      body: "",
      commands: [{ type: "label_remove", label_id: mine.id }],
    });
    expect(
      (await json(removed)).issue.labels.map((l: { id: number }) => l.id),
    ).toEqual([theirs.id]);
  });

  it("treats an already-true command as a successful no-op", async () => {
    const issue = await createIssue("Idempotent commands");
    const label = await createLabel(`idem-${placement}`);
    const progress = statusNamed("In Progress");
    const first = await submit(issue.number, {
      body: "",
      commands: [
        { type: "status", status_id: progress.id },
        { type: "label_add", label_id: label.id },
        { type: "assign", user_id: me.id },
      ],
    });
    expect(first.status).toBe(200);
    const before = await timelineOf(issue.number);

    const again = await submit(issue.number, {
      body: "",
      commands: [
        { type: "status", status_id: progress.id },
        { type: "label_add", label_id: label.id },
        { type: "assign", user_id: me.id },
        { type: "unassign", user_id: me.id },
        { type: "assign", user_id: me.id },
      ],
    });
    expect(again.status).toBe(200);
    const after = await timelineOf(issue.number);
    // Only the unassign/assign pair had anything to do.
    expect(after.items.length).toBe(before.items.length + 2);
    expect(
      (await json(again)).issue.assignees.map((a: { id: number }) => a.id),
    ).toEqual([me.id]);
  });

  it("applies repeated status commands in order, closing last", async () => {
    const issue = await createIssue("Two status commands");
    const progress = statusNamed("In Progress");
    const done = statusNamed("Done");
    const res = await submit(issue.number, {
      body: "",
      commands: [
        { type: "status", status_id: progress.id },
        { type: "status", status_id: done.id },
      ],
    });
    expect(res.status).toBe(200);
    expect((await json(res)).issue.status.id).toBe(done.id);
    const timeline = await timelineOf(issue.number);
    expect(
      timeline.items.map((i: { event_type?: string }) => i.event_type),
    ).toEqual(["opened", "status_changed", "closed"]);
  });

  it("records reopened when a command moves a closed card back", async () => {
    const issue = await createIssue("Reopen by command");
    const done = statusNamed("Done");
    const todo = statusNamed("Todo");
    await submit(issue.number, {
      body: "",
      commands: [{ type: "status", status_id: done.id }],
    });
    await submit(issue.number, {
      body: "",
      commands: [{ type: "status", status_id: todo.id }],
    });
    const timeline = await timelineOf(issue.number);
    expect(
      timeline.items.map((i: { event_type?: string }) => i.event_type),
    ).toEqual(["opened", "closed", "reopened"]);
  });

  it("scans references in the command submission's body", async () => {
    const target = await createIssue("Referenced by a command comment");
    const issue = await createIssue("Referencing card");
    const done = statusNamed("Done");
    const res = await submit(issue.number, {
      body: `fixed alongside #${target.number}`,
      commands: [{ type: "status", status_id: done.id }],
    });
    expect(res.status).toBe(200);
    const timeline = await timelineOf(target.number);
    expect(
      timeline.items.some(
        (i: { event_type?: string }) => i.event_type === "referenced",
      ),
    ).toBe(true);
  });

  it("requires writer, and hides the project from non-members", async () => {
    const issue = await createIssue("Permission gate");
    const done = statusNamed("Done");
    const payload = {
      body: "",
      commands: [{ type: "status", status_id: done.id }],
    };

    const reader = await addUserWithToken(t.ctx, `cmd-reader-${placement}`);
    await t.app.request(`/api/projects/${slug}/members/${reader.user.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ role: "reader" }),
    });
    expect((await submit(issue.number, payload, reader.headers)).status).toBe(
      403,
    );

    const stranger = await addUserWithToken(t.ctx, `cmd-outsider-${placement}`);
    expect((await submit(issue.number, payload, stranger.headers)).status).toBe(
      404,
    );

    const writer = await addUserWithToken(t.ctx, `cmd-writer-${placement}`);
    await t.app.request(`/api/projects/${slug}/members/${writer.user.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ role: "writer" }),
    });
    expect((await submit(issue.number, payload, writer.headers)).status).toBe(
      200,
    );
  });

  it("refuses to assign someone who is not a project member", async () => {
    const issue = await createIssue("Assign an outsider");
    const outsider = await addUserWithToken(
      t.ctx,
      `cmd-nonmember-${placement}`,
    );
    const res = await submit(issue.number, {
      body: "",
      commands: [{ type: "assign", user_id: outsider.user.id }],
    });
    expect(res.status).toBe(422);
    expect((await json(res)).error.message).toBe(
      "command[0]: user_id must be a project member",
    );
  });

  it("404s on an unknown issue", async () => {
    const done = statusNamed("Done");
    expect(
      (
        await submit(9999, {
          body: "",
          commands: [{ type: "status", status_id: done.id }],
        })
      ).status,
    ).toBe(404);
  });

  /**
   * `/hide-all` travels as a command so the comment and the hide land in one
   * transaction (T-307), which matters more now that hiding can also decline
   * somebody's question.
   */
  describe("comments_hide", () => {
    const say = async (number: number, body: string): Promise<number> => {
      const res = await t.app.request(
        `/api/projects/${slug}/issues/${number}/comments`,
        { method: "POST", headers: headers(), body: JSON.stringify({ body }) },
      );
      expect(res.status).toBe(201);
      return (await json(res)).id as number;
    };

    const issueOf = async (number: number) =>
      json(
        await t.app.request(`/api/projects/${slug}/issues/${number}`, {
          headers: { cookie },
        }),
      );

    it("hides the old comments and posts the new one in one call", async () => {
      const issue = await createIssue("hide everything before this");
      const first = await say(issue.number, "the exploration");
      const second = await say(issue.number, "more of it");

      const res = await submit(issue.number, {
        body: "the conclusion",
        commands: [
          { type: "comments_hide", hidden: true, comment_ids: [first, second] },
        ],
      });
      expect(res.status).toBe(200);
      const result = await json(res);
      expect(result.hide).toEqual({ hidden: [first, second], unchanged: [] });

      const timeline = await timelineOf(issue.number);
      const bodies = Object.fromEntries(
        timeline.items
          .filter((i: { type: string }) => i.type === "comment")
          .map((i: { id: number; body: string }) => [i.id, i.body]),
      );
      expect(bodies[first]).toBe("");
      expect(bodies[second]).toBe("");
      // The comment this submission created is never among the hidden: the
      // selection was computed before it existed.
      expect(bodies[result.comment.id]).toBe("the conclusion");
    });

    it("writes nothing at all when one id is from another card", async () => {
      const issue = await createIssue("a stale id");
      const elsewhere = await createIssue("another card");
      const foreign = await say(elsewhere.number, "not yours");
      const before = await timelineOf(issue.number);

      const res = await submit(issue.number, {
        body: "should not survive",
        commands: [
          { type: "comments_hide", hidden: true, comment_ids: [foreign] },
        ],
      });
      expect(res.status).toBe(422);
      expect((await timelineOf(issue.number)).items).toEqual(before.items);
      expect((await timelineOf(elsewhere.number)).items[1].body).toBe(
        "not yours",
      );
    });

    it("leaves updated_at alone for a submission that only hides", async () => {
      const issue = await createIssue("a quiet hide");
      const id = await say(issue.number, "the exploration");
      const before = (await issueOf(issue.number)).updated_at;

      const res = await submit(issue.number, {
        body: "",
        commands: [{ type: "comments_hide", hidden: true, comment_ids: [id] }],
      });
      expect(res.status).toBe(200);
      // Nothing was settled here, so nothing else claims the card as
      // activity — a decline or a resolve would, and rightly.
      expect((await json(res)).hide.settled).toBeUndefined();
      expect((await issueOf(issue.number)).updated_at).toBe(before);
    });

    it("bumps updated_at when the same submission also moves the card", async () => {
      const issue = await createIssue("a loud hide");
      const id = await say(issue.number, "the exploration");
      const before = (await issueOf(issue.number)).updated_at;
      const done = statusNamed("Done");

      const res = await submit(issue.number, {
        body: "",
        commands: [
          { type: "comments_hide", hidden: true, comment_ids: [id] },
          { type: "status", status_id: done.id },
        ],
      });
      expect(res.status).toBe(200);
      expect((await issueOf(issue.number)).updated_at).not.toBe(before);
    });
  });

  /**
   * `/approve` and `/request-changes` (T-1002): the review lands with the
   * comment and the other commands, or nothing does.
   */
  describe("spec_review", () => {
    let pusher: Awaited<ReturnType<typeof addUserWithToken>>;
    let reader: Awaited<ReturnType<typeof addUserWithToken>>;

    beforeAll(async () => {
      pusher = await addUserWithToken(t.ctx, `cmd-pusher-${placement}`, {
        kind: "machine",
        ownerId: me.id,
      });
      reader = await addUserWithToken(t.ctx, `cmd-spec-reader-${placement}`);
      for (const [who, role] of [
        [pusher, "writer"],
        [reader, "reader"],
      ] as const) {
        const res = await t.app.request(
          `/api/projects/${slug}/members/${who.user.id}`,
          { method: "PUT", headers: headers(), body: JSON.stringify({ role }) },
        );
        expect(res.status).toBe(204);
      }
    });

    const specCall = (
      number: number,
      suffix: string,
      body: unknown,
      who: Record<string, string>,
    ) =>
      t.app.request(`/api/projects/${slug}/issues/${number}/spec${suffix}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...who },
        body: JSON.stringify(body),
      });

    let pushes = 0;
    async function push(
      number: number,
      who: Record<string, string> = pusher.headers,
    ) {
      pushes += 1;
      const res = await specCall(
        number,
        "/push",
        { files: [{ path: "design.md", body: `# push ${pushes}\n` }] },
        who,
      );
      expect(res.status).toBe(200);
      return (await json(res)).version as number;
    }

    async function specCard(title: string) {
      const issue = await createIssue(title);
      const version = await push(issue.number);
      return { number: issue.number as number, version };
    }

    const issueOf = async (number: number) =>
      json(
        await t.app.request(`/api/projects/${slug}/issues/${number}`, {
          headers: { cookie },
        }),
      );

    const kinds = (timeline: {
      items: { type: string; event_type?: string; body?: string }[];
    }) =>
      timeline.items.map((i) =>
        i.type === "event" ? i.event_type : `comment:${i.body}`,
      );

    it("approves with the comment and the status in one submission", async () => {
      const card = await specCard("Approve and move");
      const next = statusNamed("Next");
      const res = await submit(card.number, {
        body: "Read it once.\n\nFine by me",
        commands: [
          { type: "spec_review", verdict: "approve", version: card.version },
          { type: "status", status_id: next.id },
        ],
      });
      expect(res.status).toBe(200);
      const result = await json(res);
      expect(result.comment.body).toBe("Read it once.\n\nFine by me");
      expect(result.issue.spec_review_status).toBe("approved");
      expect(result.issue.status.id).toBe(next.id);

      const timeline = await timelineOf(card.number);
      expect(kinds(timeline)).toEqual([
        "opened",
        "spec_pushed",
        "comment:Read it once.\n\nFine by me",
        "spec_review",
        "status_changed",
      ]);
      const review = timeline.items.find(
        (i: { event_type?: string }) => i.event_type === "spec_review",
      );
      expect(review.payload).toEqual({
        version: card.version,
        verdict: "approve",
        comment_id: null,
        annotation_count: 0,
      });
      const spec = await json(
        await t.app.request(
          `/api/projects/${slug}/issues/${card.number}/spec`,
          { headers: { cookie } },
        ),
      );
      expect(spec.review_status).toBe("approved");
      expect(spec.viewer_review.approved_in_current_round).toBe(true);
    });

    it("writes a request for changes' summary as a comment of its own", async () => {
      const card = await specCard("Request changes");
      const res = await submit(card.number, {
        body: "",
        commands: [
          {
            type: "spec_review",
            verdict: "request_changes",
            version: card.version,
            body: "  split the plan in two  ",
          },
        ],
      });
      expect(res.status).toBe(200);
      const result = await json(res);
      expect(result.comment).toBeNull();
      expect(result.issue.spec_review_status).toBe("changes_requested");

      const timeline = await timelineOf(card.number);
      expect(kinds(timeline)).toEqual([
        "opened",
        "spec_pushed",
        "comment:split the plan in two",
        "spec_review",
      ]);
      const summary = timeline.items.find(
        (i: { type: string }) => i.type === "comment",
      );
      const review = timeline.items.find(
        (i: { event_type?: string }) => i.event_type === "spec_review",
      );
      expect(review.payload).toMatchObject({
        verdict: "request_changes",
        comment_id: summary.id,
      });
    });

    it("publishes the review's events and the spec's change", async () => {
      const card = await specCard("Review events");
      const seen: string[] = [];
      const unsubscribe = t.ctx.bus.subscribe((_projectId, event) => {
        if (event.issue_number === card.number) {
          seen.push(`${event.entity}:${event.action}`);
        }
      });
      try {
        const res = await submit(card.number, {
          body: "",
          commands: [
            {
              type: "spec_review",
              verdict: "approve",
              version: card.version,
              body: "ok",
            },
          ],
        });
        expect(res.status).toBe(200);
      } finally {
        unsubscribe();
      }
      expect(seen).toEqual([
        "timeline:created",
        "timeline:created",
        "spec:updated",
        "issue:updated",
      ]);
    });

    async function refused(
      number: number,
      command: Record<string, unknown>,
      status: number,
      message: string,
      who: Record<string, string> = { cookie },
    ) {
      const before = await issueOf(number);
      const timelineBefore = await timelineOf(number);
      const res = await submit(
        number,
        {
          body: "must not land",
          commands: [
            command,
            { type: "status", status_id: statusNamed("Next").id },
          ],
        },
        who,
      );
      expect(res.status).toBe(status);
      expect((await json(res)).error.message).toContain(message);
      const after = await issueOf(number);
      expect(after.status.id).toBe(before.status.id);
      expect(after.spec_review_status).toBe(before.spec_review_status);
      expect(after.updated_at).toBe(before.updated_at);
      expect((await timelineOf(number)).items).toEqual(timelineBefore.items);
    }

    it("refuses a card with no spec", async () => {
      const issue = await createIssue("No spec");
      await refused(
        issue.number,
        { type: "spec_review", verdict: "approve", version: 1 },
        404,
        "this issue has no spec",
      );
    });

    it("refuses a version that is no longer the current one", async () => {
      const card = await specCard("Moved on");
      const v2 = await push(card.number);
      await refused(
        card.number,
        { type: "spec_review", verdict: "approve", version: card.version },
        409,
        `the spec moved to v${v2} while you were reviewing v${card.version}`,
      );
    });

    it("refuses a verdict from the account that pushed the version", async () => {
      const issue = await createIssue("Pushed by me");
      const version = await push(issue.number, { cookie });
      for (const verdict of ["approve", "request_changes"]) {
        await refused(
          issue.number,
          { type: "spec_review", verdict, version },
          403,
          `v${version} was pushed by this account`,
        );
      }
    });

    it("refuses a withdrawn version", async () => {
      const card = await specCard("Withdrawn");
      const res = await specCall(
        card.number,
        "/withdraw",
        { version: card.version },
        pusher.headers,
      );
      expect(res.status).toBe(200);
      await refused(
        card.number,
        { type: "spec_review", verdict: "request_changes", version: 1 },
        409,
        `the current spec v${card.version} is withdrawn`,
      );
    });

    it("refuses a second approval in the same round", async () => {
      const card = await specCard("Approved twice");
      const review = {
        type: "spec_review",
        verdict: "approve",
        version: card.version,
      };
      expect(
        (await submit(card.number, { body: "", commands: [review] })).status,
      ).toBe(200);
      await refused(
        card.number,
        review,
        409,
        `you already approved v${card.version} in the current review round`,
      );
    });

    it("refuses a role without spec.review", async () => {
      const card = await specCard("Reader reviews");
      const res = await submit(
        card.number,
        {
          body: "",
          commands: [
            { type: "spec_review", verdict: "approve", version: card.version },
          ],
        },
        reader.headers,
      );
      expect(res.status).toBe(403);
      expect((await issueOf(card.number)).spec_review_status).toBe(
        "unreviewed",
      );
    });

    it("takes one review per submission", async () => {
      const card = await specCard("Two reviews");
      const review = {
        type: "spec_review",
        verdict: "approve",
        version: card.version,
      };
      const res = await submit(card.number, {
        body: "",
        commands: [review, { ...review, verdict: "request_changes" }],
      });
      expect(res.status).toBe(422);
    });
  });

  it("publishes the comment first, its events next, the issue last", async () => {
    const issue = await createIssue("SSE order");
    const done = statusNamed("Done");
    const seen: { entity: string; action: string }[] = [];
    const unsubscribe = t.ctx.bus.subscribe((_projectId, event) => {
      if (event.issue_number === issue.number) {
        seen.push({ entity: event.entity, action: event.action });
      }
    });
    try {
      expect(
        (
          await submit(issue.number, {
            body: "closing",
            commands: [{ type: "status", status_id: done.id }],
          })
        ).status,
      ).toBe(200);
    } finally {
      unsubscribe();
    }
    expect(seen).toEqual([
      { entity: "timeline", action: "created" },
      { entity: "timeline", action: "created" },
      { entity: "issue", action: "updated" },
    ]);
  });
});
