/**
 * The cards on a user's page follow a change made to them anywhere, the ones
 * Load more brought included (T-1121).
 */
import { act, fireEvent, waitFor } from "@testing-library/react";
import type { ChangeEvent, Status, UserIssueItem } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  applyInvalidation,
  invalidationsFor,
} from "../src/api/useUserEvents.ts";
import { UserIssuesSection } from "../src/components/user/user-issues-section.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const status = (id: number, name: string, category: Status["category"]) => ({
  id,
  name,
  category,
  color: "#123456",
  position: id,
  is_default: false,
  remind_once: false,
});
const TODO = status(1, "Todo", "open");
const NEXT = status(2, "Next", "open");
const DONE = status(3, "Done", "closed");

const project = (slug: string, id: number) => ({
  id,
  slug,
  name: slug,
  viewer_role: "admin" as const,
  ref_prefix: "T",
});
const ONE = project("one", 1);
const TWO = project("two", 2);

const card = (at: typeof ONE, number: number): UserIssueItem => ({
  // As two project databases number them: the same ids in both.
  id: 1000 + number,
  number,
  title: `${at.slug} ${number}`,
  body_preview: null,
  status: TODO,
  author: {
    id: 7,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-12-27T00:00:00Z",
  updated_at: "2026-12-27T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
  project: at,
});

/** 40 cards in each of two projects, newest change first, paged as served. */
function serve() {
  const server = {
    cards: Array.from({ length: 40 }, (_, i) => [
      card(ONE, i + 1),
      card(TWO, i + 1),
    ]).flat(),
    reads: 0,
    write(slug: string, number: number, change: Partial<UserIssueItem>) {
      const was = server.cards.find(
        (c) => c.project.slug === slug && c.number === number,
      ) as UserIssueItem;
      server.cards = [
        { ...was, ...change },
        ...server.cards.filter((c) => c !== was),
      ];
    },
    open: () =>
      server.cards
        .filter((c) => c.status.category === "open")
        .map((c) => c.title),
  };
  vi.spyOn(api, "listUserIssues").mockImplementation(async (_ref, query) => {
    server.reads++;
    const { after, limit } = (query ?? {}) as {
      after?: string;
      limit?: number;
    };
    const open = server.cards.filter((c) => c.status.category === "open");
    const from = Number(after ?? 0);
    const to = from + (limit ?? 30);
    return {
      items: open.slice(from, to),
      // A cursor always names a place; only `has_more` says one more is there.
      next_cursor: String(to),
      has_more: to < open.length,
    };
  });
  return server;
}

const THEIRS = { login: "alice", role: "any", state: "open" } as const;

async function mount({ pages = 1 } = {}) {
  const server = serve();
  const client = testQueryClient();
  const view = renderWithProviders(
    <UserIssuesSection {...THEIRS} onFilters={() => {}} />,
    client,
  );
  await view.findByText("one 1");
  const titles = () =>
    [...view.container.querySelectorAll(".todou-issue-row-title")].map((a) =>
      a.textContent?.trim(),
    );
  for (let page = 2; page <= pages; page++) {
    fireEvent.click(await view.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(titles()).toHaveLength(page * 30));
  }
  server.reads = 0;
  const row = (title: string) =>
    view.getByText(title).closest("li") as HTMLElement;
  /** What the change feed says after somebody else's write. */
  const hear = (slug: string, event: Partial<ChangeEvent>) =>
    act(async () => {
      for (const read of invalidationsFor(
        {
          entity: "issue",
          id: 1,
          action: "updated",
          ...event,
        } as ChangeEvent,
        slug,
      )) {
        applyInvalidation(client, read);
      }
    });
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));
  return { ...view, client, server, titles, row, hear, settled };
}

afterEach(() => vi.restoreAllMocks());

describe("their cards, changed by another client (T-1121)", () => {
  it("wear the new title and status", async () => {
    const view = await mount();
    view.server.write("two", 5, { title: "Renamed", status: NEXT });
    await view.hear("two", {
      issue_number: 5,
      list_row: { kind: "fields", status_id: NEXT.id },
    });
    await waitFor(() => expect(view.titles()[0]).toBe("Renamed"));
    expect(view.row("Renamed").textContent).toContain("Next");
    // The other project's card of the same number, and id, is its own.
    expect(view.titles()).toContain("one 5");
  });

  it("do so past the first page, and every page stays", async () => {
    const view = await mount({ pages: 2 });
    view.server.write("one", 25, { title: "Renamed deep" });
    await view.hear("one", {
      issue_number: 25,
      list_row: { kind: "activity" },
    });
    await waitFor(() => expect(view.titles()).toContain("Renamed deep"));
    await view.settled();
    expect(view.titles()).toEqual(view.server.open().slice(0, 60));
    // One request for the two pages, not one each.
    expect(view.server.reads).toBe(1);
  });

  it("leave when they are closed", async () => {
    const view = await mount({ pages: 2 });
    view.server.write("one", 22, { status: DONE });
    await view.hear("one", {
      issue_number: 22,
      list_row: { kind: "fields", status_id: DONE.id },
    });
    await waitFor(() => expect(view.titles()).not.toContain("one 22"));
    await view.settled();
    expect(view.titles()).toEqual(view.server.open().slice(0, 60));
  });

  it("show a comment on one of them, and ask nothing for one on another card", async () => {
    const view = await mount();
    await view.hear("one", {
      entity: "comment",
      action: "created",
      issue_number: 400,
    });
    await view.settled();
    expect(view.server.reads).toBe(0);

    view.server.write("one", 3, { unread: true, unread_comments: 2 });
    await view.hear("one", {
      entity: "comment",
      action: "created",
      issue_number: 3,
    });
    await waitFor(() =>
      expect(view.row("one 3").hasAttribute("data-unread")).toBe(true),
    );
  });

  it("end at the last card, though the server still names a cursor", async () => {
    const view = await mount({ pages: 2 });
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(view.titles()).toHaveLength(80));
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});

describe("their cards, read from the row (T-1121)", () => {
  it("lose the marker at once, and get it back when refused", async () => {
    let refuse = () => {};
    vi.spyOn(api, "markIssueRead").mockReturnValue(
      new Promise((_, fail) => {
        refuse = () => fail(new Error("no"));
      }),
    );
    const view = await mount();
    view.server.write("one", 3, { unread: true, unread_comments: 2 });
    await act(() => view.client.refetchQueries({ queryKey: ["user-issues"] }));
    const lit = () => view.row("one 3").hasAttribute("data-unread");
    await waitFor(() => expect(lit()).toBe(true));
    fireEvent.click(
      view.row("one 3").querySelector("button[aria-label*='read']") as Element,
    );
    await waitFor(() => expect(lit()).toBe(false));
    await act(async () => refuse());
    await waitFor(() => expect(lit()).toBe(true));
  });
});
