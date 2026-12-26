import { fireEvent, waitFor } from "@testing-library/react";
import type {
  InboxItem,
  InboxPage,
  IssueListItem,
  IssueListPage,
  MemberRole,
} from "@todou/shared";
import type { Action } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  clearAllUnread,
  clearInboxUnread,
  readInboxIssues,
} from "../src/api/reads.ts";
import { MarkAllReadButton } from "../src/components/issue/mark-all-read-button.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
});

const listItem = (
  number: number,
  overrides: Partial<IssueListItem> = {},
): IssueListItem => ({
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
  created_at: "2026-08-12T00:00:00Z",
  updated_at: "2026-08-12T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: true,
  unread_comments: 2,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
  ...overrides,
});

const inboxItem = (
  slug: string,
  number: number,
  overrides: Partial<InboxItem> = {},
): InboxItem => ({
  ...listItem(number),
  project: { id: slug.length, slug, name: `Project ${slug}` },
  last_activity_at: "2026-08-12T00:00:00Z",
  pending_spec_review: false,
  mentions_you: false,
  unblocked: false,
  ...overrides,
});

const closedItem = (
  slug: string,
  number: number,
  overrides: Partial<InboxItem> = {},
): InboxItem =>
  inboxItem(slug, number, {
    status: {
      id: 2,
      name: "Done",
      category: "closed",
      color: "#22c55e",
      position: 2,
      is_default: false,
      remind_once: false,
    },
    ...overrides,
  });

/** A status that reminds once (T-1001), as the canonical Backlog does. */
const BACKLOG = {
  id: 3,
  name: "Backlog",
  category: "open" as const,
  color: "#9ca3af",
  position: 0,
  is_default: false,
  remind_once: true,
};

describe("MarkAllReadButton (T-100)", () => {
  it("sweeps one project when given a slug", async () => {
    const spy = vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
    const view = renderWithProviders(
      <MarkAllReadButton slug="greenhouse" scopeName="this project" />,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ projects: ["greenhouse"] }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Marked this project as read",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
  });

  it("sweeps everything readable when the slug is omitted", async () => {
    const spy = vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
    const view = renderWithProviders(
      <MarkAllReadButton scopeName="the inbox" />,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    // An empty body is the cross-project scope — not "no projects".
    await waitFor(() => expect(spy).toHaveBeenCalledWith({}));
  });

  it("clears the markers it can reach before the request settles", async () => {
    let release: () => void = () => {};
    vi.spyOn(api, "markAllRead").mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ undo: "tok" });
      }),
    );
    const client = testQueryClient();
    const key = ["issues", "greenhouse", {}];
    client.setQueryData<IssueListPage>(key, {
      items: [listItem(1), listItem(2)],
      next_cursor: null,
    });
    const view = renderWithProviders(
      <MarkAllReadButton slug="greenhouse" />,
      client,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));

    await waitFor(() => {
      const page = client.getQueryData<IssueListPage>(key);
      expect(page?.items.every((i) => !i.unread)).toBe(true);
    });
    release();
  });

  it("leaves neighbouring projects' caches alone", async () => {
    vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
    const client = testQueryClient();
    const other = ["issues", "orchard", {}];
    client.setQueryData<IssueListPage>(other, {
      items: [listItem(9)],
      next_cursor: null,
    });
    const view = renderWithProviders(
      <MarkAllReadButton slug="greenhouse" />,
      client,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(client.getQueryData<IssueListPage>(other)?.items[0]?.unread).toBe(
      true,
    );
  });

  it("restores the caches and toasts when the sweep fails", async () => {
    vi.spyOn(api, "markAllRead").mockRejectedValue(new Error("boom"));
    const client = testQueryClient();
    const key = ["issues", "greenhouse", {}];
    client.setQueryData<IssueListPage>(key, {
      items: [listItem(1)],
      next_cursor: null,
    });
    const view = renderWithProviders(
      <MarkAllReadButton slug="greenhouse" />,
      client,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't mark greenhouse as read",
        { description: "boom" },
      ),
    );
    expect(client.getQueryData<IssueListPage>(key)?.items[0]?.unread).toBe(
      true,
    );
  });

  it("refreshes the inbox badge, which no event ever would (T-112)", async () => {
    vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
    const client = testQueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const view = renderWithProviders(
      <MarkAllReadButton slug="greenhouse" />,
      client,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: ["inbox"] }),
    );
    expect(spy).toHaveBeenCalledWith({ queryKey: ["issues", "greenhouse"] });
  });

  it("invalidates every project's list on a global sweep", async () => {
    vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
    const client = testQueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const view = renderWithProviders(<MarkAllReadButton />, client);
    fireEvent.click(await view.findByRole("button", { name: /mark .* read/i }));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: ["issues"] }),
    );
  });

  describe("Undo (T-814)", () => {
    const listKey = ["issues", "greenhouse", {}];
    const inboxKey = ["inbox"];

    /** Sweeps, then returns the toast's Undo with both caches fresh again. */
    async function sweepForUndo() {
      vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "tok" });
      const client = testQueryClient();
      const fill = () => {
        client.setQueryData<IssueListPage>(listKey, {
          items: [listItem(1)],
          next_cursor: null,
        });
        client.setQueryData<InboxPage>(inboxKey, {
          items: [inboxItem("greenhouse", 1)],
          truncated: false,
          unread_counts: { greenhouse: 1 },
        });
      };
      fill();
      const view = renderWithProviders(
        <MarkAllReadButton slug="greenhouse" />,
        client,
      );
      fireEvent.click(
        await view.findByRole("button", { name: /mark .* read/i }),
      );
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      // The sweep's own invalidation lands after its toast; refill so only
      // the undo's can mark the caches stale again.
      await waitFor(() =>
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true),
      );
      fill();
      const action = vi.mocked(toast.success).mock.calls[0]?.[1]
        ?.action as Action;
      return {
        client,
        undo: () => action.onClick({} as Parameters<Action["onClick"]>[0]),
      };
    }

    const stale = (client: ReturnType<typeof testQueryClient>) => [
      client.getQueryState(listKey)?.isInvalidated,
      client.getQueryState(inboxKey)?.isInvalidated,
    ];

    it("hands the sweep's token back and refreshes what it touched", async () => {
      const spy = vi.spyOn(api, "undoMarkAllRead").mockResolvedValue(undefined);
      const { client, undo } = await sweepForUndo();
      expect(stale(client)).toEqual([false, false]);
      undo();
      await waitFor(() => expect(stale(client)).toEqual([true, true]));
      expect(spy).toHaveBeenCalledWith({ undo: "tok" });
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("toasts a failed undo and still refreshes", async () => {
      vi.spyOn(api, "undoMarkAllRead").mockRejectedValue(new Error("boom"));
      const { client, undo } = await sweepForUndo();
      undo();
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't undo marking greenhouse as read",
          { description: "boom" },
        ),
      );
      await waitFor(() => expect(stale(client)).toEqual([true, true]));
    });
  });
});

