import { TooltipProvider } from "@orz/ui/components/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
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
  BulkReadInput,
  IssueListItem,
  IssueListPage,
  Label,
  Member,
  Project,
  Status,
  UserRef,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardSearchSchema, issueSearchSchema } from "../src/api/issues.ts";
import { ProjectNav } from "../src/components/project-nav.tsx";
import { BoardRoute } from "../src/pages/board.tsx";
import { stubPointer } from "./pointer.ts";
import { testQueryClient } from "./render.tsx";

const person = (id: number, login: string): UserRef => ({
  id,
  login,
  display_name: login,
  kind: "human",
  avatar_url: null,
  owner: null,
});
const alice = person(1, "alice");
const bob = person(2, "bob");

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const todo = status(1, "Todo");
const next = status(2, "Next");
const statuses = [todo, next];

const bug: Label = { id: 4, name: "bug", color: "#ef4444" };
const docs: Label = { id: 5, name: "docs", color: "#22c55e" };

const card = (
  number: number,
  at: Status,
  title: string,
  labels: Label[] = [],
  assignees: UserRef[] = [],
): IssueListItem => ({
  id: number * 10,
  number,
  title,
  body_preview: null,
  status: at,
  author: alice,
  assignees,
  labels,
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: true,
  unread_comments: 1,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

/** The words of `body` are what the server finds a card by, and no title has. */
const CARDS = [
  card(11, todo, "photos lose their place", [bug], [bob]),
  card(12, todo, "tiles stay light", [bug]),
  card(13, todo, "write the manual", [docs], [bob]),
  card(21, next, "dates in the wrong order", [bug]),
  card(22, next, "read a page aloud"),
];
const BODY: Record<number, string> = { 13: "photos of every page" };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

/**
 * A project whose reads can be held back, by what is asked of it. `long`: no
 * column's first page is all of it, so that what is unread is asked for.
 */
function server({ long = false } = {}) {
  const cards = new Map(CARDS.map((each) => [each.number, each]));
  const reads: BulkReadInput[] = [];
  let gate: { holds: (url: URL) => boolean; open: Promise<void> } | null = null;
  const picked = (query: URLSearchParams) => {
    const ids = (name: string) =>
      query
        .getAll(name)
        .flatMap((value) => value.split(","))
        .map(Number);
    const word = query.get("q")?.toLowerCase();
    return [...cards.values()].filter(
      (each) =>
        (ids("status").length === 0 ||
          ids("status").includes(each.status.id)) &&
        ids("label").every((id) => each.labels.some((l) => l.id === id)) &&
        (query.get("assignee") === null ||
          each.assignees.some((u) => u.id === Number(query.get("assignee")))) &&
        (word === undefined ||
          `${each.title} ${BODY[each.number] ?? ""}`.includes(word)),
    );
  };
  const answer = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://test");
    if (gate?.holds(url)) await gate.open;
    if (url.pathname.endsWith("/me/read") && init?.method === "PUT") {
      reads.push(JSON.parse(String(init.body)));
      return json({});
    }
    if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
      const { numbers, commands } = JSON.parse(String(init.body));
      const at = statuses.find((s) => s.id === commands[0].status_id) as Status;
      const moved = numbers.map((number: number) => ({
        ...(cards.get(number) as IssueListItem),
        status: at,
      }));
      for (const each of moved) cards.set(each.number, each);
      return json({ issues: moved });
    }
    if (url.pathname.endsWith("/issues/counts")) {
      const all = picked(url.searchParams);
      return json({
        open: all.length,
        closed: 0,
        by_status: Object.fromEntries(
          statuses.map((s) => [
            String(s.id),
            all.filter((each) => each.status.id === s.id).length,
          ]),
        ),
      });
    }
    if (url.pathname.endsWith("/issues/unread")) {
      const unread = picked(url.searchParams);
      return json({
        by_status: {
          [String(unread[0]?.status.id)]: {
            issues: unread.length,
            comments: unread.length,
            muted: false,
          },
        },
        as_of: "2026-08-12T00:00:00Z",
      });
    }
    if (url.pathname.endsWith("/issues")) {
      return json({
        items: picked(url.searchParams),
        next_cursor: long ? "more" : null,
        as_of: "2026-08-12T00:00:00Z",
      } satisfies IssueListPage);
    }
    if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
    return new Response("{}", { status: 404 });
  };
  return {
    fetch: answer as typeof fetch,
    reads,
    /** Holds back what `holds` says of, until what this returns is called. */
    hold(holds: (url: URL) => boolean) {
      let open = () => {};
      gate = { holds, open: new Promise((done) => (open = done)) };
      return () => {
        gate = null;
        open();
      };
    },
  };
}

