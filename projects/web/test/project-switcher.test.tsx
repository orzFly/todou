import { TooltipProvider } from "@orz/ui/components/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  type InboxItem,
  type InboxPage,
  type MyProjectCreation,
  type Project,
  type ReferenceDirectory,
  TodouError,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { referenceDirectoryQuery } from "../src/api/references.ts";
import { ProjectSwitcher } from "../src/components/project-switcher.tsx";
import { recordVisit, visitsKey } from "../src/lib/project-visits.ts";
import { testQueryClient } from "./render.tsx";

const DAY = 86_400_000;

function project(slug: string, createdDaysAgo = 300): Project {
  return {
    id: slug.length,
    slug,
    name: slug,
    description: "",
    created_at: new Date(Date.now() - createdDaysAgo * DAY).toISOString(),
  };
}

const me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

/** A returned row; exact badge counts come from unread_counts, not this list. */
function inboxItem(slug: string, number: number): InboxItem {
  return {
    id: number,
    number,
    title: `issue ${number}`,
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
    author: me,
    assignees: [],
    labels: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: true,
    unread_comments: 1,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
    project: { id: slug.length, slug, name: slug },
    last_activity_at: "2026-01-02T00:00:00Z",
    pending_spec_review: false,
    mentions_you: false,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
  };
}

/**
 * The switcher needs live routes to land its navigations somewhere; the
 * project subtree mirrors the app's so module keeping sees the real shapes.
 */