describe("clearAllUnread", () => {
  it("clears every row on the page, unblocked included (T-935)", () => {
    const page: IssueListPage = {
      items: [
        listItem(1, { unblocked: true }),
        listItem(2, { unread_comments: 0 }),
      ],
      next_cursor: null,
    };
    for (const item of clearAllUnread(page).items) {
      expect(item).toMatchObject({
        unread: false,
        unread_comments: 0,
        unblocked: false,
      });
    }
  });
});

describe("clearAllUnread in a status that reminds once (T-1001)", () => {
  it("marks the spec and the questions as having reminded there alone", () => {
    const page: IssueListPage = {
      items: [
        listItem(1, {
          status: BACKLOG,
          open_questions: 1,
          spec_version: 1,
          spec_review_status: "unreviewed",
        }),
        listItem(2, {
          open_questions: 1,
          spec_version: 1,
          spec_review_status: "unreviewed",
        }),
      ],
      next_cursor: null,
    };
    const [backlog, todo] = clearAllUnread(page).items;
    expect(backlog).toMatchObject({
      unread: false,
      spec_review_reminded: true,
      questions_reminded: true,
    });
    expect(todo).toMatchObject({
      unread: false,
      spec_review_reminded: false,
      questions_reminded: false,
    });
  });
});

describe("clearInboxUnread", () => {
  const page = (): InboxPage => ({
    items: [
      inboxItem("greenhouse", 1),
      inboxItem("greenhouse", 2, { open_questions: 3, mentions_you: true }),
      inboxItem("greenhouse", 3, { pending_spec_review: true }),
      inboxItem("orchard", 4),
    ],
    truncated: false,
    unread_counts: { greenhouse: 3, orchard: 1 },
  });

  it("drops rows whose only reason was unread activity", () => {
    const patched = clearInboxUnread(page(), "greenhouse");
    expect(patched.items.map((i) => i.number)).toEqual([2, 3, 4]);
    expect(patched.unread_counts).toEqual({ greenhouse: 2, orchard: 1 });
  });

  it("keeps the other reasons but clears their markers", () => {
    const patched = clearInboxUnread(page(), "greenhouse");
    expect(patched.items[0]).toMatchObject({
      number: 2,
      unread: false,
      unread_comments: 0,
      mentions_you: false,
      muted: null,
      blocked_by: [],
      blocks: [],
      open_questions: 3,
    });
    expect(patched.items[1]).toMatchObject({
      number: 3,
      unread: false,
      pending_spec_review: true,
    });
  });

  it("leaves projects outside the scope untouched", () => {
    const patched = clearInboxUnread(page(), "greenhouse");
    expect(patched.items.at(-1)).toMatchObject({
      number: 4,
      unread: true,
      unread_comments: 2,
      muted: null,
      blocked_by: [],
      blocks: [],
    });
    expect(patched.unread_counts.orchard).toBe(1);
  });

  it("empties every project when the scope is global", () => {
    const patched = clearInboxUnread(page());
    expect(patched.items.map((i) => i.number)).toEqual([2, 3]);
    expect(patched.unread_counts).toEqual({ greenhouse: 2 });
  });

  it("clears complete plain-unread projects without mutating the snapshot", () => {
    const original: InboxPage = {
      items: [
        inboxItem("greenhouse", 1),
        inboxItem("greenhouse", 2),
        inboxItem("orchard", 3),
      ],
      unread_counts: { greenhouse: 2, orchard: 1 },
      truncated: false,
    };
    const snapshot = structuredClone(original);
    expect(clearInboxUnread(original)).toEqual({
      items: [],
      unread_counts: {},
      truncated: false,
    });
    expect(original).toEqual(snapshot);
  });

  it("preserves unreturned rows' provisional counts per project, not just visible survivors", () => {
    const original: InboxPage = {
      ...page(),
      unread_counts: { greenhouse: 100, orchard: 1, unseen: 50 },
      truncated: true,
    };
    const patched = clearInboxUnread(original);
    expect(patched.items.map((item) => item.number)).toEqual([2, 3]);
    // Only one greenhouse row is known to leave; the 97 unreturned
    // rows could still need attention. Orchard is complete and clears.
    expect(patched.unread_counts).toEqual({ greenhouse: 99, unseen: 50 });
    expect(patched.truncated).toBe(true);
    // Applying the sweep again cannot subtract the same row twice.
    expect(clearInboxUnread(patched)).toEqual(patched);
    expect(original.unread_counts).toEqual({
      greenhouse: 100,
      orchard: 1,
      unseen: 50,
    });
  });

  it("does not invent counts for an older server's missing count map", () => {
    const patched = clearInboxUnread({ ...page(), unread_counts: {} });
    expect(patched.items.map((item) => item.number)).toEqual([2, 3]);
    expect(patched.unread_counts).toEqual({});
  });

  it("takes out a row whose spec and questions remind once (T-1001)", () => {
    const patched = clearInboxUnread({
      items: [
        inboxItem("greenhouse", 6, {
          status: BACKLOG,
          pending_spec_review: true,
          open_questions: 2,
        }),
        inboxItem("greenhouse", 7, { pending_spec_review: true }),
      ],
      truncated: false,
      unread_counts: { greenhouse: 2 },
    });
    expect(patched.items.map((i) => i.number)).toEqual([7]);
    expect(patched.items[0]).toMatchObject({
      unread: false,
      pending_spec_review: true,
    });
    expect(patched.unread_counts).toEqual({ greenhouse: 1 });
  });

  it("takes out a closed card's row even with questions open (T-953)", () => {
    const patched = clearInboxUnread({
      items: [closedItem("greenhouse", 5, { open_questions: 1 })],
      truncated: false,
      unread_counts: { greenhouse: 1 },
    });
    expect(patched.items).toEqual([]);
    expect(patched.unread_counts).toEqual({});
  });
});

