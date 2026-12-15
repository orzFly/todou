import { describe, expect, it } from "vitest";
import {
  AgentCreateInput,
  AgentUpdateInput,
  AutolinkPrefix,
  BlockClearedPayload,
  BlockEdgePayload,
  BlockRef,
  ChangeEvent,
  CommandSubmitInput,
  ISSUE_BULK_MAX_NUMBERS,
  IssueBulkInput,
  IssueCreateInput,
  IssueListQuery,
  IssuesReadInput,
  Label,
  LabelName,
  LabelUpdateInput,
  Login,
  MACRO_BODY_MAX,
  MACRO_LIST_MAX,
  MACRO_NAME_MAX,
  MACRO_TITLE_MAX,
  MacroOrderInput,
  MeUpdateInput,
  MyMacroCreateInput,
  MyMacroUpdateInput,
  ProjectMacroCreateInput,
  ProjectMacroUpdateInput,
  ProjectSlug,
  TimelineComment,
  TimelineEvent,
  TimelineItem,
  TokenCreateInput,
} from "../src/index.ts";

describe("ProjectSlug", () => {
  it("accepts lowercase slugs", () => {
    expect(ProjectSlug.parse("todou-core")).toBe("todou-core");
  });

  it("rejects uppercase and leading dash", () => {
    expect(ProjectSlug.safeParse("Todou").success).toBe(false);
    expect(ProjectSlug.safeParse("-x").success).toBe(false);
  });
});

describe("AutolinkPrefix (T-784)", () => {
  it("accepts cross-repository and Gerrit shapes", () => {
    expect(AutolinkPrefix.safeParse("owner/repo#").success).toBe(true);
    expect(AutolinkPrefix.safeParse("+/").success).toBe(true);
  });

  it("rejects a space and a trailing number", () => {
    expect(AutolinkPrefix.safeParse("a b").success).toBe(false);
    expect(AutolinkPrefix.safeParse("x/1").success).toBe(false);
  });
});

describe("Login", () => {
  it("accepts machine-style logins", () => {
    expect(Login.parse("review-bot")).toBe("review-bot");
  });
});

describe("display name inputs (T-149)", () => {
  it("trims before measuring, so a blank name cannot be stored", () => {
    // Display names are what the UI shows for a person; one made of spaces
    // renders as a nameless row everywhere.
    expect(MeUpdateInput.parse({ display_name: " X " }).display_name).toBe("X");
    expect(MeUpdateInput.safeParse({ display_name: "  " }).success).toBe(false);
    expect(
      AgentCreateInput.parse({ login: "bot-one", display_name: " Bot One " })
        .display_name,
    ).toBe("Bot One");
    expect(
      AgentCreateInput.safeParse({ login: "bot-one", display_name: " " })
        .success,
    ).toBe(false);
    expect(AgentUpdateInput.safeParse({ display_name: "\t\n" }).success).toBe(
      false,
    );
  });
});

describe("IssueCreateInput", () => {
  it("defaults body and id arrays", () => {
    const parsed = IssueCreateInput.parse({ title: "Dig potatoes" });
    expect(parsed.body).toBe("");
    expect(parsed.assignee_ids).toEqual([]);
    expect(parsed.label_ids).toEqual([]);
  });

  it("takes an empty or absent title (T-785)", () => {
    expect(IssueCreateInput.parse({ title: "", body: "x" }).title).toBe("");
    expect(IssueCreateInput.parse({ body: "x" }).title).toBe("");
  });
});