function renderSwitcher(
  projects: Project[],
  at = "/",
  inbox?: InboxPage,
  directory?: ReferenceDirectory,
) {
  const c = testQueryClient();
  c.setQueryData(["me"], me);
  c.setQueryData(["projects"], projects);
  // Unseeded by default, which is the shape a switcher sees while the
  // directory is still in flight: every project reads as having no prefix.
  if (directory) c.setQueryData(referenceDirectoryQuery.queryKey, directory);
  vi.spyOn(api, "me").mockResolvedValue(me);
  vi.spyOn(api, "listProjects").mockResolvedValue(projects);
  // Left unseeded elsewhere on purpose: the shell owns this query in the app,
  // so a switcher rendered alone sees exactly the loading/failed shape.
  if (inbox) {
    c.setQueryData(["inbox"], inbox);
    vi.spyOn(api, "getInbox").mockResolvedValue(inbox);
  } else {
    vi.spyOn(api, "getInbox").mockReturnValue(new Promise<InboxPage>(() => {}));
  }

  function SwitcherAtSlug() {
    const { slug } = useParams({ strict: false });
    return <ProjectSwitcher slug={slug ?? "alpha"} />;
  }
  const rootRoute = createRootRoute();
  // The app's id prefix, which the switch rule's route ids name.
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: Outlet,
  });
  const indexRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/",
    component: SwitcherAtSlug,
  });
  const projectsRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects",
    validateSearch: (s) => s,
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
    component: SwitcherAtSlug,
  });
  const child = (
    parent: AnyRoute,
    path: string,
    validateSearch?: (s: Record<string, unknown>) => Record<string, unknown>,
  ) =>
    createRoute({
      getParentRoute: () => parent,
      path,
      ...(validateSearch === undefined ? {} : { validateSearch }),
    });
  const settingsRoute = child(projectRoute, "settings");
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        indexRoute,
        projectsRoute,
        projectRoute.addChildren([
          child(projectRoute, "/", (s) => s),
          child(projectRoute, "board"),
          child(projectRoute, "insights", (s) => s),
          child(projectRoute, "search", (s) => s),
          child(projectRoute, "issues/new", (s) => s),
          settingsRoute.addChildren([
            child(settingsRoute, "/"),
            child(settingsRoute, "members"),
            child(settingsRoute, "labels"),
          ]),
          child(projectRoute, "issues/$number"),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(
    <QueryClientProvider client={c}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return router;
}

async function openSwitcher() {
  const trigger = await screen.findByRole("button", { name: "Switch project" });
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
  return trigger;
}

const optionFor = (name: string) => {
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.includes(name));
  if (!option) throw new Error(`no option for ${name}`);
  return option;
};

// Distinct ages: same-age projects would tie on created_at and leave the
// zero-score tail order at the mercy of module-load millisecond boundaries.
// Without visits the order is [gamma, beta, alpha] (newest creation first).
const fewProjects = [
  project("alpha", 300),
  project("beta", 200),
  project("gamma", 100),
];
const manyProjects = [
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "zeta",
  "eta",
  "theta",
].map((s) => project(s));

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("ProjectSwitcher", () => {
  it("opens a listbox with the current project checked", async () => {
    renderSwitcher(fewProjects);
    await openSwitcher();
    const checked = screen
      .getAllByRole("option")
      .filter((el) => el.hasAttribute("data-selected"));
    expect(checked.map((el) => el.textContent)).toEqual([
      expect.stringContaining("alpha"),
    ]);
  });

  it("leaves out a project the viewer is not a member of, and keeps one whose server does not say (T-909)", async () => {
    renderSwitcher([
      { ...project("alpha", 300), viewer_is_member: true },
      { ...project("reachable", 200), viewer_is_member: false },
      project("unsaid", 100),
    ]);
    await openSwitcher();
    const names = screen
      .getAllByRole("option")
      .map((el) => el.textContent ?? "");
    expect(names).toHaveLength(2);
    expect(names.some((name) => name.includes("alpha"))).toBe(true);
    expect(names.some((name) => name.includes("unsaid"))).toBe(true);
    expect(names.some((name) => name.includes("reachable"))).toBe(false);
  });

  it("orders by frecency: a visit beats newer creation dates", async () => {
    recordVisit(1, "alpha", Date.now() - 1000);
    renderSwitcher(fewProjects);
    await openSwitcher();
    const names = screen.getAllByRole("option").map((el) => el.textContent);
    expect(names[0]).toContain("alpha");
  });

  it("shows the filter box below 8 projects too", async () => {
    renderSwitcher(fewProjects);
    await openSwitcher();
    expect(
      screen.getByRole("combobox", { name: "Search projects" }),
    ).toBeTruthy();
  });

  it("filters by name/slug and shows an empty state on no match", async () => {
    renderSwitcher(manyProjects);
    await openSwitcher();
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "zeta" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    fireEvent.change(input, { target: { value: "no-such" } });
    await waitFor(() =>
      expect(screen.getByText("No projects match")).toBeTruthy(),
    );
  });

  it("walks with arrows and navigates with Enter to the project home", async () => {
    const router = renderSwitcher(fewProjects);
    await openSwitcher();
    const box = screen.getByRole("combobox");
    // Unvisited, newest first: gamma, beta, alpha.
    fireEvent.keyDown(box, { key: "Home" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta"),
    );
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("floats fresh projects by creation bonus, with no badge (T-87)", async () => {
    renderSwitcher([...fewProjects, project("newborn", 2)]);
    await openSwitcher();
    const names = screen.getAllByRole("option").map((el) => el.textContent);
    expect(names[0]).toContain("newborn");
    expect(names[0]).not.toContain("新");
  });

  it("still renders when localStorage is unavailable", async () => {
    const denied = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("denied");
      });
    renderSwitcher(fewProjects);
    await openSwitcher();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    denied.mockRestore();
  });

  it("records the visit key per user", () => {
    recordVisit(1, "todou", Date.now());
    expect(localStorage.getItem(visitsKey(1))).toBeTruthy();
    expect(localStorage.getItem(visitsKey(2))).toBeNull();
  });
});

async function pickProject(name: string) {
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.includes(name));
  if (!option) throw new Error(`no option for ${name}`);
  fireEvent.click(option);
}

describe("ProjectSwitcher options are links (T-117)", () => {
  it("renders each option as an anchor carrying the destination", async () => {
    renderSwitcher(fewProjects, "/projects/alpha/board");
    await openSwitcher();
    const options = screen.getAllByRole("option");
    expect(options.map((el) => el.tagName)).toEqual(["A", "A", "A"]);
    // Module keeping has to be resolved into the href, not on click: a
    // middle-click never reaches our handler.
    const beta = options.find((el) => el.textContent?.includes("beta"));
    expect(beta?.getAttribute("href")).toBe("/projects/beta/board");
  });

  it.each([["metaKey"], ["ctrlKey"]])(
    "keeps the picker open when a %s click opens a new tab",
    async (modifier) => {
      const router = renderSwitcher(fewProjects);
      await openSwitcher();
      fireEvent.click(optionFor("beta"), { [modifier]: true });
      expect(screen.queryByRole("listbox")).toBeTruthy();
      expect(router.state.location.pathname).toBe("/");
    },
  );

  it("goes there on a plain click and closes", async () => {
    const router = renderSwitcher(fewProjects);
    await openSwitcher();
    fireEvent.click(optionFor("beta"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta"),
    );
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("links the footer to All projects and to a new project (T-904, T-936)", async () => {
    renderSwitcher(fewProjects, "/projects/alpha/board");
    await openSwitcher();
    const all = screen.getByRole("link", { name: "All projects" });
    expect(all.getAttribute("href")).toBe("/projects");
    // A prefix of every project's page, which is not All projects.
    expect(all.hasAttribute("aria-current")).toBe(false);
    expect(
      screen.getByRole("link", { name: "New project" }).getAttribute("href"),
    ).toBe("/?new=true");
  });

  it("closes on a plain click in the footer, not on a modified one", async () => {
    const router = renderSwitcher(fewProjects, "/projects/alpha");
    await openSwitcher();
    fireEvent.click(screen.getByRole("link", { name: "All projects" }), {
      ctrlKey: true,
    });
    expect(screen.queryByRole("listbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "All projects" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects"),
    );
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });
});

describe("ProjectSwitcher keeps the nav module (T-94)", () => {
  it("switches board to board", async () => {
    const router = renderSwitcher(fewProjects, "/projects/alpha/board");
    await openSwitcher();
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta/board"),
    );
  });

  it("switches settings to settings", async () => {
    const router = renderSwitcher(fewProjects, "/projects/alpha/settings");
    await openSwitcher();
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta/settings"),
    );
  });

  it("switches a settings category to the same category (T-973)", async () => {
    const router = renderSwitcher(
      fewProjects,
      "/projects/alpha/settings/members",
    );
    await openSwitcher();
    expect(optionFor("beta").getAttribute("href")).toBe(
      "/projects/beta/settings/members",
    );
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/beta/settings/members",
      ),
    );
  });

  it("links the list without the old search params", async () => {
    renderSwitcher(fewProjects, "/projects/alpha?category=closed&q=x");
    await openSwitcher();
    expect(optionFor("beta").getAttribute("href")).toBe("/projects/beta");
  });

  it("links the list from an issue detail page", async () => {
    renderSwitcher(fewProjects, "/projects/alpha/issues/7");
    await openSwitcher();
    expect(optionFor("beta").getAttribute("href")).toBe("/projects/beta");
  });

  it("switches list to list without the old search params", async () => {
    const router = renderSwitcher(
      fewProjects,
      "/projects/alpha?category=closed&q=x",
    );
    await openSwitcher();
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta"),
    );
    expect(router.state.location.search).toEqual({});
  });

  it("falls back to the list from an issue detail page", async () => {
    const router = renderSwitcher(fewProjects, "/projects/alpha/issues/7");
    await openSwitcher();
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta"),
    );
  });
});