// The server's keep-check asks whether the reader may answer or review before
// a question or a spec holds a card; the optimistic half has to agree, or a
// read row sits there until the refetch takes it out.
describe("a question or a spec the reader cannot act on (T-1094)", () => {
  const waiting = (role?: MemberRole): InboxPage => {
    const project = { id: 10, slug: "greenhouse", name: "Greenhouse" };
    const acts = role === undefined || role === "writer" || role === "admin";
    return {
      items: [
        inboxItem("greenhouse", 1, {
          project: { ...project, viewer_role: role },
          open_questions: 2,
        }),
        // The server's own verdict: false for whoever cannot review.
        inboxItem("greenhouse", 2, {
          project: { ...project, viewer_role: role },
          spec_version: 1,
          spec_review_status: "unreviewed",
          pending_spec_review: acts,
        }),
      ],
      truncated: false,
      unread_counts: { greenhouse: 2 },
    };
  };
  const READS = [
    ["Mark all read", (page: InboxPage) => clearInboxUnread(page)],
    [
      "a read card",
      (page: InboxPage) => readInboxIssues(page, "greenhouse", [1, 2]),
    ],
  ] as const;

  for (const [how, read] of READS) {
    it.each(["guest", "reader", "reporter"] as const)(
      `leaves with ${how} for a %s, count and all`,
      (role) => {
        const patched = read(waiting(role));
        expect(patched.items).toEqual([]);
        expect(patched.unread_counts).toEqual({});
      },
    );

    // No role is a server older than the field, which holds it for everyone.
    it.each(["writer", "admin", undefined] as const)(
      `stays with ${how} for %s`,
      (role) => {
        const patched = read(waiting(role));
        expect(patched.items.map((item) => item.number)).toEqual([1, 2]);
        expect(patched.unread_counts).toEqual({ greenhouse: 2 });
      },
    );
  }
});

