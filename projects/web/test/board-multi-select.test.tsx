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
  IssueCounts,
  IssueListItem,
  IssueListPage,
  MemberRole,
  Project,
  Status,
  UserRef,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BoardRoute } from "../src/pages/board.tsx";
import { columnMiddle, layOutColumns } from "./board-layout.ts";
import { stubPointer } from "./pointer.ts";
import { testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Callable too: a bulk move says what it did with a plain `toast()` (T-797).
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
}));
const { toast } = await import("sonner");

const author: UserRef = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
};

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: name === "Done" ? "closed" : "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const todo = status(1, "Todo");
const next = status(2, "Next");
const done = status(3, "Done");
const statuses = [todo, next, done];

function item(number: number, s: Status): IssueListItem {
  return {
    id: number * 10,
    number,
    title: `card ${number}`,
    body_preview: null,
    status: s,
    author,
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

/**
 * A project that remembers status moves, and records every PATCH, every bulk
 * request and every column read, so a test can tell what one drop cost.
 */
function statefulServer({
  failing,
  unread,
  start = [
    [21, todo],
    [22, todo],
    [51, next],
    [52, next],
    [61, done],
  ],
}: {
  failing?: number;
  /**
   * Answer the column headers' counts, which otherwise go unknown, with this
   * many more cards per status than the columns ever read.
   */
  unread?: Record<number, number>;
  /** The cards, in the order each column reads them. */
  start?: [number, Status][];
} = {}) {
  const cards = new Map<number, Status>(start);
  const patches: { number: number; status_id: number }[] = [];
  const bulks: number[][] = [];
  const columnReads: number[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://test");
    // A selection moves in one request (T-775); recorded card by card, as
    // a single card's PATCH is.
    if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        numbers: number[];
        commands: { status_id: number }[];
      };
      bulks.push(body.numbers);
      const statusId = body.commands[0]?.status_id as number;
      const moved = statuses.find((s) => s.id === statusId) as Status;
      for (const number of body.numbers) {
        patches.push({ number, status_id: statusId });
        cards.set(number, moved);
      }
      return json({ issues: body.numbers.map((n) => item(n, moved)) });
    }
    const patch = url.pathname.match(/\/issues\/(\d+)$/);
    if (patch && init?.method === "PATCH") {
      const number = Number(patch[1]);
      const body = JSON.parse(String(init.body)) as { status_id: number };
      patches.push({ number, status_id: body.status_id });
      const moved = statuses.find((s) => s.id === body.status_id) as Status;
      cards.set(number, moved);
      return json({ ...item(number, moved), body: "" });
    }
    if (unread && url.pathname.endsWith("/issues/counts")) {
      const by_status: Record<string, number> = {};
      for (const s of statuses) by_status[String(s.id)] = unread[s.id] ?? 0;
      for (const s of cards.values()) {
        by_status[String(s.id)] = (by_status[String(s.id)] ?? 0) + 1;
      }
      const counts: IssueCounts = {
        open: [...cards.values()].filter((s) => s.category === "open").length,
        closed: [...cards.values()].filter((s) => s.category === "closed")
          .length,
        by_status,
      };
      return json(counts);
    }
    if (url.pathname.endsWith("/issues")) {
      const statusId = Number(url.searchParams.get("status"));
      columnReads.push(statusId);
      if (statusId === failing) {
        return json({ error: { code: "boom", message: "column broke" } }, 500);
      }
      const page: IssueListPage = {
        items: [...cards]
          .filter(([, s]) => s.id === statusId)
          .map(([number, s]) => item(number, s)),
        next_cursor: null,
      };
      return json(page);
    }
    if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
    return json({}, 404);
  }) as typeof fetch;
  return {
    fetch: fetchImpl,
    patches,
    bulks,
    columnReads,
    heal: () => {
      failing = undefined;
    },
  };
}

