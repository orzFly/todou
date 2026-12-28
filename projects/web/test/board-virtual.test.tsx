import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  IssueListItem,
  MemberRole,
  Project,
  ReferenceConfig,
  Status,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { api, projectQuery, statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { columnMiddle, layOutCards, layOutColumns } from "./board-layout.ts";
import { testQueryClient } from "./render.tsx";

const TODO: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#3b82f6",
  position: 1,
  is_default: true,
  remind_once: false,
};

const DONE: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#22c55e",
  position: 9,
  is_default: false,
  remind_once: false,
};

const card = (n: number, status: Status = DONE): IssueListItem => ({
  id: n,
  number: n,
  title: `card ${n}`,
  body_preview: null,
  status,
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
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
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
 * Todo, holding `todo`, beside Done, read to the end at `total` cards, on a
 * server that remembers where a card was moved.
 */
function mountBoard(
  total: number,
  {
    todo = [] as IssueListItem[],
    doneRead,
    role = "writer",
  }: {
    todo?: IssueListItem[];
    role?: MemberRole;
    /** Done's first read answers once this settles. */
    doneRead?: Promise<void>;
  } = {},
) {
  const cards = Array.from({ length: total }, (_, i) => card(i + 1));
  const columns = new Map<number, IssueListItem[]>([
    [TODO.id, todo],
    [DONE.id, cards],
  ]);
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, params) => {
    const [statusId] = (params?.status ?? []) as number[];
    if (statusId === DONE.id && doneRead !== undefined) await doneRead;
    return { items: columns.get(statusId ?? 0) ?? [], next_cursor: null };
  });
  vi.spyOn(api, "getIssueCounts").mockImplementation(async () => ({
    open: columns.get(TODO.id)?.length ?? 0,
    closed: columns.get(DONE.id)?.length ?? 0,
    by_status: Object.fromEntries(
      [...columns].map(([id, items]) => [String(id), items.length]),
    ),
  }));
  const updateIssue = vi
    .spyOn(api, "updateIssue")
    .mockImplementation(async (_slug, number, input) => {
      const to = input.status_id === TODO.id ? TODO : DONE;
      const moved = [...columns.values()]
        .flat()
        .find((issue) => issue.number === number) as IssueListItem;
      for (const [id, items] of columns) {
        columns.set(
          id,
          items.filter((issue) => issue.number !== number),
        );
      }
      columns.set(to.id, [
        { ...moved, status: to },
        ...(columns.get(to.id) ?? []),
      ]);
      return { ...moved, status: to, body: "" } as never;
    });

  const client = testQueryClient();
  client.setQueryData(statusesQuery("p").queryKey, [TODO, DONE]);
  client.setQueryData(projectQuery("p").queryKey, {
    id: 1,
    slug: "p",
    name: "p",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  } satisfies Project);
  client.setQueryData(referenceConfigQuery("p").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  } satisfies ReferenceConfig);

  // BoardRoute reads its params strictly from "/authed/projects/$slug".
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const boardRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "board",
    component: () => (
      <Suspense fallback={<div>loading board</div>}>
        <BoardRoute />
      </Suspense>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([boardRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/board"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  const column = () => view.getByTestId("column-Done");
  const viewport = () =>
    column().querySelector<HTMLElement>(
      "[data-slot=board-cards]",
    ) as HTMLElement;
  /** The issue numbers of the cards drawn in the column, in DOM order. */
  const drawn = () =>
    [
      ...column().querySelectorAll<HTMLElement>("[data-index][data-return-id]"),
    ].map((el) => Number(el.dataset.returnId));
  const cardOf = (n: number) =>
    column().querySelector<HTMLElement>(`[data-index][data-return-id="${n}"]`);
  /** Card `n`'s title, the link that holds a card's focus. */
  const linkOf = (n: number) =>
    within(cardOf(n) as HTMLElement).getByRole("link", { name: `card ${n}` });
  /** Where card `n` sits below the viewport's top edge. */
  const offsetOf = (n: number) =>
    (cardOf(n)?.getBoundingClientRect().top ?? Number.NaN) -
    viewport().getBoundingClientRect().top;
  /** What the change feed would leave in the column. */
  const setColumn = (next: IssueListItem[]) =>
    act(() => {
      client.setQueryData(boardColumnQuery("p", DONE.id).queryKey, {
        items: next,
        next_cursor: null,
      });
    });
  return {
    view,
    client,
    column,
    viewport,
    drawn,
    cardOf,
    linkOf,
    offsetOf,
    setColumn,
    cards,
    updateIssue,
  };
}

/** A card's slot: 67px tall and the 7px gap under it. */
const ROW = 74;

async function scrollTo(viewport: HTMLElement, top: number) {
  await act(async () => {
    viewport.scrollTop = top;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

const mouse = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
};

const ghost = () =>
  document.querySelector<HTMLElement>("[data-slot=board-ghost]");

/** Lets go of a drag where it began: Escape, then the button comes up. */
async function putBack() {
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.pointerUp(document, { ...mouse, buttons: 0 });
  await waitFor(() => expect(ghost()).toBeNull());
}

let undoLayout: () => void = () => undefined;
beforeEach(() => {
  undoLayout = layOutCards({ cardHeight: 67 });
});
afterEach(() => {
  undoLayout();
  vi.restoreAllMocks();
});

describe("a board column draws only the cards near its viewport (T-840)", () => {
  it("draws a window of a long column rather than every card", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });

    // 600px of 74px rows is 8 cards, and five more past each edge.
    expect(board.drawn().length).toBeGreaterThan(0);
    expect(board.drawn().length).toBeLessThan(30);
    expect(board.drawn()).toContain(1);
    expect(board.drawn()).not.toContain(300);
  });

  it("moves the window as the column scrolls, keeping DOM order", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });

    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(201));
    expect(board.drawn()).not.toContain(1);
    const order = board.drawn();
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps the focused card drawn while the column scrolls away from it", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });

    const link = board.linkOf(1);
    act(() => link.focus());
    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(201));
    expect(board.drawn()).toContain(1);
    expect(document.activeElement).toBe(link);
    // Still first in the DOM, so Shift+Tab from it walks back up the column.
    expect(board.drawn()[0]).toBe(1);

    act(() => link.blur());
    await waitFor(() => expect(board.drawn()).not.toContain(1));
  });

  it("holds the reader's place when cards above the viewport leave", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 200 * ROW + 30);
    await waitFor(() => expect(board.drawn()).toContain(205));
    const watched = 203;
    const before = board.offsetOf(watched);

    // Two drawn in the overscan above the viewport, one far above and never
    // drawn: the column loses 240px over the watched card.
    const leaving = new Set([10, 199, 200]);
    board.setColumn(board.cards.filter((c) => !leaving.has(c.number)));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.drawn()).not.toContain(200);
    expect(board.offsetOf(watched)).toBe(before);
  });

  it("holds the first card in view when the one straddling the edge leaves", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    // Card 201 spans the viewport's top edge; 202 is the first whose top is
    // in view, the card T-407's snapshot anchors on too.
    await scrollTo(board.viewport(), 200 * ROW + 30);
    await waitFor(() => expect(board.drawn()).toContain(205));
    const before = board.offsetOf(202);

    const leaving = new Set([199, 200, 201]);
    board.setColumn(board.cards.filter((c) => !leaving.has(c.number)));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.offsetOf(202)).toBe(before);
  });

  it("holds its place through cards first measured in the same commit", async () => {
    // Taller than the estimate, so a card measured for the first time moves
    // every card below it — and cards arriving at the top push cards never
    // drawn before into the overscan above the viewport, where they mount and
    // are measured in the very commit the column holds its place in.
    undoLayout();
    undoLayout = layOutCards({ cardHeight: 100 });
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 200 * ROW);
    // Past the virtualizer's scrolling flag, which defers measuring.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    const inView = board
      .drawn()
      .filter((n) => board.offsetOf(n) >= 0)
      .sort((a, b) => board.offsetOf(a) - board.offsetOf(b));
    const first = inView[0] as number;
    const before = board.offsetOf(first);

    board.setColumn([
      card(301),
      card(302),
      card(303),
      card(304),
      ...board.cards,
    ]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.offsetOf(first)).toBe(before);
  });

  it("closes up from below when the first card in view leaves", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 200 * ROW + 30);
    await waitFor(() => expect(board.drawn()).toContain(205));
    const before = board.offsetOf(202);

    board.setColumn(board.cards.filter((c) => c.number !== 202));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.offsetOf(203)).toBe(before);
    expect(board.offsetOf(201)).toBe(before - ROW);
  });

  it("shows a card arriving at the top of a column read from its top", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });

    board.setColumn([card(301), ...board.cards]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.viewport().scrollTop).toBe(0);
    expect(board.drawn()[0]).toBe(301);
    expect(board.offsetOf(301)).toBe(6);
  });

  it("starts a column's cards at its top when the board has them before the column has been told (T-914)", async () => {
    // The page reads every column for the board's rows, and each column reads
    // its own for whether it is still loading. Answers landing together reach
    // the two at different times: in a browser the columns' reads come back in
    // one batch, the page renders for the first, sees the rest already in the
    // cache, and lays their rows out under the skeletons still standing there.
    let answer: () => void = () => undefined;
    const doneRead = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const board = mountBoard(30, { doneRead });
    await waitFor(() =>
      expect(
        board.column().querySelector("[data-slot=skeleton]"),
      ).not.toBeNull(),
    );
    // Everything else the page reads answered, so nothing but Todo below
    // renders it again.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    // Done's answer in the cache with its observers not yet told, and Todo's
    // arriving meanwhile: the page renders for Todo and reads Done's too.
    const done = board.client
      .getQueryCache()
      .find({ queryKey: boardColumnQuery("p", DONE.id).queryKey });
    if (done === undefined) throw new Error("Done has no cache entry");
    done.state = {
      ...done.state,
      data: { items: board.cards, next_cursor: null },
      status: "success",
      dataUpdatedAt: Date.now(),
    };
    await act(async () => {
      board.client.setQueryData(boardColumnQuery("p", TODO.id).queryKey, {
        items: [card(401, TODO)],
        next_cursor: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // The state this is about: Done's rows laid out, and none of its cards
    // drawn, since the column itself still has nothing to draw them from.
    expect(
      board.column().querySelector(":scope li[aria-hidden]:not([data-slot])"),
    ).not.toBeNull();
    expect(board.drawn()).toEqual([]);

    answer();
    await screen.findByRole("link", { name: "card 1" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(board.column().querySelector("[data-slot=skeleton]")).toBeNull();
    expect(board.viewport().scrollTop).toBe(0);
    expect(board.offsetOf(1)).toBe(6);
  });
});

describe("a board under a card that stands in its place (T-1152)", () => {
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

  /** Each card drawn, and where it stands below the viewport's top edge. */
  const places = (board: ReturnType<typeof mountBoard>) =>
    board.drawn().map((n) => [n, board.offsetOf(n)]);

  it("has its cards drawn where they were once the card is gone", async () => {
    undoLayout();
    const layout = layOutCards({ cardHeight: 100 });
    undoLayout = layout;
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 40 * 107);
    await settle();
    const before = places(board);
    expect(before.length).toBeGreaterThan(5);

    act(() => layout.cover(true));
    await settle();
    expect(board.drawn()).toEqual(before.map(([n]) => n));

    act(() => layout.cover(false));
    expect(places(board)).toEqual(before);
    await settle();
    expect(places(board)).toEqual(before);
  });

  it("starts its cards at the column's top when it was mounted under the card", async () => {
    undoLayout();
    const layout = layOutCards({ cardHeight: 67 });
    undoLayout = layout;
    layout.cover(true);
    const board = mountBoard(300);
    await waitFor(() => expect(board.viewport()).not.toBeNull());
    await settle();

    act(() => layout.cover(false));
    expect(board.drawn()).toContain(1);
    expect(board.offsetOf(1)).toBe(6);
    expect(board.offsetOf(2)).toBe(6 + ROW);
  });
});

describe("a dragged card leaves its column's rows (T-888)", () => {
  let undoColumns: () => void = () => undefined;
  beforeEach(() => {
    undoColumns = layOutColumns();
  });
  afterEach(() => undoColumns());

  it("opens the place at the top of the column it is dragged over", async () => {
    const board = mountBoard(300, {
      todo: [card(401, TODO), card(402, TODO), card(403, TODO)],
    });
    const title = await screen.findByRole("link", { name: "card 1" });
    const todo = screen.getByTestId("column-Todo");
    const rowsOf = (column: HTMLElement) => [
      ...column.querySelectorAll<HTMLElement>("[data-index]"),
    ];

    const from = { ...mouse, ...columnMiddle(1, 120) };
    fireEvent.pointerDown(title, from);
    fireEvent.pointerMove(document, { ...from, clientX: from.clientX + 20 });
    await waitFor(() => expect(ghost()).not.toBeNull());
    // Lifted, it is no row of its column: the copy follows the pointer.
    await waitFor(() => expect(board.drawn()).not.toContain(1));
    expect(board.drawn()[0]).toBe(2);

    // Over the middle of Todo, below its cards: Todo keeps its own order,
    // so the place opens at its top however low the pointer is.
    fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(0, 500) });
    await waitFor(() => {
      const [first] = rowsOf(todo);
      expect(first?.getAttribute("data-slot")).toBe("board-placeholder");
      expect(first?.getAttribute("data-index")).toBe("0");
    });
    expect(
      rowsOf(todo)
        .slice(1)
        .map((row) => row.dataset.returnId),
    ).toEqual(["401", "402", "403"]);

    await putBack();
    await waitFor(() => expect(board.drawn()[0]).toBe(1));
    expect(board.updateIssue).not.toHaveBeenCalled();
  });

  it("holds the reader's place while the place opens above them, then scrolls to it once the drag rests", async () => {
    const board = mountBoard(300, { todo: [card(401, TODO)] });
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 200 * ROW + 30);
    await waitFor(() => expect(board.drawn()).toContain(205));
    const watched = 203;
    const before = board.offsetOf(watched);

    const title = screen.getByRole("link", { name: "card 401" });
    const from = { ...mouse, ...columnMiddle(0, 120) };
    fireEvent.pointerDown(title, from);
    fireEvent.pointerMove(document, { ...from, clientX: from.clientX + 20 });
    await waitFor(() => expect(ghost()).not.toBeNull());
    fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(1) });
    // The place opens at the top, far above the viewport: everything below
    // it moves down a row, and the column scrolls with it.
    await waitFor(() =>
      expect(board.viewport().scrollTop).toBe(201 * ROW + 30),
    );
    expect(board.offsetOf(watched)).toBe(before);

    // At rest over the column, the board brings the place into view.
    await waitFor(() => expect(board.viewport().scrollTop).toBe(0));
    expect(
      board
        .column()
        .querySelector("[data-index='0']")
        ?.getAttribute("data-slot"),
    ).toBe("board-placeholder");

    await putBack();
  });

  it("starts the copy of a card in a scrolled column where the card is drawn (T-874)", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    // Both offsets at once: 202 rows down the list, 200 of them scrolled away.
    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(203));
    const drawnAt = board.cardOf(203)?.getBoundingClientRect() as DOMRect;
    expect(drawnAt.top).toBe(100 + 6 + 2 * ROW);

    const press = {
      ...mouse,
      clientX: drawnAt.left + 10,
      clientY: drawnAt.top + 10,
    };
    fireEvent.pointerDown(board.linkOf(203), press);
    fireEvent.pointerMove(document, { ...press, clientX: press.clientX + 20 });
    await waitFor(() => expect(ghost()).not.toBeNull());

    expect(ghost()?.style.transform).toBe(
      `translate(${drawnAt.left + 20}px, ${drawnAt.top}px)`,
    );

    await putBack();
  });

  it("scrolls a column a card is moved into by key back to the top, and hands the card its focus", async () => {
    const board = mountBoard(300, { todo: [card(401, TODO)] });
    await screen.findByRole("link", { name: "card 1" });
    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(201));

    const link = screen.getByRole("link", { name: "card 401" });
    act(() => link.focus());
    fireEvent.keyDown(link, { key: "ArrowRight", altKey: true });

    await waitFor(() => expect(board.viewport().scrollTop).toBe(0));
    await waitFor(() => expect(board.drawn()[0]).toBe(401));
    await waitFor(() => expect(document.activeElement).toBe(board.linkOf(401)));
    expect(board.updateIssue).toHaveBeenCalledWith("p", 401, {
      status_id: DONE.id,
    });
  });
});
