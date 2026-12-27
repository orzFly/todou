/**
 * A list keeps up with a change to any card it shows, the ones Load more
 * brought included, whoever makes the change (T-1119).
 */
import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, waitFor } from "@testing-library/react";
import type {
  Issue,
  IssueBulkInput,
  IssueCounts,
  IssueListItem,
  Label,
  Status,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type IssueSearch,
  issueCountsQuery,
  useIssueChangeMutation,
  useIssueStatusMutation,
} from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import {
  applyInvalidation,
  type IssueListVerdict,
} from "../src/api/useUserEvents.ts";
import { FlatIssueList, GroupedIssueList } from "../src/pages/issue-list.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const status = (id: number, name: string, position: number): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position,
  is_default: false,
  remind_once: false,
});
const NEXT = status(1, "Next", 1);
const TRIAGE = status(2, "Triage", 2);
const STATUSES = [NEXT, TRIAGE];
const BUG: Label = { id: 7, name: "bug", color: "#ef4444" };

const card = (number: number, at: Status): IssueListItem => ({
  id: 1000 + number,
  number,
  title: `card ${number}`,
  body_preview: null,
  status: at,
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
});

/**
 * A project of 70 cards in Triage and 2 in Next, newest change first, paged
 * as the server pages. A cursor is a place in the list as it stands, so a
 * page read from an old one shows what it would have missed.
 */
function serve() {
  const server = {
    cards: [
      ...Array.from({ length: 70 }, (_, i) => card(i + 1, TRIAGE)),
      card(101, NEXT),
      card(102, NEXT),
    ],
    reads: [] as { status?: number; cursor?: string; limit?: number }[],
    /** The next write waits for this, then fails if it says so. */
    write: Promise.resolve() as Promise<void>,
    patch(number: number, change: Partial<IssueListItem>) {
      const was = server.cards.find((c) => c.number === number);
      if (was === undefined) throw new Error(`no card ${number}`);
      server.cards = [
        { ...was, ...change },
        ...server.cards.filter((c) => c !== was),
      ];
      return server.cards[0] as IssueListItem;
    },
    in: (at: Status) =>
      server.cards.filter((c) => c.status.id === at.id).map((c) => c.number),
  };
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, query = {}) => {
    const { status, cursor, limit } = query as {
      status?: number[];
      cursor?: string;
      limit?: number;
    };
    server.reads.push({ status: status?.[0], cursor, limit });
    const all = server.cards.filter(
      (c) => status === undefined || status.includes(c.status.id),
    );
    const from = Number(cursor ?? 0);
    const to = from + (limit ?? 30);
    return {
      items: all.slice(from, to),
      next_cursor: to < all.length ? String(to) : null,
    };
  });
  vi.spyOn(api, "getIssueCounts").mockImplementation(
    async (): Promise<IssueCounts> => ({
      open: server.cards.length,
      closed: 0,
      by_status: Object.fromEntries(
        STATUSES.map((s) => [String(s.id), server.in(s).length]),
      ),
    }),
  );
  vi.spyOn(api, "updateIssue").mockImplementation(
    async (_slug, number, input) => {
      await server.write;
      return {
        ...server.patch(number, {
          ...(input.status_id === undefined
            ? {}
            : { status: STATUSES.find((s) => s.id === input.status_id) }),
        }),
        body: "",
      } as Issue;
    },
  );
  vi.spyOn(api, "bulkIssueCommands").mockImplementation((async (
    _slug: string,
    input: IssueBulkInput,
  ) => {
    const change =
      input.commands[0]?.type === "status"
        ? { status: NEXT }
        : { labels: [BUG] };
    for (const n of input.numbers) server.patch(n, change);
  }) as unknown as typeof api.bulkIssueCommands);
  return server;
}

/** Writes made from somewhere else on the page, as the card beside it does. */
function Elsewhere({ number }: { number: number }) {
  const move = useIssueStatusMutation();
  const change = useIssueChangeMutation();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          move.mutate({ slug: "p", issueNumber: number, status: NEXT })
        }
      >
        move
      </button>
      <button
        type="button"
        onClick={() =>
          change.mutate({
            slug: "p",
            issueNumbers: [number],
            change: { kind: "label", label: BUG, add: true },
          })
        }
      >
        label
      </button>
      <button
        type="button"
        onClick={() =>
          change.mutate({
            slug: "p",
            issueNumbers: [number, number + 1],
            change: { kind: "status", status: NEXT },
          })
        }
      >
        move two
      </button>
    </>
  );
}

const props = { slug: "p", statuses: STATUSES, allLabels: [BUG], typed: "" };

function Grouped({ search }: { search: IssueSearch }) {
  const counts = useQuery(issueCountsQuery("p", search)).data;
  return counts === undefined ? null : (
    <GroupedIssueList {...props} search={search} counts={counts} />
  );
}

