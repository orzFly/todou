import type { IssueListItem, Status } from "@todou/shared";
import { describe, expect, it } from "vitest";
import type { BoardColumnPage } from "../src/api/board.ts";
import { shareIssuePages } from "../src/api/issue-pages.ts";

const todo: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: true,
  remind_once: false,
};

const card = (number: number, title = `issue ${number}`): IssueListItem => ({
  id: number * 10,
  number,
  title,
  body_preview: null,
  status: todo,
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [{ id: 1, name: "area:web", color: "#3b82f6" }],
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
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
});

const page = (items: IssueListItem[]): BoardColumnPage => ({
  items,
  next_cursor: null,
  pages: 1,
});

/** What a read brings back: equal cards, none of them the objects held. */
const fresh = (items: IssueListItem[]) =>
  items.map((item) => structuredClone(item));

describe("a board column's cards keep their objects (T-959)", () => {
  const held = page([card(1), card(2), card(3)]);

  it("keeps every card's object when one lands on top", () => {
    const landed = card(9);
    const next = shareIssuePages(
      held,
      page([landed, ...fresh(held.items)]),
    ) as BoardColumnPage;
    expect(next.items[0]).toBe(landed);
    held.items.forEach((item, i) => {
      expect(next.items[i + 1]).toBe(item);
    });
  });

  it("keeps every other card's object when one leaves", () => {
    const next = shareIssuePages(
      held,
      page(fresh([held.items[1], held.items[2]] as IssueListItem[])),
    ) as BoardColumnPage;
    expect(next.items).toHaveLength(2);
    expect(next.items[0]).toBe(held.items[1]);
    expect(next.items[1]).toBe(held.items[2]);
  });

  it("gives a changed card a new object, sharing what did not change", () => {
    const [first, second, third] = fresh(held.items) as IssueListItem[];
    const next = shareIssuePages(
      held,
      page([first, { ...second, title: "renamed" }, third] as IssueListItem[]),
    ) as BoardColumnPage;
    expect(next.items[0]).toBe(held.items[0]);
    expect(next.items[2]).toBe(held.items[2]);
    expect(next.items[1]).not.toBe(held.items[1]);
    expect(next.items[1]?.title).toBe("renamed");
    expect(next.items[1]?.labels).toBe(held.items[1]?.labels);
  });

  it("keeps the page itself when nothing changed", () => {
    expect(shareIssuePages(held, page(fresh(held.items)))).toBe(held);
  });

  it("shares as react-query does when either side is not a page", () => {
    const next = page(fresh(held.items));
    expect(shareIssuePages(undefined, next)).toBe(next);
    expect(shareIssuePages(held, undefined)).toBeUndefined();
  });
});