function mountBoard(
  server: { fetch: typeof fetch },
  {
    role = "writer" as MemberRole,
    pointer = "fine" as "fine" | "coarse",
    answer,
  }: {
    role?: MemberRole;
    pointer?: "fine" | "coarse";
    /** The project is read, and this answers it; without it, it is cached. */
    answer?: (project: Project) => Promise<Response>;
  } = {},
) {
  stubPointer(pointer);
  const project: Project = {
    id: 1,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  };
  vi.stubGlobal("fetch", ((input: RequestInfo | URL, init?: RequestInit) =>
    answer !== undefined &&
    new URL(String(input), "http://test").pathname.endsWith("/projects/alpha")
      ? answer(project)
      : server.fetch(input, init)) as typeof fetch);
  const client = testQueryClient();
  if (answer === undefined) {
    client.setQueryData(["project", "alpha"], project);
  }
  client.setQueryData(["statuses", "alpha"], statuses);
  client.setQueryData(["labels", "alpha"], []);
  client.setQueryData(["members", "alpha"], []);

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
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([boardRoute, issueRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: ["/projects/alpha/board"],
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const box = (number: number) => screen.getByLabelText(`select #${number}`);

const columnBox = (name: string) =>
  screen.getByLabelText(`select every issue in ${name}`);
const state = (box: Element) => box.getAttribute("aria-checked");

const checked = () =>
  [
    ...document.querySelectorAll(
      "[data-return-id] > [data-slot=board-card-select] [role=checkbox]",
    ),
  ]
    .filter((box) => state(box) === "true")
    .map((box) => box.getAttribute("aria-label"));

const column = (name: string) =>
  screen.getByTestId(`column-${name}`) as HTMLElement;

const cardIn = (name: string) =>
  [...column(name).querySelectorAll("a")].map((a) => a.textContent);

/** Card `number` on the board, or null while a drag has lifted it. */
const cardOf = (number: number) =>
  document.querySelector<HTMLElement>(
    `[data-slot=board-card][data-sweep-key="${number}"]`,
  );

const titleOf = (number: number) =>
  within(cardOf(number) as HTMLElement).getByRole("link", {
    name: `card ${number}`,
  });

const ghost = () =>
  document.querySelector<HTMLElement>("[data-slot=board-ghost]");
/** The count a copy carrying several cards wears on its corner. */
const ghostCount = () =>
  ghost()?.querySelector(":scope > span")?.textContent ?? null;

const mouse = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
};

/** Where the pointer last was, so the next move or release starts there. */
let at = { ...mouse, ...columnMiddle(0) };

async function pickUp(number: number) {
  const title = titleOf(number);
  const index = statuses.findIndex((s) =>
    column(s.name).contains(title as Node),
  );
  at = { ...mouse, ...columnMiddle(index, 60) };
  fireEvent.pointerDown(title, at);
  at = { ...at, clientX: at.clientX + 20 };
  fireEvent.pointerMove(document, at);
  await waitFor(() => expect(ghost()).not.toBeNull());
}

/** From wherever the pick-up left the pointer into column `index`. */
async function dropOn(index: number) {
  at = { ...mouse, ...columnMiddle(index) };
  fireEvent.pointerMove(document, at);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  fireEvent.pointerUp(document, { ...at, buttons: 0 });
  await waitFor(() => expect(ghost()).toBeNull());
  await clicksLandAgain();
}

/** Alt and an arrow from card `number`'s title, as a keyboard moves it. */
function press(
  number: number,
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
) {
  const title = titleOf(number);
  act(() => title.focus());
  fireEvent.keyDown(title, { key, altKey: true });
}

/**
 * The board swallows the click a drop sends, at the window, until a task after
 * the release. A click inside that window still flips the native box but
 * never reaches React, so the next test's selection silently came out empty
 * when it clicked early (T-738).
 */
async function clicksLandAgain() {
  const probe = document.body.appendChild(document.createElement("span"));
  let landed = false;
  probe.addEventListener("click", () => {
    landed = true;
  });
  try {
    await waitFor(() => {
      probe.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(landed).toBe(true);
    });
  } finally {
    probe.remove();
  }
}

let undoColumns: () => void = () => undefined;
beforeEach(() => {
  undoColumns = layOutColumns();
});

afterEach(() => {
  undoColumns();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(toast).mockClear();
});

describe("the reader's role comes before the cards (T-1088)", () => {
  const editor = (number: number) =>
    within(cardOf(number) as HTMLElement).queryByRole("button", {
      name: "Edit assignees",
    });

  it("keeps the placeholder until the project answers, the columns read meanwhile", async () => {
    let answered = () => {};
    const server = statefulServer();
    mountBoard(server, {
      answer: (project) =>
        new Promise((resolve) => {
          answered = () => resolve(json(project));
        }),
    });
    await waitFor(() =>
      expect(server.columnReads.toSorted()).toEqual([1, 2, 3]),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByTestId("page-skeleton").dataset.kind).toBe("board");
    expect(cardOf(21)).toBeNull();

    await act(async () => answered());
    await waitFor(() => expect(cardOf(21)).not.toBeNull());
    // Not one frame of a card without what its reader may do on it.
    expect(editor(21)).not.toBeNull();
    expect(screen.queryByTestId("page-skeleton")).toBeNull();
  });

  it("leaves the board to be read where the project fails to load", async () => {
    mountBoard(statefulServer(), {
      answer: async () =>
        json({ error: { code: "boom", message: "no project" } }, 500),
    });
    await waitFor(() => expect(cardOf(21)).not.toBeNull());
    expect(editor(21)).toBeNull();
  });
});

describe("selecting cards on the board (T-708)", () => {
  it("selects across columns in screen order, and a whole column from its header", async () => {
    mountBoard(statefulServer());
    await screen.findByText("card 61");

    // Todo sits left of Next, so 22 → 51 is a range that crosses columns.
    fireEvent.click(box(22));
    fireEvent.click(box(51), { shiftKey: true });
    expect(checked()).toEqual(["select #22", "select #51"]);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(state(columnBox("Todo"))).toBe("mixed");
    expect(state(columnBox("Next"))).toBe("mixed");
    expect(state(columnBox("Done"))).toBe("false");

    fireEvent.click(columnBox("Todo"));
    expect(state(columnBox("Todo"))).toBe("true");
    expect(checked()).toEqual(["select #21", "select #22", "select #51"]);
    // All of a column clears it again, and only it.
    fireEvent.click(columnBox("Todo"));
    expect(checked()).toEqual(["select #51"]);

    fireEvent.click(screen.getByLabelText("Clear selection"));
    expect(checked()).toEqual([]);
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("sets one status on every selected card from the bar", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(52));
    const trigger = screen.getByRole("button", { name: "Set status" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Done" }));

    await waitFor(() =>
      expect(cardIn("Done")).toEqual(["card 21", "card 52", "card 61"]),
    );
    expect(server.patches).toEqual([
      { number: 21, status_id: done.id },
      { number: 52, status_id: done.id },
    ]);
    expect(checked()).toEqual([]);
  });

  it("marks the board as selecting while anything is selected (T-732)", async () => {
    mountBoard(statefulServer());
    await screen.findByText("card 61");
    const board = document.querySelector("[data-slot=board]") as HTMLElement;
    expect(board.hasAttribute("data-selecting")).toBe(false);

    fireEvent.click(box(21));
    expect(board.hasAttribute("data-selecting")).toBe(true);
    // The box sits on the card's corner, no longer on its meta row.
    expect(box(21).closest("[data-card-meta]")).toBeNull();

    fireEvent.click(screen.getByLabelText("Clear selection"));
    expect(board.hasAttribute("data-selecting")).toBe(false);
  });

  it("gives the toolbar row to the selection while anything is selected (T-778)", async () => {
    mountBoard(statefulServer());
    await screen.findByText("card 61");
    const projectActions = () => [
      screen.queryByLabelText("Mark all read in this project"),
      screen.queryByRole("button", { name: "Keyword" }),
    ];
    expect(projectActions().every(Boolean)).toBe(true);

    fireEvent.click(box(21));
    expect(projectActions()).toEqual([null, null]);
    expect(screen.getByRole("button", { name: "Set status" })).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Clear selection"));
    expect(projectActions().every(Boolean)).toBe(true);
  });

  it("selects every card on the board from the bar's box, no hover needed (T-797)", async () => {
    mountBoard(statefulServer());
    await screen.findByText("card 61");
    const all = screen.getByRole("checkbox", { name: "Select all" });
    expect(all.closest("[role=toolbar]")).toBeTruthy();
    fireEvent.click(all);
    expect(checked()).toEqual([
      "select #21",
      "select #22",
      "select #51",
      "select #52",
      "select #61",
    ]);
    expect(screen.getByText("5 selected")).toBeTruthy();
  });

  it("offers no select-all to a finger (T-732, T-797)", async () => {
    mountBoard(statefulServer(), { pointer: "coarse" });
    await screen.findByText("card 61");
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
    // The project's actions keep the bar.
    expect(screen.getByLabelText("Mark all read in this project")).toBeTruthy();
  });

  it("offers a finger no box on a card, nor on a column (T-732)", async () => {
    mountBoard(statefulServer(), { pointer: "coarse" });
    await screen.findByText("card 61");
    expect(screen.queryByLabelText(/^select #/)).toBeNull();
    expect(screen.queryByLabelText(/^select every issue in/)).toBeNull();
  });

  it("offers no checkboxes to a reporter", async () => {
    mountBoard(statefulServer(), { role: "reporter" });
    await screen.findByText("card 61");
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    expect(document.querySelector("[role=checkbox]")).toBeNull();
  });
});

describe("dragging a selection (T-708)", () => {
  it("carries every selected card and drops them as one move", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(51));
    fireEvent.click(box(61));
    await pickUp(21);
    expect(ghostCount()).toBe("3");
    // The cards riding along leave their columns as the one picked up does.
    expect(cardOf(51)).toBeNull();
    expect(cardOf(22)).not.toBeNull();

    server.columnReads.length = 0;
    await dropOn(2);

    // 61 already sits in Done, so it is not moved.
    await waitFor(() =>
      expect(server.patches).toEqual([
        { number: 21, status_id: done.id },
        { number: 51, status_id: done.id },
      ]),
    );
    expect(server.bulks).toEqual([[21, 51]]);
    await waitFor(() =>
      expect(cardIn("Done")).toEqual(["card 21", "card 51", "card 61"]),
    );
    expect(cardIn("Todo")).toEqual(["card 22"]);
    expect(cardIn("Next")).toEqual(["card 52"]);
    expect(checked()).toEqual([]);
    // Only the column the cards landed in is read again (T-691).
    await waitFor(() => expect(server.columnReads).toEqual([done.id]));
  });

  it("carries every selected card with Alt+→, as one move", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(22));
    fireEvent.click(box(51));
    press(21, "ArrowRight");

    // 51 already sits in Next, so it is not moved.
    await waitFor(() =>
      expect(server.patches).toEqual([
        { number: 21, status_id: next.id },
        { number: 22, status_id: next.id },
      ]),
    );
    expect(server.bulks).toEqual([[21, 22]]);
    await waitFor(() =>
      expect(cardIn("Next")).toEqual([
        "card 21",
        "card 22",
        "card 51",
        "card 52",
      ]),
    );
    expect(cardIn("Todo")).toEqual([]);
    expect(checked()).toEqual([]);
  });

  it("stands the moved cards as the server will while the move is on its way (T-941)", async () => {
    // Todo reads 22 over 21. The move stamps both with one time, and a
    // column breaks that tie by id, highest on top: 22 (id 220) over 21.
    const server = statefulServer({
      start: [
        [22, todo],
        [21, todo],
        [51, next],
        [52, next],
        [61, done],
      ],
    });
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    mountBoard({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/issues/bulk")) await held;
        return server.fetch(input, init);
      }) as typeof fetch,
    });
    await screen.findByText("card 61");
    expect(cardIn("Todo")).toEqual(["card 22", "card 21"]);

    fireEvent.click(box(22));
    fireEvent.click(box(21));
    press(22, "ArrowRight");

    await waitFor(() =>
      expect(cardIn("Next")).toEqual([
        "card 22",
        "card 21",
        "card 51",
        "card 52",
      ]),
    );
    expect(server.bulks).toEqual([]);
    server.columnReads.length = 0;
    answer();
    await waitFor(() => expect(server.bulks).toEqual([[22, 21]]));
    await waitFor(() => expect(server.columnReads).toEqual([next.id]));
    expect(cardIn("Next")).toEqual([
      "card 22",
      "card 21",
      "card 51",
      "card 52",
    ]);
  });

  it("says what a dragged selection did, and Undo puts each card back (T-797)", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(51));
    await pickUp(21);
    await dropOn(2);

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 2 issues to Done",
        expect.anything(),
      ),
    );
    const options = vi.mocked(toast).mock.calls.at(-1)?.[1] as
      | { action: { label: string; onClick: () => void } }
      | undefined;
    const action = options?.action as { label: string; onClick: () => void };
    expect(action.label).toBe("Undo");
    server.patches.length = 0;
    await act(async () => action.onClick());
    await waitFor(() =>
      expect(server.patches).toEqual(
        expect.arrayContaining([
          { number: 21, status_id: todo.id },
          { number: 51, status_id: next.id },
        ]),
      ),
    );
    await waitFor(() => expect(cardIn("Todo")).toContain("card 21"));
    expect(cardIn("Next")).toContain("card 51");
  });

  it("says what a selection moved by key did, and Undo puts each card back (T-797)", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(51));
    press(51, "ArrowRight");

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 2 issues to Done",
        expect.anything(),
      ),
    );
    const options = vi.mocked(toast).mock.calls.at(-1)?.[1] as
      | { action: { label: string; onClick: () => void } }
      | undefined;
    const action = options?.action as { label: string; onClick: () => void };
    expect(action.label).toBe("Undo");
    server.patches.length = 0;
    await act(async () => action.onClick());
    await waitFor(() =>
      expect(server.patches).toEqual(
        expect.arrayContaining([
          { number: 21, status_id: todo.id },
          { number: 51, status_id: next.id },
        ]),
      ),
    );
    await waitFor(() => expect(cardIn("Todo")).toContain("card 21"));
    expect(cardIn("Next")).toContain("card 51");
  });

  it("moves an unselected card alone and leaves the selection standing", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(51));
    // The bar and not `checked()`: a click React never saw still flips the
    // native box.
    expect(screen.getByText("2 selected")).toBeTruthy();
    await pickUp(22);
    expect(ghostCount()).toBeNull();
    expect(cardOf(21)).not.toBeNull();
    await dropOn(2);

    await waitFor(() =>
      expect(server.patches).toEqual([{ number: 22, status_id: done.id }]),
    );
    expect(checked()).toEqual(["select #21", "select #51"]);
  });

  it("moves an unselected card alone with Alt+→ and leaves the selection standing", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    fireEvent.click(box(51));
    expect(screen.getByText("2 selected")).toBeTruthy();
    press(22, "ArrowRight");

    await waitFor(() =>
      expect(server.patches).toEqual([{ number: 22, status_id: next.id }]),
    );
    expect(server.bulks).toEqual([]);
    expect(checked()).toEqual(["select #21", "select #51"]);
  });

  it("drags a selection of one as a plain move", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    await pickUp(21);
    expect(ghostCount()).toBeNull();
    await dropOn(1);

    await waitFor(() =>
      expect(server.patches).toEqual([{ number: 21, status_id: next.id }]),
    );
    expect(server.bulks).toEqual([]);
    // One card's move says nothing of its own (T-797).
    expect(toast).not.toHaveBeenCalled();
  });

  it("moves a selection of one with Alt+→ as a plain move", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(21));
    press(21, "ArrowRight");

    await waitFor(() =>
      expect(server.patches).toEqual([{ number: 21, status_id: next.id }]),
    );
    expect(server.bulks).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("what moves nothing (T-888)", () => {
  /** Long enough for a move to have been sent, were one coming. */
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

  it("sends nothing for Alt+↓ or Alt+↑: a column keeps its own order", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    press(21, "ArrowDown");
    press(22, "ArrowUp");
    await settle();
    expect(server.patches).toEqual([]);
    expect(cardIn("Todo")).toEqual(["card 21", "card 22"]);
  });

  it("sends nothing for a drag let go in its own column", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    await pickUp(21);
    await dropOn(0);
    await settle();
    expect(server.patches).toEqual([]);
    expect(cardIn("Todo")).toEqual(["card 21", "card 22"]);
  });

  it("sends nothing for a selection let go in the column every card of it is in", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");

    fireEvent.click(box(51));
    fireEvent.click(box(52));
    await pickUp(51);
    // Over Done and back, so the drop is a choice and not where it began.
    at = { ...mouse, ...columnMiddle(2) };
    fireEvent.pointerMove(document, at);
    await dropOn(1);
    await settle();
    expect(server.patches).toEqual([]);
    expect(server.bulks).toEqual([]);
    expect(cardIn("Next")).toEqual(["card 51", "card 52"]);
  });
});