/** A row's address, its params as a map so their order does not matter. */
function destinationOf(name: string) {
  const url = new URL(
    optionFor(name).getAttribute("href") ?? "",
    "http://todou.example",
  );
  return {
    path: url.pathname,
    search: Object.fromEntries(url.searchParams),
  };
}

describe("ProjectSwitcher keeps the page and what it means elsewhere (T-973)", () => {
  it("switches New issue to New issue, still quoting the same comment", async () => {
    const router = renderSwitcher(
      fewProjects,
      "/projects/alpha/issues/new?quote_issue=5&quote_comment=9",
    );
    await openSwitcher();
    expect(destinationOf("beta")).toEqual({
      path: "/projects/beta/issues/new",
      search: { quote_issue: "5", quote_comment: "9", quote_project: "alpha" },
    });
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta/issues/new"),
    );
    expect(router.state.location.search).toEqual({
      quote_issue: 5,
      quote_comment: 9,
      quote_project: "alpha",
    });
  });

  it("switches search to search with the words, not this project's filters", async () => {
    renderSwitcher(fewProjects, "/projects/alpha/search?q=foo&status=3");
    await openSwitcher();
    expect(destinationOf("beta")).toEqual({
      path: "/projects/beta/search",
      search: { q: "foo" },
    });
  });

  it("switches Insights to Insights over the same range", async () => {
    renderSwitcher(fewProjects, "/projects/alpha/insights?range=90d");
    await openSwitcher();
    expect(destinationOf("beta")).toEqual({
      path: "/projects/beta/insights",
      search: { range: "90d" },
    });
  });

  it("goes to the list of a project where the role cannot see the page", async () => {
    renderSwitcher(
      [
        project("alpha", 300),
        { ...project("beta", 200), viewer_role: "guest" },
        project("gamma", 100),
      ],
      "/projects/alpha/insights?range=90d",
    );
    await openSwitcher();
    expect(optionFor("beta").getAttribute("href")).toBe("/projects/beta");
    expect(destinationOf("gamma").path).toBe("/projects/gamma/insights");
  });
});

/** The badge text of a row, or null when the row carries no badge. */
function badgeOf(name: string) {
  const option = screen
    .getAllByRole("option")
    .find((el) => el.textContent?.includes(name));
  if (!option) throw new Error(`no option for ${name}`);
  return (
    option.querySelector('[data-slot="project-spelling"] + span[aria-hidden]')
      ?.textContent ?? null
  );
}