describe("IssueBulkInput (T-775)", () => {
  const label = { type: "label_add", label_id: 3 };

  it("takes the field commands", () => {
    expect(
      IssueBulkInput.safeParse({
        numbers: [1, 2],
        commands: [label, { type: "status", status_id: 1 }],
      }).success,
    ).toBe(true);
  });

  it("refuses comments_hide, which names one card's comments", () => {
    const parsed = IssueBulkInput.safeParse({
      numbers: [1],
      commands: [{ type: "comments_hide", hidden: true, comment_ids: [1] }],
    });
    expect(parsed.success).toBe(false);
  });

  it("needs at least one number and one command, and caps the numbers", () => {
    expect(
      IssueBulkInput.safeParse({ numbers: [], commands: [label] }).success,
    ).toBe(false);
    expect(
      IssueBulkInput.safeParse({ numbers: [1], commands: [] }).success,
    ).toBe(false);
    const many = Array.from(
      { length: ISSUE_BULK_MAX_NUMBERS + 1 },
      (_, i) => i + 1,
    );
    expect(
      IssueBulkInput.safeParse({ numbers: many, commands: [label] }).success,
    ).toBe(false);
  });

  it("refuses unknown keys", () => {
    expect(
      IssueBulkInput.safeParse({ numbers: [1], commands: [label], body: "x" })
        .success,
    ).toBe(false);
    expect(
      IssuesReadInput.safeParse({ numbers: [1], up_to: "x" }).success,
    ).toBe(false);
  });
});

describe("IssueListQuery", () => {
  it("parses csv ids and coerces numbers from query strings", () => {
    const parsed = IssueListQuery.parse({
      status: "1,2,3",
      assignee: "7",
      limit: "50",
    });
    expect(parsed.status).toEqual([1, 2, 3]);
    expect(parsed.assignee).toBe(7);
    expect(parsed.limit).toBe(50);
    expect(parsed.sort).toBe("created");
    expect(parsed.order).toBe("desc");
  });

  it("rejects malformed csv", () => {
    expect(IssueListQuery.safeParse({ status: "1,x" }).success).toBe(false);
  });
});

describe("TimelineItem", () => {
  const author = {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  };

  it("discriminates comments from events", () => {
    const comment = TimelineItem.parse({
      type: "comment",
      id: 1,
      author,
      body: "hello",
      created_at: "2026-08-11T12:00:00Z",
      edited_at: null,
      agent_context: null,
    });
    expect(comment.type).toBe("comment");

    const event = TimelineItem.parse({
      type: "event",
      id: 2,
      event_type: "status_changed",
      actor: author,
      payload: { from: "Todo", to: "Done" },
      created_at: "2026-08-11T12:00:01Z",
      agent_context: null,
    });
    expect(event.type).toBe("event");
  });

  it("rejects unknown event types", () => {
    const bad = TimelineItem.safeParse({
      type: "event",
      id: 3,
      event_type: "exploded",
      actor: author,
      payload: {},
      created_at: "2026-08-11T12:00:00Z",
    });
    expect(bad.success).toBe(false);
  });
});

describe("block timeline payloads (T-419)", () => {
  const edge = {
    edge_id: 9,
    role: "blocked" as const,
    other_project_id: 1,
    other_number: 366,
  };
  const cleared = {
    edge_id: 9,
    blocker_project_id: 1,
    blocker_number: 366,
  };

  it.each([
    ["old payload", edge, undefined],
    ["current slug", { ...edge, other_project: "acme" }, "acme"],
    ["redacted slug", { ...edge, other_project: null }, null],
  ])("accepts a block edge %s", (_name, payload, expected) => {
    expect(BlockEdgePayload.parse(payload).other_project).toBe(expected);
  });

  it.each([
    ["old payload", cleared, undefined],
    ["current slug", { ...cleared, blocker_project: "acme" }, "acme"],
    ["redacted slug", { ...cleared, blocker_project: null }, null],
  ])("accepts a block cleared %s", (_name, payload, expected) => {
    expect(BlockClearedPayload.parse(payload).blocker_project).toBe(expected);
  });

  it("rejects invalid slugs in the strict block payload schemas", () => {
    expect(
      BlockEdgePayload.safeParse({ ...edge, other_project: "Acme" }).success,
    ).toBe(false);
    expect(
      BlockEdgePayload.safeParse({ ...edge, other_project: 1 }).success,
    ).toBe(false);
    expect(
      BlockClearedPayload.safeParse({
        ...cleared,
        blocker_project: "-acme",
      }).success,
    ).toBe(false);
  });

  it("keeps TimelineEvent payload loose when an optional slug is invalid", () => {
    const event = TimelineEvent.parse({
      type: "event",
      id: 2,
      event_type: "block_added",
      actor: {
        id: 1,
        login: "user",
        display_name: "User",
        kind: "human",
        avatar_url: null,
        owner: null,
      },
      payload: { ...edge, other_project: "Acme" },
      created_at: "2026-08-11T12:00:01Z",
      agent_context: null,
    });
    expect(event.payload.other_project).toBe("Acme");
  });
});