describe("readInboxIssues (T-953)", () => {
  const page = (): InboxPage => ({
    items: [
      inboxItem("greenhouse", 1),
      inboxItem("greenhouse", 2, { open_questions: 2, mentions_you: true }),
      inboxItem("greenhouse", 3, { pending_spec_review: true }),
      closedItem("greenhouse", 4, { open_questions: 1 }),
      // Same number as greenhouse's first row, in another project.
      inboxItem("orchard", 1),
    ],
    truncated: false,
    unread_counts: { greenhouse: 4, orchard: 1 },
  });
  const cards = (patched: InboxPage) =>
    patched.items.map((item) => `${item.project.slug}#${item.number}`);

  it("takes out a read row with nothing else waiting", () => {
    const patched = readInboxIssues(page(), "greenhouse", [1]);
    expect(cards(patched)).toEqual([
      "greenhouse#2",
      "greenhouse#3",
      "greenhouse#4",
      "orchard#1",
    ]);
    expect(patched.items.at(-1)).toMatchObject({
      unread: true,
      unread_comments: 2,
    });
    expect(patched.unread_counts).toEqual({ greenhouse: 3, orchard: 1 });
  });

  it("keeps a row waiting on a question or a spec, its markers cleared", () => {
    const original = page();
    const patched = readInboxIssues(
      {
        ...original,
        items: original.items.map((item) =>
          item.number === 3 ? { ...item, unblocked: true } : item,
        ),
      },
      "greenhouse",
      [2, 3],
    );
    expect(cards(patched)).toEqual(cards(original));
    const cleared = {
      unread: false,
      unread_comments: 0,
      mentions_you: false,
      unblocked: false,
    };
    expect(patched.items[1]).toMatchObject({ ...cleared, open_questions: 2 });
    expect(patched.items[2]).toMatchObject({
      ...cleared,
      pending_spec_review: true,
    });
    expect(patched.unread_counts).toEqual(original.unread_counts);
  });

  it("takes out a closed card's row even with questions open", () => {
    const patched = readInboxIssues(page(), "greenhouse", [4]);
    expect(cards(patched)).not.toContain("greenhouse#4");
    expect(patched.unread_counts).toEqual({ greenhouse: 3, orchard: 1 });
  });

  it("takes out a row whose spec and questions remind once (T-1001)", () => {
    const original = page();
    const patched = readInboxIssues(
      {
        ...original,
        items: original.items.map((item) =>
          item.number === 3 ? { ...item, status: BACKLOG } : item,
        ),
      },
      "greenhouse",
      [2, 3],
    );
    expect(cards(patched)).toEqual([
      "greenhouse#1",
      "greenhouse#2",
      "greenhouse#4",
      "orchard#1",
    ]);
    expect(patched.unread_counts).toEqual({ greenhouse: 3, orchard: 1 });
  });

  it("leaves the page it was given untouched", () => {
    const original = page();
    const snapshot = structuredClone(original);
    readInboxIssues(original, "greenhouse", [1, 2, 3, 4]);
    expect(original).toEqual(snapshot);
  });
});