async function mount(address: string, options?: { long: boolean }) {
  stubPointer("fine");
  const at = server(options);
  vi.stubGlobal("fetch", at.fetch);
  const client = testQueryClient();
  client.setQueryData(["project", "alpha"], {
    id: 1,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: "writer",
  } satisfies Project);
  client.setQueryData(["statuses", "alpha"], statuses);
  client.setQueryData(["labels", "alpha"], [bug, docs]);
  client.setQueryData(
    ["members", "alpha"],
    [alice, bob].map(
      (user): Member => ({
        user,
        role: "writer",
        created_at: "2026-01-01T00:00:00Z",
      }),
    ),
  );
  const root = createRootRoute();
  const authed = createRoute({ getParentRoute: () => root, id: "authed" });
  function WithNav() {
    const { slug } = useParams({ strict: false });
    return <ProjectNav slug={slug ?? ""} viewerRole="writer" />;
  }
  const project = createRoute({
    getParentRoute: () => authed,
    path: "/projects/$slug",
  });
  const list = createRoute({
    getParentRoute: () => project,
    path: "/",
    component: WithNav,
    validateSearch: (search) => issueSearchSchema.parse(search),
  });
  const board = createRoute({
    getParentRoute: () => project,
    path: "board",
    validateSearch: (search) => boardSearchSchema.parse(search),
    component: () => (
      <>
        <WithNav />
        <Suspense fallback={<div>loading board</div>}>
          <BoardRoute />
        </Suspense>
      </>
    ),
  });
  const issue = createRoute({
    getParentRoute: () => project,
    path: "issues/$number",
    component: WithNav,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([project.addChildren([list, board, issue])]),
    ]),
    history: createMemoryHistory({ initialEntries: [address] }),
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(router.state.status).toBe("idle"));
  return { ...at, router, client };
}

const column = (name: string) => screen.getByTestId(`column-${name}`);
const cardsIn = (name: string) =>
  [...column(name).querySelectorAll<HTMLElement>("[data-slot=board-card]")].map(
    (each) => Number(each.dataset.sweepKey),
  );
const both = () => [cardsIn("Todo"), cardsIn("Next")];
const countOf = (name: string) =>
  column(name).querySelector(".todou-group-count")?.textContent;
const tab = (name: string) =>
  within(screen.getByRole("navigation", { name: "Project" })).getByRole(
    "link",
    { name },
  );

afterEach(() => vi.unstubAllGlobals());