describe("BlockRef.blocked_closed (T-886)", () => {
  const ref = {
    edge_id: 9,
    project_id: 1,
    project: "acme",
    number: 751,
    ref: "T-751",
    hidden: false,
    cleared_at: null,
    blocker_deleted: false,
  };

  it("reads a response from a server predating the field as open", () => {
    expect(BlockRef.parse(ref).blocked_closed).toBe(false);
  });

  it("keeps the value a current server sends", () => {
    expect(
      BlockRef.parse({ ...ref, blocked_closed: true }).blocked_closed,
    ).toBe(true);
  });
});

describe("TokenCreateInput", () => {
  it("accepts a name without expiry", () => {
    expect(TokenCreateInput.parse({ name: "ci" }).expires_at).toBeUndefined();
  });
});

describe("ChangeEvent", () => {
  it("parses pointer events", () => {
    const e = ChangeEvent.parse({
      entity: "timeline",
      id: 12,
      action: "created",
      issue_number: 42,
    });
    expect(e.issue_number).toBe(42);
  });
});

describe("AgentContext on timeline items", () => {
  const base = {
    type: "comment",
    id: 1,
    author: {
      id: 2,
      login: "claude",
      display_name: "Claude",
      kind: "machine",
      avatar_url: null,
      owner: null,
    },
    body: "hi",
    created_at: "2026-08-11T00:00:00Z",
    edited_at: null,
  };

  it("accepts null and populated agent_context, rejects missing", () => {
    // The server always emits the field; a missing one is a contract break.
    expect(TimelineComment.safeParse(base).success).toBe(false);
    expect(
      TimelineComment.safeParse({ ...base, agent_context: null }).success,
    ).toBe(true);
    const populated = TimelineComment.safeParse({
      ...base,
      agent_context: {
        agent: "claude-code",
        session_id: "s",
        model: "claude-fable-5",
      },
    });
    expect(populated.success).toBe(true);
  });

  it("rejects malformed agent_context", () => {
    expect(
      TimelineComment.safeParse({ ...base, agent_context: { agent: "" } })
        .success,
    ).toBe(false);
  });
});

describe("LabelName (T-136)", () => {
  it("canonicalizes whitespace", () => {
    expect(LabelName.parse("  area:   cli  ")).toBe("area: cli");
  });

  it("refuses commas and names that collapse to nothing", () => {
    expect(LabelName.safeParse("a,b").success).toBe(false);
    expect(LabelName.safeParse("   ").success).toBe(false);
    expect(LabelName.safeParse("x".repeat(61)).success).toBe(false);
  });

  it("measures the length after canonicalizing, not before", () => {
    expect(LabelName.parse(`  ${"x".repeat(60)}  `)).toHaveLength(60);
  });

  it("leaves the read schema permissive so old rows stay readable", () => {
    // A label stored before the rule existed must still list, and must
    // still be renameable to something legal.
    const stored = Label.parse({ id: 1, name: "a,b", color: "#3b82f6" });
    expect(stored.name).toBe("a,b");
    expect(LabelUpdateInput.parse({ name: "a b" }).name).toBe("a b");
  });
});

