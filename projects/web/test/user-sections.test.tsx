import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MemberRole,
  PublicUser,
  ReferenceDirectory,
  UserIssueItem,
  UserIssuesPage,
  UserProjects,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, meQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import {
  userIssuesQuery,
  userProjectsQuery,
  userQuery,
  userSearchSchema,
} from "../src/api/users.ts";
import { router as appRouter } from "../src/router.tsx";
import { partOf } from "./orz-part.ts";
import { expectVisible } from "./visibility.ts";

const alice: PublicUser = {
  id: 7,
  login: "alice",
  display_name: "Alice Potato",
  kind: "human",
  avatar_url: null,
  owner: null,
  created_at: "2026-01-01T00:00:00Z",
};

function makeItem(
  slug: string,
  number: number,
  overrides: Partial<UserIssueItem> = {},
): UserIssueItem {
  return {
    id: number * 1000 + slug.length,
    number,
    title: `issue ${slug} ${number}`,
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
      id: 7,
      login: "alice",
      display_name: "Alice Potato",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    assignees: [],
    labels: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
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
    project: { id: slug.length, slug, name: `Project ${slug}` },
    ...overrides,
  };
}

const page = (
  items: UserIssueItem[],
  next: string | null = null,
): UserIssuesPage => ({
  items,
  next_cursor: next,
  has_more: next !== null,
});

/**
 * The app's own user route at this address, carrying the router's real
 * `validateSearch` — a copy of the rule here would let the app's own drift
 * without a single test noticing.
 */
const Root = createRootRoute();
const Authed = createRoute({ getParentRoute: () => Root, id: "authed" });

const UserRoute = createRoute({
  getParentRoute: () => Authed,
  path: "/users/$ref",
  validateSearch: userSearchSchema,
  component: appRouter.routesById["/authed/users/$ref"].options.component,
});

const ProjectRoute = createRoute({
  getParentRoute: () => Root,
  path: "/projects/$slug",
});

const IssueRoute = createRoute({
  getParentRoute: () => ProjectRoute,
  path: "issues/$number",
});

const SpecRoute = createRoute({
  getParentRoute: () => ProjectRoute,
  path: "issues/$number/spec",
});