describe("what a move by key says (T-888)", () => {
  it("names the card, the column and its place out of the column's count", async () => {
    // Next holds 100 cards past the two the column reads: the count is the
    // counts endpoint's, not the cards read so far.
    const server = statefulServer({ unread: { [next.id]: 100 } });
    mountBoard(server);
    await screen.findByText("card 61");
    await waitFor(() =>
      expect(
        within(column("Next")).getByRole("heading", { name: "Next" })
          .parentElement?.textContent,
      ).toBe("Next102"),
    );

    press(21, "ArrowRight");

    const region = document.querySelector(
      "[data-slot=board] + [role=status]",
    ) as HTMLElement;
    await waitFor(() =>
      expect(region.textContent).toBe("#21 moved to Next, 1 of 103"),
    );
    await waitFor(() => expect(document.activeElement).toBe(titleOf(21)));
    expect(column("Next").contains(document.activeElement)).toBe(true);
  });
});

describe("a board column's own states (T-797)", () => {
  it("says a column failed, with a Retry that reads only it, and no count meanwhile", async () => {
    const server = statefulServer({ failing: next.id });
    mountBoard(server);
    await screen.findByText("card 61");
    const failed = column("Next");
    await waitFor(() =>
      expect(failed.textContent).toContain("Couldn't load this column"),
    );
    const heading = screen.getByRole("heading", { name: "Next" });
    expect(heading.parentElement?.textContent).toBe("Next");
    expect(failed.textContent).not.toContain("…");

    server.heal();
    server.columnReads.length = 0;
    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(cardIn("Next")).toEqual(["card 51", "card 52"]));
    expect(server.columnReads).toEqual([next.id]);
    expect(heading.parentElement?.textContent).toBe("Next2");
  });

  it("says nothing in an empty column, and keeps the category out of its header", async () => {
    const server = statefulServer();
    mountBoard(server);
    await screen.findByText("card 61");
    // Moving both of Next's cards out empties it.
    fireEvent.click(columnBox("Next"));
    const trigger = screen.getByRole("button", { name: "Set status" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Done" }));
    await waitFor(() => expect(cardIn("Next")).toEqual([]));
    const empty = column("Next");
    const heading = screen.getByRole("heading", { name: "Next" });
    await waitFor(() =>
      expect(heading.parentElement?.textContent).toBe("Next0"),
    );
    expect(empty.textContent).toBe("Next0");
    for (const name of ["Todo", "Next", "Done"]) {
      expect(column(name).textContent).not.toMatch(/\b(open|closed|empty)\b/);
    }
  });
});