describe("the board's filters (T-1190)", () => {
  it("draws the cards its address leaves, and says how many of how many", async () => {
    await mount("/projects/alpha/board?label=4");
    await waitFor(() => expect(both()).toEqual([[11, 12], [21]]));
    expect(countOf("Todo")).toBe("2 / 3");
    expect(countOf("Next")).toBe("1 / 2");
  });

  it("says one number where nothing narrows it, an order of the list's included", async () => {
    await mount("/projects/alpha/board?sort=number&status=1");
    await waitFor(() =>
      expect(both()).toEqual([
        [11, 12, 13],
        [21, 22],
      ]),
    );
    expect(countOf("Todo")).toBe("3");
  });

  it("changes every column at once, and none before all have answered", async () => {
    const { hold } = await mount("/projects/alpha/board?label=4");
    await waitFor(() => expect(both()).toEqual([[11, 12], [21]]));
    const release = hold(
      (url) =>
        url.pathname.endsWith("/issues") &&
        url.searchParams.get("assignee") !== null &&
        url.searchParams.get("status") === "2",
    );
    const seen: string[] = [];
    const watch = new MutationObserver(() =>
      seen.push(JSON.stringify([both(), countOf("Todo"), countOf("Next")])),
    );
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /^Assignee/ }));
    fireEvent.click(await screen.findByRole("option", { name: /bob/ }));
    // The first column has its answer by now, and waits for the other.
    await act(() => new Promise((done) => setTimeout(done, 60)));
    expect(both()).toEqual([[11, 12], [21]]);
    expect(countOf("Todo")).toBe("2 / 3");
    await act(async () => release());
    await waitFor(() => expect(both()).toEqual([[11], []]));
    watch.disconnect();
    expect(countOf("Next")).toBe("0 / 2");
    expect(new Set(seen)).toEqual(
      new Set([
        JSON.stringify([[[11, 12], [21]], "2 / 3", "1 / 2"]),
        JSON.stringify([[[11], []], "1 / 3", "0 / 2"]),
      ]),
    );
  });

  it("narrows by the titles while the word is typed, then by what the server finds", async () => {
    const { router } = await mount("/projects/alpha/board");
    await waitFor(() => expect(cardsIn("Todo")).toEqual([11, 12, 13]));
    fireEvent.click(screen.getByRole("button", { name: /^Keyword/ }));
    fireEvent.change(await screen.findByLabelText("Title or body contains"), {
      target: { value: "photos" },
    });
    expect(both()).toEqual([[11], []]);
    // The card whose body says it, which no title does.
    await waitFor(() => expect(both()).toEqual([[11, 13], []]));
    expect(router.state.location.search).toEqual({ q: "photos" });
    expect(countOf("Todo")).toBe("2 / 3");
  });

  it("selects and marks read what is on it, and nothing a filter hides", async () => {
    const { reads } = await mount("/projects/alpha/board?label=4");
    await waitFor(() => expect(both()).toEqual([[11, 12], [21]]));
    fireEvent.click(screen.getByLabelText("Select all"));
    expect(await screen.findByText("3 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));

    fireEvent.click(screen.getByRole("button", { name: "Mark Todo as read" }));
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(reads[0]).toMatchObject({
      projects: ["alpha"],
      matching: { numbers: [11, 12] },
    });
  });

  it("marks a long column read by its filter, those not here yet among them", async () => {
    const { reads } = await mount("/projects/alpha/board?label=4&assignee=2", {
      long: true,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark Todo as read" }),
    );
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(reads[0]?.matching).toEqual({
      status: [1],
      label: [4],
      assignee: 2,
    });
  });

  it("lets go of a picked card that a filter hides", async () => {
    const { router } = await mount("/projects/alpha/board");
    await waitFor(() => expect(cardsIn("Todo")).toEqual([11, 12, 13]));
    fireEvent.click(screen.getByLabelText("select #13"));
    fireEvent.click(screen.getByLabelText("select #11"));
    expect(await screen.findByText("2 selected")).toBeTruthy();
    // The bar is the selection's now, so it comes by the address: Back, say.
    await act(() =>
      router.navigate({
        to: "/projects/$slug/board",
        params: { slug: "alpha" },
        search: { label: "4" },
      }),
    );
    expect(await screen.findByText("1 selected")).toBeTruthy();
    expect(both()).toEqual([[11, 12], [21]]);
  });

  it("moves a card under the filter, and both numbers with it", async () => {
    await mount("/projects/alpha/board?label=4");
    await waitFor(() => expect(both()).toEqual([[11, 12], [21]]));
    fireEvent.click(screen.getByLabelText("select #12"));
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Set status" }),
      { button: 0, pointerType: "mouse" },
    );
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Next" }));
    await waitFor(() =>
      expect(both().map((numbers) => numbers.toSorted())).toEqual([
        [11],
        [12, 21],
      ]),
    );
    await waitFor(() => expect(countOf("Todo")).toBe("1 / 2"));
    expect(countOf("Next")).toBe("2 / 3");
  });

  it("takes the filters from the list to the board and back, and its own tab clears them", async () => {
    const { router } = await mount(
      "/projects/alpha?label=4&status=1&sort=number",
    );
    const all = { label: "4", status: "1", sort: "number" };
    expect(tab("List").getAttribute("href")).toBe("/projects/alpha");
    fireEvent.click(tab("Board"));
    await waitFor(() => expect(both()).toEqual([[11, 12], [21]]));
    expect(router.state.location.search).toEqual(all);
    expect(tab("Board").getAttribute("href")).toBe("/projects/alpha/board");
    fireEvent.click(tab("List"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/alpha"),
    );
    expect(router.state.location.search).toEqual(all);
  });

  it("takes nothing from the trash, nor from a card", async () => {
    const { router } = await mount("/projects/alpha?deleted=1&q=old");
    expect(tab("Board").getAttribute("href")).toBe("/projects/alpha/board");
    await act(() =>
      router.navigate({
        to: "/projects/$slug/issues/$number",
        params: { slug: "alpha", number: "11" },
      }),
    );
    expect(tab("List").getAttribute("href")).toBe("/projects/alpha");
    expect(tab("Board").getAttribute("href")).toBe("/projects/alpha/board");
  });
});