/** The list with its second page read, and a card of that page to change. */
async function mount(kind: "grouped" | "flat", number = 45) {
  const server = serve();
  const client = testQueryClient();
  const search: IssueSearch = kind === "flat" ? { group: "none" } : {};
  const view = renderWithProviders(
    <>
      {kind === "flat" ? (
        <FlatIssueList {...props} search={search} />
      ) : (
        <Grouped search={search} />
      )}
      <Elsewhere number={number} />
    </>,
    client,
  );
  await view.findByText("card 1");
  fireEvent.click(await view.findByRole("button", { name: "Load more" }));
  await view.findByText(`card ${number}`);
  server.reads.length = 0;
  /** The numbers under a group's heading, or in the flat list. */
  const rows = (at?: Status) => {
    const root =
      at === undefined
        ? view.container
        : view.queryByRole("heading", { name: at.name })?.closest("section");
    return [...(root?.querySelectorAll("[data-return-id]") ?? [])].map(
      (row) => Number((row as HTMLElement).dataset.returnId) - 1000,
    );
  };
  const row = (n: number) =>
    view.container.querySelector<HTMLElement>(`[data-return-id="${1000 + n}"]`);
  const count = (at: Status) =>
    view
      .getByRole("heading", { name: at.name })
      .closest("section")
      ?.querySelector(".todou-group-count")?.textContent;
  /** What the change feed says of a write another client made. */
  const hear = (verdict: IssueListVerdict) =>
    act(async () =>
      applyInvalidation(client, {
        key: ["issues", "p"],
        scope: { issueRows: [verdict] },
      }),
    );
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));
  return { ...view, client, server, rows, row, count, hear, settled };
}

afterEach(() => vi.restoreAllMocks());

describe("a card Load more brought, changed on this page (T-1119)", () => {
  it("leaves its group for the other the moment it is moved", async () => {
    const view = await mount("grouped");
    let land = () => {};
    view.server.write = new Promise<void>((done) => {
      land = done;
    });
    fireEvent.click(view.getByText("move"));
    await waitFor(() => expect(view.rows(NEXT)).toEqual([45, 101, 102]));
    expect(view.rows(TRIAGE)).not.toContain(45);
    expect(view.count(TRIAGE)).toBe("69");
    expect(view.count(NEXT)).toBe("3");

    await act(async () => land());
    await view.settled();
    expect(view.rows(NEXT)).toEqual([45, 101, 102]);
    // As deep as it was read, and joined up: no card twice, none missing.
    expect(view.rows(TRIAGE)).toEqual(view.server.in(TRIAGE).slice(0, 60));
  });

  it("goes back where it was when the server refuses", async () => {
    const view = await mount("grouped");
    let refuse = () => {};
    view.server.write = new Promise<void>((_, fail) => {
      refuse = () => fail(new Error("no"));
    });
    const before = view.rows(TRIAGE);
    fireEvent.click(view.getByText("move"));
    await waitFor(() => expect(view.rows(NEXT)).toContain(45));
    await act(async () => refuse());
    await view.settled();
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual(before));
    expect(view.rows(NEXT)).toEqual([101, 102]);
    expect(view.count(TRIAGE)).toBe("70");
  });

  it("moves with the others of a selection", async () => {
    const view = await mount("grouped");
    fireEvent.click(view.getByText("move two"));
    await waitFor(() => expect(view.rows(NEXT)).toHaveLength(4));
    await view.settled();
    expect(view.rows(NEXT)).toEqual(view.server.in(NEXT));
    expect(view.rows(TRIAGE)).not.toContain(45);
    expect(view.rows(TRIAGE)).not.toContain(46);
  });

  it("wears its new status and labels in a flat list", async () => {
    const view = await mount("flat");
    fireEvent.click(view.getByText("move"));
    await waitFor(() => expect(view.row(45)?.textContent).toContain("Next"));
    fireEvent.click(view.getByText("label"));
    await waitFor(() => expect(view.row(45)?.textContent).toContain("bug"));
    await view.settled();
    expect(view.rows()).toEqual(
      view.server.cards.slice(0, 60).map((c) => c.number),
    );
  });
});

describe("a card Load more brought, changed by another client (T-1119)", () => {
  it("moves to its new group", async () => {
    const view = await mount("grouped");
    view.server.patch(45, { status: NEXT });
    await view.hear({
      verdict: "fields",
      number: 45,
      row: { kind: "fields", status_id: NEXT.id },
    });
    await waitFor(() => expect(view.rows(NEXT)).toEqual([45, 101, 102]));
    await waitFor(() =>
      expect(view.rows(TRIAGE)).toEqual(view.server.in(TRIAGE).slice(0, 60)),
    );
    await waitFor(() => expect(view.count(TRIAGE)).toBe("69"));
  });

  it("is drawn once, under its new title, when it is renamed", async () => {
    const view = await mount("grouped");
    view.server.patch(45, { title: "renamed" });
    await view.hear({ verdict: "activity", number: 45 });
    await view.findByText("renamed");
    expect(view.queryByText("card 45")).toBeNull();
    expect(view.rows(TRIAGE)).toEqual(view.server.in(TRIAGE).slice(0, 60));
  });

  it("costs one request for the group, however many pages it has read", async () => {
    const view = await mount("grouped");
    view.server.patch(45, { title: "renamed" });
    await view.hear({ verdict: "activity", number: 45 });
    await view.findByText("renamed");
    expect(view.server.reads).toEqual([
      { status: TRIAGE.id, cursor: undefined, limit: 90 },
    ]);
  });
});

describe("a group's count (T-1119)", () => {
  it("follows a move whose rows were read again before it was heard of", async () => {
    const view = await mount("grouped");
    view.server.patch(45, { status: NEXT });
    // Something else re-reads the rows between the write and its event.
    await act(async () => {
      await view.client.refetchQueries({
        queryKey: ["issues", "p"],
        predicate: (query) => query.queryKey[2] !== "counts",
      });
    });
    expect(view.count(NEXT)).toBe("2");
    await view.hear({
      verdict: "fields",
      number: 45,
      row: { kind: "fields", status_id: NEXT.id },
    });
    await waitFor(() => expect(view.count(NEXT)).toBe("3"));
    expect(view.count(TRIAGE)).toBe("69");
  });
});