describe("macro inputs (T-1002)", () => {
  const comment = {
    kind: "comment",
    name: "LGTM",
    body: "Looks good\n/approve",
  };

  it("trims the name and title, and measures them after trimming", () => {
    const parsed = MyMacroCreateInput.parse({
      kind: "issue",
      name: `  ${"n".repeat(MACRO_NAME_MAX)}  `,
      title: `  ${"t".repeat(MACRO_TITLE_MAX)}  `,
      body: "x",
    });
    expect(parsed.name).toHaveLength(MACRO_NAME_MAX);
    expect(parsed.title).toHaveLength(MACRO_TITLE_MAX);
    expect(
      MyMacroCreateInput.safeParse({
        ...comment,
        name: "n".repeat(MACRO_NAME_MAX + 1),
      }).success,
    ).toBe(false);
    expect(
      ProjectMacroCreateInput.safeParse({
        kind: "issue",
        name: "x",
        title: "t".repeat(MACRO_TITLE_MAX + 1),
        body: "x",
      }).success,
    ).toBe(false);
    expect(
      MyMacroCreateInput.safeParse({ ...comment, name: "   " }).success,
    ).toBe(false);
  });

  it("keeps the body as written, refusing one that is blank or too long", () => {
    const parsed = MyMacroCreateInput.parse({ ...comment, body: "  hi\n" });
    expect(parsed.body).toBe("  hi\n");
    expect(parsed.project_id).toBeNull();
    expect(
      MyMacroCreateInput.safeParse({ ...comment, body: " \n " }).success,
    ).toBe(false);
    expect(
      ProjectMacroCreateInput.safeParse({
        ...comment,
        body: "x".repeat(MACRO_BODY_MAX + 1),
      }).success,
    ).toBe(false);
    expect(ProjectMacroUpdateInput.safeParse({ body: "" }).success).toBe(false);
  });

  it("gives a comment macro no title, and lets an issue macro's be empty", () => {
    expect(
      MyMacroCreateInput.safeParse({ ...comment, title: "Weekly" }).success,
    ).toBe(false);
    expect(
      ProjectMacroCreateInput.safeParse({ ...comment, title: "Weekly" })
        .success,
    ).toBe(false);
    expect(MyMacroCreateInput.parse({ ...comment, title: "  " }).title).toBe(
      "",
    );
    expect(
      ProjectMacroCreateInput.parse({ ...comment, kind: "issue", title: "" })
        .title,
    ).toBe("");
  });

  it("needs a field to update, and refuses the kind and unknown keys", () => {
    expect(MyMacroUpdateInput.safeParse({}).success).toBe(false);
    expect(ProjectMacroUpdateInput.safeParse({}).success).toBe(false);
    expect(MyMacroUpdateInput.parse({ project_id: null }).project_id).toBe(
      null,
    );
    expect(MyMacroUpdateInput.parse({ title: null }).title).toBe(null);
    expect(MyMacroUpdateInput.safeParse({ kind: "issue" }).success).toBe(false);
    expect(
      ProjectMacroUpdateInput.safeParse({ name: "x", project_id: 1 }).success,
    ).toBe(false);
  });

  it("caps an order at one full list", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(
      MacroOrderInput.safeParse({ kind: "comment", ids: ids(MACRO_LIST_MAX) })
        .success,
    ).toBe(true);
    expect(
      MacroOrderInput.safeParse({
        kind: "comment",
        ids: ids(MACRO_LIST_MAX + 1),
      }).success,
    ).toBe(false);
    expect(MacroOrderInput.safeParse({ kind: "x", ids: [] }).success).toBe(
      false,
    );
  });
});

describe("the spec_review command (T-1002)", () => {
  const review = { type: "spec_review", verdict: "approve", version: 3 };

  it("takes approve and request_changes, and no other verdict", () => {
    expect(CommandSubmitInput.safeParse({ commands: [review] }).success).toBe(
      true,
    );
    expect(
      CommandSubmitInput.safeParse({
        commands: [{ ...review, verdict: "request_changes" }],
      }).success,
    ).toBe(true);
    expect(
      CommandSubmitInput.safeParse({
        commands: [{ ...review, verdict: "comment" }],
      }).success,
    ).toBe(false);
    expect(
      CommandSubmitInput.safeParse({ commands: [{ ...review, version: 0 }] })
        .success,
    ).toBe(false);
  });

  it("trims the summary, refusing one that is blank", () => {
    const parsed = CommandSubmitInput.parse({
      commands: [{ ...review, body: "  split the plan  " }],
    });
    expect(parsed.commands[0]).toEqual({ ...review, body: "split the plan" });
    expect(
      CommandSubmitInput.safeParse({ commands: [{ ...review, body: "  " }] })
        .success,
    ).toBe(false);
  });

  it("takes one review per submission", () => {
    const parsed = CommandSubmitInput.safeParse({
      commands: [review, { ...review, verdict: "request_changes" }],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["commands"]);
  });

  it("stays out of the bulk commands", () => {
    expect(
      IssueBulkInput.safeParse({ numbers: [1], commands: [review] }).success,
    ).toBe(false);
  });
});