function renderAt(path: string, client: QueryClient) {
  const router = createRouter({
    routeTree: Root.addChildren([
      Authed.addChildren([UserRoute]),
      ProjectRoute.addChildren([IssueRoute, SpecRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}

function clientWithUser(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(userQuery(alice.login).queryKey, alice);
  client.setQueryData(meQuery.queryKey, {
    ...alice,
    id: 42,
    login: "viewer",
    email: "viewer@example.com",
    is_instance_admin: false,
  });
  // Two projects, two prefixes: what makes a page-level slug visibly wrong.
  client.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
  client.setQueryData(referenceConfigQuery("kela").queryKey, {
    format: { prefix: "K", history: [] },
    autolinks: [],
  });
  const directory: ReferenceDirectory = { entries: [], contested: [] };
  client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  return client;
}

const noProjects = (): UserProjects => ({ items: [] });

beforeEach(() => {
  vi.spyOn(api, "me").mockResolvedValue({
    ...alice,
    id: 42,
    login: "viewer",
    email: "viewer@example.com",
    is_instance_admin: false,
  });
  vi.spyOn(api, "getUserActivityCalendar").mockImplementation(
    async (_subject, input) => ({
      from: String(input.from),
      to: String(input.to),
      timezone: input.tz,
      cutoff: "2026-09-19T12:00:00Z",
      read_started_at: "2026-09-19T12:00:00Z",
      read_finished_at: "2026-09-19T12:00:00Z",
      days: [],
      selection: null,
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("UserIssuesSection (T-374)", () => {
  it("draws a question by what the reader is in the row's project (T-1094)", async () => {
    const as = (slug: string, number: number, viewer_role: MemberRole) => {
      const item = makeItem(slug, number, { open_questions: 1 });
      return { ...item, project: { ...item.project, viewer_role } };
    };
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([as("todou", 12, "reader"), as("kela", 5, "writer")]),
    );
    const view = renderAt("/users/alice", clientWithUser());
    const badges = await view.findAllByRole("link", {
      name: "1 unanswered question(s)",
    });
    expect(badges.map((badge) => partOf(badge, "badge").intent)).toEqual([
      undefined,
      "warning",
    ]);
  });

  it("renders each row under its own project's ref prefix", async () => {
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([makeItem("todou", 12), makeItem("kela", 5)]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();
    expect(view.getByText("K-5")).toBeTruthy();
  });

  it("draws the project icon beside a card row's project name", async () => {
    class LoadedImage extends EventTarget {
      complete = true;
      naturalWidth = 20;
      crossOrigin: string | null = null;
      referrerPolicy = "";
      src = "";
    }
    vi.stubGlobal("Image", LoadedImage);
    const iconUrl = "/api/projects/5/icon?v=user-row";
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([
        makeItem("todou", 12, {
          project: {
            id: 5,
            slug: "todou",
            name: "Project todou",
            icon_url: iconUrl,
          },
        }),
      ]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    const name = await view.findByText("Project todou");
    expect(name.parentElement?.querySelector("img")?.getAttribute("src")).toBe(
      iconUrl,
    );
  });

  it("links each row into its own project, not a page-level one", async () => {
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([makeItem("todou", 12), makeItem("kela", 5)]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    const first = await view.findByRole("link", { name: "issue todou 12" });
    expect(first.getAttribute("href")).toBe("/projects/todou/issues/12");
    expect(
      view.getByRole("link", { name: "issue kela 5" }).getAttribute("href"),
    ).toBe("/projects/kela/issues/5");
  });

  it("links spec badges into each row's own project (T-421)", async () => {
    const spec = {
      spec_version: 2,
      spec_review_status: "unreviewed" as const,
    };
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([makeItem("todou", 12, spec), makeItem("kela", 5, spec)]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    const links = await view.findAllByRole("link", { name: "spec" });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/todou/issues/12/spec",
      "/projects/kela/issues/5/spec",
    ]);
  });

  it("C4 links question badges per project and row without fetching questions (T-436)", async () => {
    const questions = vi
      .spyOn(api, "getIssueQuestions")
      .mockResolvedValue({ items: [], open: 0 });
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([
        makeItem("todou", 12, { open_questions: 2 }),
        makeItem("kela", 5, { open_questions: 3 }),
        makeItem("todou", 19),
      ]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    for (const [slug, number, count] of [
      ["todou", 12, 2],
      ["kela", 5, 3],
      ["todou", 19, 0],
    ] as const) {
      const title = await view.findByRole("link", {
        name: `issue ${slug} ${number}`,
      });
      const row = title.closest("li") as HTMLElement;
      expect(title.getAttribute("href")).toBe(
        `/projects/${slug}/issues/${number}`,
      );
      if (count === 0) {
        expect(
          within(row).queryByRole("link", { name: /unanswered question/ }),
        ).toBeNull();
        expect(within(row).queryByTitle(/unanswered question/)).toBeNull();
        continue;
      }
      const badge = within(row).getByRole("link", {
        name: `${count} unanswered question(s)`,
      });
      expect(badge.getAttribute("href")).toBe(
        `/projects/${slug}/issues/${number}#unanswered-questions`,
      );
      expect(badge.textContent).toBe(String(count));
      expect(badge.closest('[aria-hidden="true"]')).toBeNull();
      expect(badge.parentElement?.closest("a")).toBeNull();
      expect(title.contains(badge)).toBe(false);
      await act(async () => {
        fireEvent.mouseEnter(badge);
        fireEvent.focusIn(badge);
      });
    }
    expect(
      view.getAllByRole("link", { name: /unanswered question/ }),
    ).toHaveLength(2);
    expect(view.container.querySelectorAll("a a")).toHaveLength(0);
    expect(questions).not.toHaveBeenCalled();
  });

  it("puts the role filter in the URL and refetches under it", async () => {
    const listed = vi
      .spyOn(api, "listUserIssues")
      .mockImplementation(async (_ref, query) =>
        query?.role === "assignee"
          ? page([makeItem("kela", 5)])
          : page([makeItem("todou", 12)]),
      );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Assigned" }));

    await waitFor(() => {
      expect(view.router.state.location.search).toEqual({ role: "assignee" });
    });
    // The address itself, which is what makes a filtered view shareable —
    // and `state` stays out of it, still sitting at its default.
    expect(view.router.state.location.searchStr).toBe("?role=assignee");
    expect(await view.findByText("K-5")).toBeTruthy();
    expect(listed).toHaveBeenCalledWith(
      "alice",
      expect.objectContaining({ role: "assignee" }),
    );
  });

  it("drops pages appended under the previous filter", async () => {
    // Page 2 of the unfiltered list holds a card that must not survive the
    // switch: an append buffer that is not reset would keep showing it.
    vi.spyOn(api, "listUserIssues").mockImplementation(
      async (_ref, query): Promise<UserIssuesPage> => {
        if (query?.role === "assignee") return page([makeItem("kela", 5)]);
        if (query?.after === "2:cursor") return page([makeItem("todou", 99)]);
        return page([makeItem("todou", 12)], "2:cursor");
      },
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("T-99")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Assigned" }));
    expect(await view.findByText("K-5")).toBeTruthy();
    await waitFor(() => {
      expect(view.queryByText("T-99")).toBeNull();
    });
  });

  it("appends a page and retires the button at the end of the list", async () => {
    vi.spyOn(api, "listUserIssues").mockImplementation(
      async (_ref, query): Promise<UserIssuesPage> =>
        query?.after === "2:cursor"
          ? page([makeItem("kela", 5)])
          : page([makeItem("todou", 12)], "2:cursor"),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("K-5")).toBeTruthy();
    // Both pages are on screen at once — appended, not replaced.
    expect(view.getByText("T-12")).toBeTruthy();
    await waitFor(() => {
      expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
    });
  });

  it("keeps loaded cards and replaces Load more after an append failure", async () => {
    vi.spyOn(api, "listUserIssues").mockImplementation(
      async (_ref, query): Promise<UserIssuesPage> => {
        if (query?.after === "2:cursor") {
          throw Object.assign(new Error("page unavailable"), { status: 500 });
        }
        return page([makeItem("todou", 12)], "2:cursor");
      },
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));

    // A pagination error must not hide the first page that already loaded.
    const failure = await view.findByText("Couldn't load more.");
    expect(failure.getAttribute("title")).toBe("page unavailable");
    expect(view.getByText("T-12")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("offers no Load more when the first page is the whole list", async () => {
    vi.spyOn(api, "listUserIssues").mockResolvedValue(
      page([makeItem("todou", 12)]),
    );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("T-12")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("keeps every loaded card when a warm first-page refresh fails with 500", async () => {
    const listIssues = vi
      .spyOn(api, "listUserIssues")
      .mockImplementation(
        async (_ref, query): Promise<UserIssuesPage> =>
          query?.after === "2:cursor"
            ? page([makeItem("kela", 5, { title: "Appended cached card" })])
            : page(
                [makeItem("todou", 12, { title: "First cached card" })],
                "2:cursor",
              ),
      );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());

    const client = clientWithUser();
    const view = renderAt("/users/alice", client);
    expect(await view.findByText("First cached card")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("Appended cached card")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    listIssues.mockRejectedValue(
      Object.assign(new Error("cards refresh failed"), { status: 500 }),
    );
    const firstPage = userIssuesQuery({
      ref: "alice",
      role: "any",
      state: "open",
    });
    await act(async () => {
      await client.refetchQueries({
        queryKey: firstPage.queryKey,
        exact: true,
      });
    });
    await waitFor(() =>
      expect(
        view
          .getByRole("region", { name: "Their cards" })
          ?.querySelector('[role="status"] [title]')
          ?.getAttribute("title"),
      ).toBe("cards refresh failed"),
    );

    const section = view.getByRole("region", { name: "Their cards" });
    expect(section).not.toBeNull();
    const cards = within(section as HTMLElement);
    expectVisible(cards.getByText("First cached card"));
    expectVisible(cards.getByText("Appended cached card"));
    expect((await cards.findByText(/Couldn't refresh these cards/)).title).toBe(
      "cards refresh failed",
    );
    expect(cards.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("UserProjectsSection (T-374)", () => {
  it("renders a real href per project, with the subject's role", async () => {
    vi.spyOn(api, "listUserIssues").mockResolvedValue(page([]));
    vi.spyOn(api, "listUserProjects").mockResolvedValue({
      items: [
        {
          project: { id: 1, slug: "todou", name: "todou" },
          role: "admin",
          created_at: "2026-05-02T11:03:21.000Z",
        },
        {
          project: { id: 2, slug: "kela", name: "kela" },
          role: "reader",
          created_at: "2026-06-02T11:03:21.000Z",
        },
      ],
    });

    const view = renderAt("/users/alice", clientWithUser());
    const link = await view.findByRole("link", { name: /todou/ });
    // The href is what makes middle-click and ⌘-click work; a handler-only
    // control would satisfy a click assertion and silently drop both.
    expect(link.getAttribute("href")).toBe("/projects/todou");
    expect(view.getByRole("link", { name: /kela/ }).getAttribute("href")).toBe(
      "/projects/kela",
    );
    expect(view.getByText("admin")).toBeTruthy();
    expect(view.getByText("reader")).toBeTruthy();
    // Rows of orz's collection list in a card, not a list drawing its own
    // frame.
    const region = view.getByRole("region", { name: "Their projects" });
    expect(region.dataset.slot).toBe("card");
    const list = region.querySelector('[data-slot="list"]') as HTMLElement;
    expect(partOf(list, "list").variant).toBe("collection");
    const rows = list.querySelectorAll('li[data-slot="list-item"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.contains(link)).toBe(true);
    expect(list.querySelector("ul")?.className ?? "").not.toContain("border");
  });

  it("keeps a project and its role when a warm refresh fails with 500", async () => {
    vi.spyOn(api, "listUserIssues").mockResolvedValue(page([]));
    const listProjects = vi.spyOn(api, "listUserProjects").mockResolvedValue({
      items: [
        {
          project: {
            id: 1,
            slug: "todou",
            name: "Todou Workspace",
          },
          role: "admin",
          created_at: "2026-05-02T11:03:21.000Z",
        },
      ],
    });

    const client = clientWithUser();
    const view = renderAt("/users/alice", client);
    expect(await view.findByText("Todou Workspace")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    listProjects.mockRejectedValue(
      Object.assign(new Error("projects refresh failed"), { status: 500 }),
    );
    const projects = userProjectsQuery("alice");
    await act(async () => {
      await client.refetchQueries({
        queryKey: projects.queryKey,
        exact: true,
      });
    });
    await waitFor(() =>
      expect(
        view
          .getByRole("region", { name: "Their projects" })
          ?.querySelector('[role="status"] [title]')
          ?.getAttribute("title"),
      ).toBe("projects refresh failed"),
    );

    const section = view.getByRole("region", { name: "Their projects" });
    expect(section).not.toBeNull();
    const memberships = within(section as HTMLElement);
    expectVisible(memberships.getByText("Todou Workspace"));
    expectVisible(memberships.getByText("admin"));
    expect(
      (await memberships.findByText(/Couldn't refresh these projects/)).title,
    ).toBe("projects refresh failed");
    expect(memberships.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("User profile section failures (T-420)", () => {
  it("retains both warm sections after 500s and retries only the projects section", async () => {
    const cachedCards = page([
      makeItem("todou", 12, { title: "Saved cross-section card" }),
    ]);
    const cachedProjects: UserProjects = {
      items: [
        {
          project: { id: 1, slug: "todou", name: "Saved Workspace" },
          role: "admin",
          created_at: "2026-05-02T11:03:21.000Z",
        },
      ],
    };
    const recoveredProjects: UserProjects = {
      items: [
        {
          project: { id: 2, slug: "kela", name: "Recovered Workspace" },
          role: "reader",
          created_at: "2026-06-02T11:03:21.000Z",
        },
      ],
    };
    const listIssues = vi
      .spyOn(api, "listUserIssues")
      .mockResolvedValueOnce(cachedCards)
      .mockRejectedValue(
        Object.assign(new Error("cards 500"), { status: 500 }),
      );
    const listProjects = vi
      .spyOn(api, "listUserProjects")
      .mockResolvedValueOnce(cachedProjects)
      .mockRejectedValueOnce(
        Object.assign(new Error("projects 500"), { status: 500 }),
      )
      .mockResolvedValueOnce(recoveredProjects);

    const client = clientWithUser();
    const view = renderAt("/users/alice", client);
    expect(await view.findByText("Saved cross-section card")).toBeTruthy();
    expect(await view.findByText("Saved Workspace")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    const cardsKey = userIssuesQuery({
      ref: "alice",
      role: "any",
      state: "open",
    }).queryKey;
    const projectsKey = userProjectsQuery("alice").queryKey;
    expect(cardsKey).toEqual(["user-issues", "alice", "any", "open"]);
    expect(projectsKey).toEqual(["user-projects", "alice"]);
    await act(async () => {
      await Promise.all([
        client.refetchQueries({ queryKey: cardsKey, exact: true }),
        client.refetchQueries({ queryKey: projectsKey, exact: true }),
      ]);
    });

    const cards = within(
      view.getByRole("region", { name: "Their cards" }) as HTMLElement,
    );
    const memberships = within(
      view.getByRole("region", { name: "Their projects" }) as HTMLElement,
    );
    expect((await cards.findByText(/Couldn't refresh these cards/)).title).toBe(
      "cards 500",
    );
    expect(
      (await memberships.findByText(/Couldn't refresh these projects/)).title,
    ).toBe("projects 500");
    expect(view.getAllByRole("status")).toHaveLength(2);
    expect(cards.getByText("Saved cross-section card")).toBeTruthy();
    expect(memberships.getByText("Saved Workspace")).toBeTruthy();
    expect(memberships.getByText("admin")).toBeTruthy();
    expect(cards.getByRole("button", { name: "Retry" })).toBeTruthy();

    fireEvent.click(memberships.getByRole("button", { name: "Retry" }));
    expect(await memberships.findByText("Recovered Workspace")).toBeTruthy();
    await waitFor(() => expect(memberships.queryByRole("status")).toBeNull());
    expect(memberships.queryByText("Saved Workspace")).toBeNull();
    expect(cards.getByText("Saved cross-section card")).toBeTruthy();
    expect(
      within(cards.getByRole("status")).getByTitle("cards 500"),
    ).toBeTruthy();
    expect(client.getQueryData(cardsKey)).toEqual({
      items: cachedCards.items,
      next_cursor: null,
      pages: 1,
    });
    expect(client.getQueryData(projectsKey)).toEqual(recoveredProjects);
    expect(listIssues).toHaveBeenNthCalledWith(1, "alice", {
      role: "any",
      state: "open",
      limit: 60,
    });
    expect(listIssues).toHaveBeenCalledTimes(2);
    expect(listIssues).toHaveBeenNthCalledWith(2, "alice", {
      role: "any",
      state: "open",
      limit: 60,
    });
    expect(listProjects).toHaveBeenCalledTimes(3);
    expect(listProjects).toHaveBeenNthCalledWith(1, "alice");
    expect(listProjects).toHaveBeenNthCalledWith(2, "alice");
    expect(listProjects).toHaveBeenNthCalledWith(3, "alice");
  });

  it.each([403, 404])(
    "hides both loaded card pages after a warm %i refusal",
    async (status) => {
      let refused = false;
      const listIssues = vi
        .spyOn(api, "listUserIssues")
        .mockImplementation(async (_ref, query): Promise<UserIssuesPage> => {
          if (query?.after === "2:cursor") {
            return page([
              makeItem("kela", 5, { title: "Appended private card" }),
            ]);
          }
          if (refused) {
            throw Object.assign(new Error(`cards refused ${status}`), {
              status,
            });
          }
          return page(
            [makeItem("todou", 12, { title: "First private card" })],
            "2:cursor",
          );
        });
      vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());
      const client = clientWithUser();
      const view = renderAt("/users/alice", client);
      expect(await view.findByText("First private card")).toBeTruthy();
      fireEvent.click(view.getByRole("button", { name: "Load more" }));
      expect(await view.findByText("Appended private card")).toBeTruthy();
      await waitFor(() => expect(client.isFetching()).toBe(0));

      refused = true;
      const cardsKey = userIssuesQuery({
        ref: "alice",
        role: "any",
        state: "open",
      }).queryKey;
      await act(async () => {
        await client.refetchQueries({ queryKey: cardsKey, exact: true });
      });

      const cards = within(
        view.getByRole("region", { name: "Their cards" }) as HTMLElement,
      );
      expect(await cards.findByText(`cards refused ${status}`)).toBeTruthy();
      expect(cards.getByText("Couldn't load these cards")).toBeTruthy();
      expect(cards.queryByText("First private card")).toBeNull();
      expect(cards.queryByText("Appended private card")).toBeNull();
      expect(cards.queryByText(/Couldn't refresh these cards/)).toBeNull();
      expect(cards.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(
        client.getQueryData<UserIssuesPage>(cardsKey)?.items[0]?.title,
      ).toBe("First private card");
      expect(listIssues).toHaveBeenCalledTimes(3);
      expect(listIssues).toHaveBeenNthCalledWith(
        2,
        "alice",
        expect.objectContaining({ after: "2:cursor" }),
      );
      // Both pages, and the one held in reserve, in one request (T-1121).
      expect(listIssues).toHaveBeenNthCalledWith(3, "alice", {
        role: "any",
        state: "open",
        limit: 90,
      });
    },
  );

  it("hides the cards when the read behind a Load more is refused (T-1136)", async () => {
    const cards = Array.from({ length: 60 }, (_, i) =>
      makeItem("todou", i + 1, { title: `Private card ${i + 1}` }),
    );
    vi.spyOn(api, "listUserIssues")
      .mockResolvedValueOnce(page(cards, "60:cursor"))
      .mockRejectedValue(
        Object.assign(new Error("cards refused"), { status: 403 }),
      );
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());
    const view = renderAt("/users/alice", clientWithUser());
    expect(await view.findByText("Private card 30")).toBeTruthy();
    expect(view.queryByText("Private card 31")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("Couldn't load these cards")).toBeTruthy();
    expect(view.queryByText("Private card 1")).toBeNull();
  });

  it("shows empty states with refresh notices after successful empty reads fail", async () => {
    const listIssues = vi
      .spyOn(api, "listUserIssues")
      .mockResolvedValueOnce(page([]))
      .mockRejectedValueOnce(
        Object.assign(new Error("empty cards 500"), { status: 500 }),
      );
    const listProjects = vi
      .spyOn(api, "listUserProjects")
      .mockResolvedValueOnce(noProjects())
      .mockRejectedValueOnce(
        Object.assign(new Error("empty projects 500"), { status: 500 }),
      );
    const client = clientWithUser();
    const view = renderAt("/users/alice", client);
    await view.findByRole("heading", { name: "Their cards" });
    const cards = within(
      view.getByRole("region", { name: "Their cards" }) as HTMLElement,
    );
    const memberships = within(
      view.getByRole("region", { name: "Their projects" }) as HTMLElement,
    );
    for (const title of [
      await cards.findByText("No cards you can see"),
      await memberships.findByText("No projects you are both in"),
    ]) {
      const state = title.closest("[data-slot=empty-state]");
      expect(partOf(state, "empty-state").orientation).toBe("horizontal");
      expect(state?.firstElementChild?.tagName.toLowerCase()).toBe("svg");
      expect(
        title.closest("[role=region]")?.querySelector(".border-dashed"),
      ).toBe(null);
    }
    await waitFor(() => expect(client.isFetching()).toBe(0));

    const cardsKey = userIssuesQuery({
      ref: "alice",
      role: "any",
      state: "open",
    }).queryKey;
    const projectsKey = userProjectsQuery("alice").queryKey;
    await act(async () => {
      await Promise.all([
        client.refetchQueries({ queryKey: cardsKey, exact: true }),
        client.refetchQueries({ queryKey: projectsKey, exact: true }),
      ]);
    });

    expect(cards.getByText("No cards you can see")).toBeTruthy();
    expect(memberships.getByText("No projects you are both in")).toBeTruthy();
    expect((await cards.findByText(/Couldn't refresh these cards/)).title).toBe(
      "empty cards 500",
    );
    expect(
      (await memberships.findByText(/Couldn't refresh these projects/)).title,
    ).toBe("empty projects 500");
    expect(cards.queryByText("Couldn't load these cards")).toBeNull();
    expect(memberships.queryByText("Couldn't load these projects")).toBeNull();
    expect(client.getQueryData(cardsKey)).toEqual({
      items: [],
      next_cursor: null,
      pages: 1,
    });
    expect(client.getQueryData(projectsKey)).toEqual(noProjects());
    expect(listIssues).toHaveBeenNthCalledWith(2, "alice", {
      role: "any",
      state: "open",
      limit: 60,
    });
    expect(listProjects).toHaveBeenNthCalledWith(2, "alice");
  });

  it("drops old cards and a cold failure when filters and login change", async () => {
    let resolveBob!: (value: UserIssuesPage) => void;
    const bobCards = new Promise<UserIssuesPage>((resolve) => {
      resolveBob = resolve;
    });
    const listIssues = vi
      .spyOn(api, "listUserIssues")
      .mockImplementation(async (ref, query): Promise<UserIssuesPage> => {
        if (ref === "bob") {
          return bobCards;
        }
        if (query?.role === "assignee") {
          throw Object.assign(new Error("old assigned failure"), {
            status: 500,
          });
        }
        if (query?.role === "author") {
          return page([makeItem("kela", 5, { title: "Created card" })]);
        }
        if (query?.after === "2:cursor") {
          return page([makeItem("todou", 99, { title: "Old appended card" })]);
        }
        return page(
          [makeItem("todou", 12, { title: "Old first card" })],
          "2:cursor",
        );
      });
    const listProjects = vi.spyOn(api, "listUserProjects").mockImplementation(
      async (ref): Promise<UserProjects> => ({
        items: [
          {
            project:
              ref === "alice"
                ? { id: 1, slug: "todou", name: "Alice Workspace" }
                : { id: 2, slug: "kela", name: "Bob Workspace" },
            role: ref === "alice" ? "admin" : "reader",
            created_at: "2026-05-02T11:03:21.000Z",
          },
        ],
      }),
    );
    const client = clientWithUser();
    client.setQueryData(userQuery("bob").queryKey, {
      ...alice,
      id: 8,
      login: "bob",
      display_name: "Bob Potato",
    });
    const view = renderAt("/users/alice", client);
    expect(await view.findByText("Old first card")).toBeTruthy();
    expect(await view.findByText("Alice Workspace")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("Old appended card")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Assigned" }));
    const cards = within(
      view.getByRole("region", { name: "Their cards" }) as HTMLElement,
    );
    expect(await cards.findByText("old assigned failure")).toBeTruthy();
    expect(cards.getByText("Couldn't load these cards")).toBeTruthy();
    expect(cards.queryByText("Old first card")).toBeNull();
    expect(cards.queryByText("Old appended card")).toBeNull();
    expect(listIssues).toHaveBeenCalledWith("alice", {
      role: "assignee",
      state: "open",
      limit: 60,
    });

    fireEvent.click(view.getByRole("button", { name: "Created" }));
    expect(await cards.findByText("Created card")).toBeTruthy();
    expect(cards.queryByText(/old assigned failure/)).toBeNull();
    expect(cards.queryByText("Old first card")).toBeNull();
    expect(cards.queryByText("Old appended card")).toBeNull();
    expect(listIssues).toHaveBeenCalledWith("alice", {
      role: "author",
      state: "open",
      limit: 60,
    });

    fireEvent.click(view.getByRole("button", { name: "Assigned" }));
    expect(await cards.findByText("old assigned failure")).toBeTruthy();
    expect(cards.getByText("Couldn't load these cards")).toBeTruthy();

    await act(async () => {
      await view.router.navigate({
        to: "/users/$ref",
        params: { ref: "bob" },
        search: { role: "assignee" },
      });
    });
    await waitFor(() =>
      expect(listIssues).toHaveBeenCalledWith("bob", {
        role: "assignee",
        state: "open",
        limit: 60,
      }),
    );
    expect(view.queryByText("Created card")).toBeNull();
    expect(view.queryByText("Old first card")).toBeNull();
    expect(view.queryByText("Old appended card")).toBeNull();
    expect(view.queryByText(/old assigned failure/)).toBeNull();
    await act(async () => {
      resolveBob(page([makeItem("kela", 8, { title: "Bob card" })]));
      await bobCards;
    });
    expect(await view.findByText("Bob card")).toBeTruthy();
    expect(await view.findByText("Bob Workspace")).toBeTruthy();
    expect(view.queryByText("Alice Workspace")).toBeNull();
    expect(view.queryByText("Created card")).toBeNull();
    expect(view.queryByText("Old first card")).toBeNull();
    expect(view.queryByText("Old appended card")).toBeNull();
    expect(view.queryByText(/old assigned failure/)).toBeNull();
    expect(
      client.getQueryData<UserIssuesPage>(
        userIssuesQuery({ ref: "bob", role: "assignee", state: "open" })
          .queryKey,
      )?.items[0]?.title,
    ).toBe("Bob card");
    expect(listIssues).toHaveBeenCalledWith("bob", {
      role: "assignee",
      state: "open",
      limit: 60,
    });
    expect(listProjects).toHaveBeenCalledWith("bob");
  });

  it("keeps a cold card failure visible while its Retry is pending", async () => {
    let resolveRetry!: (value: UserIssuesPage) => void;
    const retry = new Promise<UserIssuesPage>((resolve) => {
      resolveRetry = resolve;
    });
    const listIssues = vi
      .spyOn(api, "listUserIssues")
      .mockRejectedValueOnce(
        Object.assign(new Error("cold cards 500"), { status: 500 }),
      )
      .mockImplementationOnce(async () => retry);
    vi.spyOn(api, "listUserProjects").mockResolvedValue(noProjects());
    const view = renderAt("/users/alice", clientWithUser());
    await view.findByRole("heading", { name: "Their cards" });
    const cards = within(
      view.getByRole("region", { name: "Their cards" }) as HTMLElement,
    );
    expect(await cards.findByText("cold cards 500")).toBeTruthy();
    expect(cards.getByText("Couldn't load these cards")).toBeTruthy();

    fireEvent.click(cards.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(listIssues).toHaveBeenCalledTimes(2));
    expect(cards.getByText("cold cards 500")).toBeTruthy();
    expect(cards.getByText("Couldn't load these cards")).toBeTruthy();
    expect(
      cards.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(listIssues).toHaveBeenNthCalledWith(2, "alice", {
      role: "any",
      state: "open",
      limit: 60,
    });

    await act(async () => {
      resolveRetry(
        page([makeItem("todou", 12, { title: "Recovered cold card" })]),
      );
      await retry;
    });
    expect(await cards.findByText("Recovered cold card")).toBeTruthy();
    expect(cards.queryByText(/cold cards 500/)).toBeNull();
  });
});
