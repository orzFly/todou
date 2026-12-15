import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { IssueListItem, IssueListPage, Status } from "@todou/shared";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMoveSelection } from "../src/components/issue/bulk-status-menu.tsx";
import { testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
}));
const { toast } = await import("sonner");

const todo: Status = {
  id: 2,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 1,
  is_default: true,
  remind_once: false,
};
const next: Status = {
  id: 5,
  name: "Next",
  category: "open",
  color: "#f59e0b",
  position: 4,
  is_default: false,
  remind_once: false,
};
const done: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#22c55e",
  position: 6,
  is_default: false,
  remind_once: false,
};

function item(number: number, status: Status): IssueListItem {
  return {
    id: number,
    number,
    title: `card ${number}`,
    body_preview: null,
    status,
    author: {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    assignees: [],
    labels: [],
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
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type Bulk = { numbers: number[]; commands: { status_id?: number }[] };

/** The bulk requests sent, and whether the server takes them. */
function mount(rows: IssueListItem[], numbers: number[], refuse = false) {
  const bulks: Bulk[] = [];
  vi.stubGlobal("fetch", (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://test");
    if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
      bulks.push(JSON.parse(String(init.body)) as Bulk);
      if (refuse) return json({ error: "issue #99 not found" }, 404);
      return json({ issues: [] });
    }
    return json({ issues: [] });
  }) as typeof fetch);

  const client = testQueryClient();
  client.setQueryData(["statuses", "alpha"], [todo, next, done]);
  const page: IssueListPage = { items: rows, next_cursor: null };
  client.setQueryData(["issues", "alpha", { flat: true }], page);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onMoved = vi.fn();
  const hook = renderHook(() => useMoveSelection("alpha", numbers, onMoved), {
    wrapper,
  });
  return { bulks, client, hook, onMoved };
}

/** The status each bulk request moves to, with the cards it names. */
const moves = (bulks: Bulk[]) =>
  bulks.map((bulk) => ({
    numbers: bulk.numbers,
    status: bulk.commands.map((command) => command.status_id),
  }));

function lastUndo(): () => void {
  const call = vi.mocked(toast).mock.calls.at(-1);
  const action = (
    call?.[1] as { action?: { label: string; onClick: () => void } }
  )?.action;
  expect(action?.label).toBe("Undo");
  return action?.onClick as () => void;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("a bulk status move says what it did and can be undone (T-797)", () => {
  it("names how many moved and where, and Undo sends each back where it was", async () => {
    const { bulks, hook, onMoved } = mount(
      [item(21, todo), item(51, next)],
      [21, 51],
    );
    act(() => hook.result.current(done));
    // Spent as the move is sent, not once the server answers.
    expect(onMoved).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 2 issues to Done",
        expect.anything(),
      ),
    );
    expect(moves(bulks)).toEqual([{ numbers: [21, 51], status: [done.id] }]);

    await act(async () => lastUndo()());
    await waitFor(() => expect(bulks).toHaveLength(3));
    // One request per status left, each with its own cards.
    expect(moves(bulks.slice(1))).toEqual(
      expect.arrayContaining([
        { numbers: [21], status: [todo.id] },
        { numbers: [51], status: [next.id] },
      ]),
    );
    // Undo says nothing more of its own.
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("counts one card as one issue", async () => {
    const { hook } = mount([item(21, todo)], [21]);
    act(() => hook.result.current(done));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 1 issue to Done",
        expect.anything(),
      ),
    );
  });

  it("counts only the cards that left another status", async () => {
    const { bulks, hook } = mount([item(21, todo), item(91, done)], [21, 91]);
    act(() => hook.result.current(done));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 1 issue to Done",
        expect.anything(),
      ),
    );
    await act(async () => lastUndo()());
    await waitFor(() => expect(bulks).toHaveLength(2));
    expect(moves(bulks.slice(1))).toEqual([
      { numbers: [21], status: [todo.id] },
    ]);
  });

  it("says nothing of its own when the server refuses, and the cards stay", async () => {
    const { client, hook } = mount(
      [item(21, todo), item(51, next)],
      [21, 51],
      true,
    );
    act(() => hook.result.current(done));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast).not.toHaveBeenCalled();
    const page = client.getQueryData<IssueListPage>([
      "issues",
      "alpha",
      { flat: true },
    ]);
    expect(page?.items.map((row) => [row.number, row.status.id])).toEqual([
      [21, todo.id],
      [51, next.id],
    ]);
  });
});
