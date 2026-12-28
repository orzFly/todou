import type { InboxItem, MemberRole } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { groupInboxItems, inboxGroups } from "../src/api/inbox.ts";
import { matchesTab } from "../src/components/inbox/inbox-panel.tsx";

function makeItem(
  slug: string,
  number: number,
  overrides: Partial<InboxItem> = {},
): InboxItem {
  return {
    id: number,
    number,
    title: `issue ${number}`,
    body_preview: null,
    status: {
      id: 1,
      name: "Todo",
      category: "open",
      color: "#000000",
      position: 1,
      is_default: false,
      remind_once: false,
    },
    author: {
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    assignees: [],
    labels: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: true,
    unread_comments: 1,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
    project: { id: slug.length, slug, name: slug },
    last_activity_at: "2026-01-02T00:00:00Z",
    pending_spec_review: false,
    mentions_you: false,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    ...overrides,
  };
}

describe("inboxGroups (T-1193)", () => {
  const numbersOf = (items: InboxItem[]) =>
    inboxGroups(items).flatMap((group) => group.items.map((i) => i.number));
  const role = (viewer_role: MemberRole) => ({
    project: { id: 1, slug: "a", name: "a", viewer_role },
  });

  it("puts what waits on the reader first, by its answer or its review", () => {
    expect(
      numbersOf([
        makeItem("a", 1),
        makeItem("a", 2, { open_questions: 1 }),
        makeItem("a", 3, { mentions_you: true }),
        makeItem("a", 4, { pending_spec_review: true }),
      ]),
    ).toEqual([2, 4, 1, 3]);
  });

  it("does not where it has reminded, is closed, or waits on somebody else", () => {
    const closed = makeItem("a", 1).status;
    expect(
      numbersOf([
        makeItem("a", 1),
        makeItem("a", 2, { open_questions: 1, questions_reminded: true }),
        makeItem("a", 3, {
          pending_spec_review: true,
          spec_review_reminded: true,
        }),
        makeItem("a", 4, {
          open_questions: 1,
          status: { ...closed, category: "closed" },
        }),
        makeItem("a", 5, { open_questions: 1, ...role("guest") }),
        makeItem("a", 6, { open_questions: 1, ...role("writer") }),
      ]),
    ).toEqual([6, 1, 2, 3, 4, 5]);
  });
});

describe("groupInboxItems", () => {
  it("returns nothing for an empty inbox", () => {
    expect(groupInboxItems([])).toEqual([]);
  });

  it("groups by project, keeping the server's row order per group", () => {
    // Server order: newest first across projects.
    const items = [
      makeItem("b", 5, { last_activity_at: "2026-01-05T00:00:00Z" }),
      makeItem("a", 9, { last_activity_at: "2026-01-04T00:00:00Z" }),
      makeItem("b", 3, { last_activity_at: "2026-01-03T00:00:00Z" }),
      makeItem("a", 1, { last_activity_at: "2026-01-02T00:00:00Z" }),
    ];
    const groups = groupInboxItems(items);
    // First sighting of a project is its newest row, so group order
    // follows the newest row of each project.
    expect(groups.map((g) => g.project.slug)).toEqual(["b", "a"]);
    expect(groups[0]?.items.map((i) => i.number)).toEqual([5, 3]);
    expect(groups[1]?.items.map((i) => i.number)).toEqual([9, 1]);
  });

  it.each([
    ["all", {}],
    ["mentions", { mentions_you: true }],
    ["comments", { unread_comments: 2 }],
    ["specs", { pending_spec_review: true }],
    ["questions", { open_questions: 1 }],
  ] as const)(
    "preserves project and row order after filtering %s",
    (tab, reason) => {
      const quiet = { unread_comments: 0, unread: false };
      const items = [
        makeItem("empty", 10, quiet),
        makeItem("b", 9, { ...quiet, ...reason }),
        makeItem("a", 8, { ...quiet, ...reason }),
        makeItem("b", 7, { ...quiet, ...reason }),
        makeItem("a", 6, { ...quiet, ...reason }),
      ];
      expect(
        groupInboxItems(items.filter((item) => matchesTab(item, tab))).map(
          (group) => [
            group.project.slug,
            group.items.map((item) => item.number),
          ],
        ),
      ).toEqual([
        ...(tab === "all" ? [["empty", [10]]] : []),
        ["b", [9, 7]],
        ["a", [8, 6]],
      ]);
    },
  );
});

describe("matchesTab", () => {
  const weak = makeItem("p", 1, { unread_comments: 0 });
  const strong = makeItem("p", 2, { unread_comments: 4 });
  const spec = makeItem("p", 3, {
    unread: false,
    unread_comments: 0,
    pending_spec_review: true,
    spec_version: 2,
    spec_review_status: "unreviewed",
  });
  const question = makeItem("p", 4, {
    unread: false,
    unread_comments: 0,
    open_questions: 2,
  });
  const mention = makeItem("p", 5, {
    mentions_you: true,
    unread: false,
    unread_comments: 0,
    open_questions: 0,
    pending_spec_review: false,
  });

  it("all passes everything", () => {
    for (const item of [weak, strong, spec, question, mention]) {
      expect(matchesTab(item, "all")).toBe(true);
    }
  });

  it("comments means foreign comments, not just any unread", () => {
    expect(matchesTab(strong, "comments")).toBe(true);
    expect(matchesTab(weak, "comments")).toBe(false);
  });

  it("specs and questions track their pending flags", () => {
    expect(matchesTab(spec, "specs")).toBe(true);
    expect(matchesTab(strong, "specs")).toBe(false);
    expect(matchesTab(question, "questions")).toBe(true);
    expect(matchesTab(spec, "questions")).toBe(false);
  });

  it("leaves out a spec or a question that has already reminded (T-1001)", () => {
    const quietSpec = { ...spec, spec_review_reminded: true };
    const quietQuestion = { ...question, questions_reminded: true };
    expect(matchesTab(quietSpec, "specs")).toBe(false);
    expect(matchesTab(quietQuestion, "questions")).toBe(false);
    // The row is still here for something else, which All shows.
    expect(matchesTab(quietSpec, "all")).toBe(true);
    expect(matchesTab(quietQuestion, "all")).toBe(true);
    // Each flag answers for its own reason only.
    const both = {
      ...spec,
      open_questions: 1,
      spec_review_reminded: true,
    };
    expect(matchesTab(both, "specs")).toBe(false);
    expect(matchesTab(both, "questions")).toBe(true);
  });

  it("leaves out a question the reader's role cannot answer (T-1094)", () => {
    const as = (viewer_role?: MemberRole) => ({
      ...question,
      project: { ...question.project, viewer_role },
    });
    for (const role of ["guest", "reader", "reporter"] as const) {
      expect(matchesTab(as(role), "questions")).toBe(false);
      expect(matchesTab(as(role), "all")).toBe(true);
    }
    for (const role of ["writer", "admin", undefined] as const) {
      expect(matchesTab(as(role), "questions")).toBe(true);
    }
  });

  it("mentions reads only mentions_you, even with no other reason", () => {
    expect(matchesTab(mention, "mentions")).toBe(true);
    for (const item of [weak, strong, spec, question]) {
      expect(matchesTab(item, "mentions")).toBe(false);
    }
  });

  it.each(["comments", "specs", "questions"] as const)(
    "does not put a mention-only row in %s",
    (tab) => {
      expect(matchesTab(mention, tab)).toBe(false);
    },
  );
});