describe("ProjectSwitcher unread badges (T-202)", () => {
  it("reads exact unread_counts despite trimmed rows, and leaves quiet projects bare", async () => {
    renderSwitcher(fewProjects, "/", {
      items: [inboxItem("alpha", 1), inboxItem("beta", 2)],
      truncated: true,
      unread_counts: { alpha: 2, beta: 1 },
    });
    await openSwitcher();
    expect(badgeOf("alpha")).toBe("2");
    expect(badgeOf("beta")).toBe("1");
    expect(badgeOf("gamma")).toBeNull();
  });

  it("shows no badge at all while the inbox is unavailable", async () => {
    const router = renderSwitcher(fewProjects);
    await openSwitcher();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    for (const name of ["alpha", "beta", "gamma"]) {
      expect(badgeOf(name)).toBeNull();
    }
    // The picker still does its job with the count missing.
    await pickProject("beta");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta"),
    );
  });

  it("announces the count only on rows that have one", async () => {
    renderSwitcher(fewProjects, "/", {
      items: [inboxItem("beta", 1)],
      truncated: true,
      unread_counts: { beta: 2 },
    });
    await openSwitcher();
    expect(
      screen.getByRole("option", { name: "beta — 2 unread" }),
    ).toBeTruthy();
    // No count means no aria-label, so this row is announced by its own
    // content — the name and the spelling token, and nothing about unreads.
    const alpha = screen
      .getAllByRole("option")
      .find((el) => el.textContent?.includes("alpha"));
    expect(alpha?.getAttribute("aria-label")).toBe(null);
    expect(alpha?.textContent).not.toContain("unread");
  });
});

describe("ProjectSwitcher and the REF prefix", () => {
  const DIRECTORY: ReferenceDirectory = {
    entries: [
      {
        prefix: "CH",
        slug: "homelab",
        from: "2020-01-01T00:00:00.000Z",
        to: null,
      },
    ],
    contested: [],
  };
  const withHomelab = [...manyProjects, project("homelab", 50)];

  it("reaches homelab by typing CH, and says so on the row", async () => {
    // The card's own complaint: searching `CH` here used to return nothing.
    renderSwitcher(withHomelab, "/", undefined, DIRECTORY);
    await openSwitcher();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "CH" },
    });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    const row = screen.getByRole("option");
    expect(row.textContent).toContain("homelab");
    // The token at the row's end is the bare REF, and the hit is painted on
    // it. Queried precisely: the icon beside the name falls back to the REF
    // too, so "CH" appears on this row twice.
    const token = row.querySelector('[data-slot="project-spelling"]');
    expect(token?.textContent).toBe("CH");
    expect(token?.querySelector("mark")?.textContent).toBe("CH");
    expect(row.textContent).not.toContain("CH-");
  });

  it("writes each row's spelling token under an empty query", async () => {
    renderSwitcher(withHomelab, "/", undefined, DIRECTORY);
    await openSwitcher();
    const rows = screen.getAllByRole("option");
    // Exactly one token per row: the REF where there is one, the slug where
    // there is not — never an empty tail.
    const tokenOf = (el: HTMLElement | undefined) =>
      el?.querySelector('[data-slot="project-spelling"]')?.textContent;
    expect(
      tokenOf(rows.find((el) => el.textContent?.includes("homelab"))),
    ).toBe("CH");
    expect(tokenOf(rows.find((el) => el.textContent?.includes("alpha")))).toBe(
      "alpha",
    );
  });
});

describe("ProjectSwitcher's New project (T-660)", () => {
  const verdict = (reason: MyProjectCreation["reason"]): MyProjectCreation => ({
    allowed: reason === null,
    reason,
    limit: reason === "limit_reached" ? 3 : null,
    used: reason === "limit_reached" ? 3 : null,
  });
  const newProject = () => screen.queryByRole("link", { name: "New project" });

  /** The switcher open, once its read of the answer has settled. */
  async function openWith(answer: Promise<MyProjectCreation>) {
    const read = vi.spyOn(api, "getMyProjectCreation").mockReturnValue(answer);
    renderSwitcher(fewProjects, "/projects/alpha");
    await openSwitcher();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => {
      await answer.catch(() => undefined);
    });
  }

  it("is gone when only instance admins may create projects", async () => {
    await openWith(Promise.resolve(verdict("admins_only")));
    await waitFor(() => expect(newProject()).toBeNull());
    // The footer is there: an absence in an empty one would prove nothing.
    expect(screen.getByRole("link", { name: "All projects" })).toBeTruthy();
  });

  it("stays at a reached limit, where the dialog says why", async () => {
    await openWith(Promise.resolve(verdict("limit_reached")));
    expect(newProject()).not.toBeNull();
  });

  it("stays when the answer cannot be read", async () => {
    await openWith(
      Promise.reject(new TodouError(500, "internal", "internal server error")),
    );
    expect(newProject()).not.toBeNull();
  });
});
