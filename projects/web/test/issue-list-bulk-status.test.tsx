import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  IssueBulkCommand,
  IssueBulkInput,
  IssueCounts,
  IssueListItem,
  IssueListPage,
  Me,
  Member,
  MemberRole,
  Project,
  Status,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  issueSearchSchema,
  useIssueChangeMutation,
} from "../src/api/issues.ts";
import { AppShell } from "../src/components/shell.tsx";
import { ProjectIssueListPage } from "../src/pages/issue-list.tsx";
import { partOf } from "./orz-part.ts";
import { stubPointer } from "./pointer.ts";
import { pageOnItsOwn, testQueryClient } from "./render.tsx";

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

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const members: Member[] = [
  {
    user: {
      id: me.id,
      login: me.login,
      display_name: me.display_name,
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "writer",
    created_at: "2026-01-01T00:00:00Z",
  },
];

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
const statuses = [todo, next, done];

function item(id: number, status: Status): IssueListItem {
  return {
    id,
    number: id,
    title: `card ${id}`,
    body_preview: null,
    status,
    author: members[0].user,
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
 * A project that remembers status moves, so the refetch after a bulk move
 * shows what the server actually did. `refuse` names cards the bulk endpoint
 * cannot find, which fails the whole request, as the real one does.
 */
function statefulServer(refuse: number[] = []) {
  const cards = new Map<number, Status>([
    [51, next],
    [52, next],
    [21, todo],
    [22, todo],
  ]);
  const bulks: { numbers: number[]; commands: IssueBulkCommand[] }[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://test");
    if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as IssueBulkInput;
      bulks.push(body);
      const missing = body.numbers.filter((n) => refuse.includes(n));
      if (missing.length > 0) {
        return json(
          {
            error: {
              code: "not_found",
              message: `issues not found: ${missing.join(", ")}`,
            },
          },
          404,
        );
      }
      for (const command of body.commands) {
        if (command.type !== "status") continue;
        for (const n of body.numbers) {
          cards.set(
            n,
            statuses.find((s) => s.id === command.status_id) as Status,
          );
        }
      }
      return json({
        issues: body.numbers.map((n) => item(n, cards.get(n) as Status)),
      });
    }
    if (url.pathname.endsWith("/issues/counts")) {
      const counts: IssueCounts = { open: 0, closed: 0, by_status: {} };
      for (const status of cards.values()) {
        counts.by_status[String(status.id)] =
          (counts.by_status[String(status.id)] ?? 0) + 1;
        if (status.category === "open") counts.open += 1;
        else counts.closed += 1;
      }
      return json(counts);
    }
    if (url.pathname.endsWith("/issues")) {
      const statusId = url.searchParams.get("status");
      const page: IssueListPage = {
        items: [...cards]
          .filter(([, s]) =>
            statusId === null
              ? s.category === "open"
              : String(s.id) === statusId,
          )
          .map(([number, s]) => item(number, s)),
        next_cursor: null,
      };
      return json(page);
    }
    return json({}, 404);
  }) as typeof fetch;
  return { fetch: fetchImpl, bulks, cards };
}

function mountList(
  server: { fetch: typeof fetch },
  {
    role = "writer" as MemberRole,
    initialEntry = "/projects/alpha",
    pointer = "fine" as "fine" | "coarse",
  } = {},
) {
  vi.stubGlobal("fetch", server.fetch);
  pageOnItsOwn();
  stubPointer(pointer);
  const project: Project = {
    id: 1,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  };
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], { mode: "single" });
  client.setQueryData(["me"], me);
  client.setQueryData(["project", "alpha"], project);
  client.setQueryData(["statuses", "alpha"], statuses);
  client.setQueryData(["labels", "alpha"], []);
  // The Trash link reads admin off the member list, not off viewer_role.
  client.setQueryData(
    ["members", "alpha"],
    members.map((m) => ({ ...m, role })),
  );

  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: () => (
      <AppShell me={me}>
        <Outlet />
      </AppShell>
    ),
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
    component: () => <Outlet />,
  });
  const listRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>) =>
      issueSearchSchema.parse(search),
    component: function ListShim() {
      const search = listRoute.useSearch();
      return <ProjectIssueListPage slug="alpha" search={search} />;
    },
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => <div>a card</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([listRoute, issueRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const box = (ref: number) => screen.getByLabelText(`select #${ref}`);
const state = (box: Element) => box.getAttribute("aria-checked");

const checked = () =>
  [...document.querySelectorAll("li [role=checkbox]")]
    .filter((box) => state(box) === "true")
    .map((box) => box.getAttribute("aria-label"));

const selectAll = () => screen.getByRole("checkbox", { name: "Select all" });
const setStatus = () => screen.queryByRole("button", { name: "Set status" });

async function chooseStatus(name: string) {
  const trigger = setStatus() as HTMLElement;
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  const option = await screen.findByRole("menuitemradio", { name });
  fireEvent.click(option);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("the list's rows know what the reader is here (T-1094)", () => {
  it.each([
    ["reader", undefined],
    ["writer", "warning"],
  ] as const)("draws a question for a %s", async (role, intent) => {
    const server = statefulServer();
    const asking = (async (...args: Parameters<typeof fetch>) => {
      const res = await server.fetch(...args);
      if (!String(args[0]).split("?")[0]?.endsWith("/issues")) return res;
      const page = (await res.json()) as IssueListPage;
      return json({
        ...page,
        items: page.items.map((i) => ({ ...i, open_questions: 1 })),
      });
    }) as typeof fetch;
    mountList({ fetch: asking }, { role });
    await screen.findByText("card 22");
    const badges = screen.getAllByRole("link", {
      name: "1 unanswered question(s)",
    });
    expect(badges).toHaveLength(4);
    for (const badge of badges) {
      expect(partOf(badge, "badge").intent).toBe(intent);
    }
  });
});

describe("selecting issues on the list (T-707)", () => {
  it("selects across groups, in screen order, with select-all and shift-click", async () => {
    mountList(statefulServer());
    await screen.findByText("card 22");

    // Next sorts above Todo, so 52 → 21 is a range that crosses groups.
    fireEvent.click(box(52));
    fireEvent.click(box(21), { shiftKey: true });
    expect(checked()).toEqual(["select #52", "select #21"]);
    expect(screen.getByText("2 selected")).toBeTruthy();

    expect(state(selectAll())).toBe("mixed");
    fireEvent.click(selectAll());
    expect(checked()).toEqual([
      "select #51",
      "select #52",
      "select #21",
      "select #22",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(checked()).toEqual([]);
    expect(setStatus()).toBeNull();
  });

  it("moves every selected card, and the moved ones leave the open list", async () => {
    const server = statefulServer();
    mountList(server);
    await screen.findByText("card 22");

    fireEvent.click(box(51));
    fireEvent.click(box(21));
    await chooseStatus("Done");

    // One request for the whole selection, in screen order.
    await waitFor(() =>
      expect(server.bulks).toEqual([
        {
          numbers: [51, 21],
          commands: [{ type: "status", status_id: done.id }],
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByText("card 51")).toBeNull());
    expect(screen.queryByText("card 21")).toBeNull();
    expect(screen.getByText("card 52")).toBeTruthy();
    // The selection is spent with the move, and says what it did (T-797).
    expect(checked()).toEqual([]);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Moved 2 issues to Done",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Undo" }),
        }),
      ),
    );
  });

  it("hands the focus to select-all once Set status spends the selection (T-797)", async () => {
    mountList(statefulServer());
    await screen.findByText("card 22");

    fireEvent.click(box(21));
    (setStatus() as HTMLElement).focus();
    await chooseStatus("Done");
    await waitFor(() => expect(document.activeElement).toBe(selectAll()));
    expect(setStatus()).toBeNull();
  });

  it("clears the selection on Escape inside the bar, the focus staying on select-all (T-797)", async () => {
    mountList(statefulServer());
    await screen.findByText("card 22");

    fireEvent.click(box(21));
    fireEvent.click(box(22));
    const trigger = setStatus() as HTMLElement;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(checked()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(selectAll()));
  });

  it("leaves every card where it was when the batch is refused, and says so", async () => {
    const server = statefulServer([21]);
    mountList(server);
    await screen.findByText("card 22");

    fireEvent.click(box(51));
    fireEvent.click(box(21));
    await chooseStatus("Done");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't update 2 issues", {
        description: "issues not found: 21",
      }),
    );
    await waitFor(() => expect(screen.getByText("card 51")).toBeTruthy());
    expect(screen.getByText("card 21")).toBeTruthy();
    // Only the error: nothing moved, so nothing to undo.
    expect(toast).not.toHaveBeenCalled();
  });

  it("selects on the flat list too", async () => {
    mountList(statefulServer(), {
      initialEntry: "/projects/alpha?group=none",
    });
    await screen.findByText("card 22");
    fireEvent.click(selectAll());
    expect(checked()).toHaveLength(4);
  });

  it("keeps no column for the boxes, and marks the list while selecting (T-732)", async () => {
    const { unmount } = mountList(statefulServer());
    await screen.findByText("card 22");
    const selectable = [...document.querySelectorAll("ul")].map(
      (ul) => ul.className,
    );
    const selecting = () => document.querySelector("[data-selecting]");
    // The mark a row's box shows for is any around it; the bar marks itself
    // too, but holds no row.
    const rowSelecting = () => box(21).closest("[data-selecting]");
    expect(rowSelecting()).toBeNull();
    fireEvent.click(box(21));
    expect(rowSelecting()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(selecting()).toBeNull();
    unmount();

    mountList(statefulServer(), { role: "reporter" });
    await screen.findByText("card 22");
    expect(selectable).toEqual(
      [...document.querySelectorAll("ul")].map((ul) => ul.className),
    );
  });

  it("selects a whole group from its header's dot (T-768)", async () => {
    mountList(statefulServer());
    await screen.findByText("card 22");
    const group = (name: string) =>
      screen.getByLabelText(`select every issue in ${name}`);

    fireEvent.click(box(21));
    expect(state(group("Todo"))).toBe("mixed");
    expect(state(group("Next"))).toBe("false");

    fireEvent.click(group("Todo"));
    expect(checked()).toEqual(["select #21", "select #22"]);
    expect(state(group("Todo"))).toBe("true");

    fireEvent.click(group("Next"));
    expect(checked()).toHaveLength(4);
    expect(state(selectAll())).toBe("true");

    fireEvent.click(group("Todo"));
    expect(checked()).toEqual(["select #51", "select #52"]);
  });

  it("selects the cards on screen, and none held in reserve (T-1136)", async () => {
    const server = statefulServer();
    server.cards.clear();
    for (let n = 1; n <= 45; n++) server.cards.set(n, todo);
    mountList(server);
    await screen.findByText("card 30");
    expect(screen.queryByText("card 31")).toBeNull();

    fireEvent.click(screen.getByLabelText("select every issue in Todo"));
    expect(checked()).toHaveLength(30);
    await chooseStatus("Next");
    await waitFor(() => expect(server.bulks).toHaveLength(1));
    expect(server.bulks[0]?.numbers).toHaveLength(30);
    // The ones that come up in their place are not selected either.
    expect(await screen.findByText("card 45")).toBeTruthy();
    expect(checked()).toEqual([]);
  });

  it("gives the bar to the selection while anything is selected (T-778, T-797)", async () => {
    mountList(statefulServer(), { role: "admin" });
    await screen.findByText("card 22");
    const idleParts = () => [
      screen.queryByRole("button", { name: "Keyword" }),
      screen.queryByRole("button", { name: /^Open/ }),
      screen.queryByLabelText("Mark all read in this project"),
      screen.queryByRole("button", { name: "More actions" }),
    ];
    expect(idleParts().every(Boolean)).toBe(true);
    // One bar: the select-all box starts the filters' own toolbar.
    expect(document.querySelectorAll("[role=toolbar]")).toHaveLength(1);

    fireEvent.click(box(21));
    expect(idleParts()).toEqual([null, null, null, null]);
    expect(setStatus()).toBeTruthy();
    for (const name of ["Labels", "Assignees", "Mark read"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(document.querySelectorAll("[role=toolbar]")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(idleParts().every(Boolean)).toBe(true);
  });

  it("offers no selection below issue.triage", async () => {
    mountList(statefulServer(), { role: "reporter" });
    await screen.findByText("card 22");
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
    expect(screen.queryByLabelText("select every issue in Todo")).toBeNull();
    expect(document.querySelector("li input[type=checkbox]")).toBeNull();
    // The bar is the filters alone.
    expect(screen.getByRole("button", { name: "Keyword" })).toBeTruthy();
  });

  it("offers no select-all to a finger, only the filters (T-732, T-797)", async () => {
    mountList(statefulServer(), { pointer: "coarse" });
    await screen.findByText("card 22");
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Keyword" })).toBeTruthy();
  });
});

describe("useIssueChangeMutation", () => {
  it("rolls the whole move back while the refetch is out", async () => {
    let releaseRefetch: () => void = () => {};
    const refetchHeld = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = new URL(String(input), "http://test");
      if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
        return json(
          { error: { code: "not_found", message: "issues not found: 21" } },
          404,
        );
      }
      await refetchHeld;
      return json({}, 404);
    }) as typeof fetch);

    const client = testQueryClient();
    const nextKey = ["issues", "alpha", { group: next.id }];
    const todoKey = ["issues", "alpha", { group: todo.id }];
    const doneKey = ["issues", "alpha", { group: done.id }];
    client.setQueryData(nextKey, {
      items: [item(51, next), item(52, next)],
      next_cursor: null,
    });
    client.setQueryData(todoKey, {
      items: [item(21, todo)],
      next_cursor: null,
    });
    client.setQueryData(doneKey, { items: [], next_cursor: null });

    const hook = renderHook(() => useIssueChangeMutation(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    act(() =>
      hook.result.current.mutate({
        slug: "alpha",
        issueNumbers: [51, 21],
        change: { kind: "status", status: done },
      }),
    );
    await waitFor(() => expect(hook.result.current.isError).toBe(true));

    const numbers = (key: unknown[]) =>
      client.getQueryData<IssueListPage>(key)?.items.map((i) => i.number);
    expect(numbers(nextKey)).toEqual([51, 52]);
    expect(numbers(todoKey)).toEqual([21]);
    expect(numbers(doneKey)).toEqual([]);
    releaseRefetch();
  });
});
