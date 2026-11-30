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
} from "@testing-library/react";
import type { IssueListItem, ReferenceConfig, Status } from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { api, statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { BoardPage } from "../src/pages/board.tsx";
import { layOutCards } from "./board-layout.ts";
import { testQueryClient } from "./render.tsx";

const DONE: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#22c55e",
  position: 9,
  is_default: false,
};

const card = (n: number): IssueListItem => ({
  id: n,
  number: n,
  title: `card ${n}`,
  body_preview: null,
  status: DONE,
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
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

/** One column, Done, read to the end at `total` cards. */
function mountBoard(total: number) {
  const cards = Array.from({ length: total }, (_, i) => card(i + 1));
  vi.spyOn(api, "listIssues").mockResolvedValue({
    items: cards,
    next_cursor: null,
  });
  vi.spyOn(api, "getIssueCounts").mockResolvedValue({
    open: 0,
    closed: total,
    by_status: { [String(DONE.id)]: total },
  });

  const client = testQueryClient();
  client.setQueryData(statusesQuery("p").queryKey, [DONE]);
  client.setQueryData(referenceConfigQuery("p").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  } satisfies ReferenceConfig);

  // BoardPage reads its params strictly from "/authed/projects/$slug".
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
        <BoardPage />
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
    column().querySelector<HTMLElement>(".overflow-y-auto") as HTMLElement;
  /** The issue numbers drawn in the column, in DOM order. */
  const drawn = () =>
    [...column().querySelectorAll<HTMLElement>("[data-index]")].map((el) =>
      Number(el.dataset.returnId),
    );
  const cardOf = (n: number) =>
    column().querySelector<HTMLElement>(`[data-index][data-return-id="${n}"]`);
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
  return { view, column, viewport, drawn, cardOf, offsetOf, setColumn, cards };
}

/** A card's slot: 72px tall and the 8px gap under it. */
const ROW = 80;

async function scrollTo(viewport: HTMLElement, top: number) {
  await act(async () => {
    viewport.scrollTop = top;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

const pointer = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
  clientX: 10,
  clientY: 60,
};

let undoLayout: () => void = () => undefined;
beforeEach(() => {
  undoLayout = layOutCards({ cardHeight: 72 });
});
afterEach(() => {
  undoLayout();
  vi.restoreAllMocks();
});

describe("a board column draws only the cards near its viewport (T-840)", () => {
  it("draws a window of a long column rather than every card", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });

    // 600px of 80px rows is 8 cards, and five more past each edge.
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

    act(() => board.cardOf(1)?.focus());
    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(201));
    expect(board.drawn()).toContain(1);
    expect(document.activeElement).toBe(board.cardOf(1));
    // Still first in the DOM, so Shift+Tab from it walks back up the column.
    expect(board.drawn()[0]).toBe(1);

    act(() => board.cardOf(1)?.blur());
    await waitFor(() => expect(board.drawn()).not.toContain(1));
  });

  it("keeps the picked-up card drawn while the column scrolls away from it", async () => {
    const board = mountBoard(300);
    const title = await screen.findByRole("link", { name: "card 1" });

    fireEvent.pointerDown(title, pointer);
    fireEvent.pointerMove(document, { ...pointer, clientX: 30 });
    // The overlay's copy beside the card itself.
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: "card 1" })).toHaveLength(2),
    );
    // A press through `fireEvent` focuses nothing, so the focus pin is not
    // what holds it.
    expect(document.activeElement).toBe(document.body);

    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(201));
    expect(board.cardOf(1)).not.toBeNull();

    fireEvent.pointerUp(document, { ...pointer, clientX: 30 });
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
    expect(board.offsetOf(301)).toBe(8);
  });
});

describe("a picked-up card's overlay starts where the card is drawn (T-874)", () => {
  /** The overlay's positioned box around its copy of card `n`. */
  function overlayOf(column: HTMLElement, n: number): HTMLElement {
    const copy = screen
      .getAllByRole("link", { name: `card ${n}` })
      .find((link) => !column.contains(link));
    let box = copy?.parentElement ?? null;
    while (box !== null && box.style.position !== "fixed") {
      box = box.parentElement;
    }
    if (box === null) throw new Error(`no overlay holds card ${n}`);
    return box;
  }

  it("lifts a card from a scrolled column on top of the card", async () => {
    const board = mountBoard(300);
    await screen.findByRole("link", { name: "card 1" });
    // Both offsets at once: 202 rows down the list, 200 of them scrolled away.
    await scrollTo(board.viewport(), 200 * ROW);
    await waitFor(() => expect(board.drawn()).toContain(203));
    const drawnAt = board.cardOf(203)?.getBoundingClientRect() as DOMRect;
    expect(drawnAt.top).toBe(100 + 8 + 2 * ROW);

    const title = screen.getByRole("link", { name: "card 203" });
    fireEvent.pointerDown(title, pointer);
    fireEvent.pointerMove(document, { ...pointer, clientX: 30 });
    const overlay = await waitFor(() => overlayOf(board.column(), 203));

    expect(overlay.style.top).toBe(`${drawnAt.top}px`);
    expect(overlay.style.left).toBe(`${drawnAt.left}px`);

    fireEvent.pointerUp(document, { ...pointer, clientX: 30 });
  });
});
