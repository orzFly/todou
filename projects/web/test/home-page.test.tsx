import { TooltipProvider } from "@orz/ui/components/tooltip";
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
import {
  type InboxPage,
  type Issue,
  type MyProjectCreation,
  type Project,
  type ProjectWatchers,
  type ReferenceDirectory,
  TodouError,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { api } from "../src/api/queries.ts";
import { HomeSidebar } from "../src/components/home/home-sidebar.tsx";
import { InboxPanel } from "../src/components/inbox/inbox-panel.tsx";
import { InboxButton } from "../src/components/inbox-button.tsx";
import { ProjectSwitcher } from "../src/components/project-switcher.tsx";
import { recordVisit } from "../src/lib/project-visits.ts";
import { router as appRouter } from "../src/router.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { expectVisible } from "./visibility.ts";
import { BOT, CLAUDE, watcher } from "./watcher-fixtures.ts";

/**
 * Home (T-904): the left column of places and projects, the inbox beside it,
 * and the card opened from it filling the rest. Mounted on the app's own
 * route table, so the redirects from the two pages home replaced, the
 * shell's pane and the page in `<main>` are all the real ones; the server is
 * the API client, stubbed method by method.
 */

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const DAY = 86_400_000;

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

let ids = 0;
function project(
  slug: string,
  { name = slug, createdDaysAgo = 300, icon_url = null as string | null } = {},
): Project {
  ids += 1;
  return {
    id: ids,
    slug,
    name,
    description: "",
    icon_url,
    created_at: new Date(Date.now() - createdDaysAgo * DAY).toISOString(),
  } as Project;
}

function inboxItem(
  slug: string,
  number: number,
  over: Partial<InboxPage["items"][number]> = {},
): InboxPage["items"][number] {
  return {
    id: slug.length * 1000 + number,
    number,
    title: `${slug} ${number}`,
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
    project: { id: 1, slug, name: slug },
    last_activity_at: "2026-01-02T00:00:00Z",
    pending_spec_review: false,
    mentions_you: false,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    ...over,
  };
}

function page(
  unread_counts: Record<string, number>,
  items: InboxPage["items"] = [],
): InboxPage {
  return {
    items,
    truncated:
      items.length <
      Object.values(unread_counts).reduce((total, count) => total + count, 0),
    unread_counts,
  };
}

const NO_WATCHERS: ProjectWatchers = { project: [], issues: {} };

type Setup = {
  url?: string;
  width?: number;
  projects?: Project[];
  /** The projects read fails. */
  projectsFail?: boolean;
  inbox?: InboxPage;
  watchers?: Record<string, ProjectWatchers>;
  directory?: ReferenceDirectory;
  mutes?: { issues: unknown[]; projects: unknown[] };
};

function renderHome({
  url = "/",
  // Room for the sidebar, the inbox and a card side by side (T-936).
  width = 1800,
  projects = [],
  projectsFail = false,
  inbox = page({}),
  watchers = {},
  directory = { entries: [], contested: [] },
  mutes = { issues: [], projects: [] },
}: Setup = {}) {
  happyDom.happyDOM.setViewport({ width });
  // Anything not stubbed below is a server this test does not have.
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { error: { code: "not_found", message: "no such fixture" } },
      { status: 404 },
    ),
  );
  const client = testQueryClient();
  client.setQueryData(["me"], me);
  client.setQueryData(["inbox"], inbox);
  // The inbox under test is what the case writes into the cache; a refetch
  // would answer with what the spy holds instead.
  client.setQueryDefaults(["inbox"], { staleTime: Number.POSITIVE_INFINITY });
  vi.spyOn(api, "me").mockResolvedValue(me);
  if (projectsFail) {
    vi.spyOn(api, "listProjects").mockRejectedValue(
      new Error("projects unavailable"),
    );
  } else {
    client.setQueryData(["projects"], projects);
    vi.spyOn(api, "listProjects").mockResolvedValue(projects);
  }
  const getInbox = vi.spyOn(api, "getInbox").mockResolvedValue(inbox);
  vi.spyOn(api, "getMutes").mockResolvedValue(mutes as never);
  vi.spyOn(api, "projectWatchers").mockImplementation(async (slug) =>
    structuredClone(watchers[slug] ?? NO_WATCHERS),
  );
  vi.spyOn(api, "getReferenceDirectory").mockResolvedValue(directory);
  const router = createRouter({
    routeTree: appRouter.routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, client, getInbox };
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

const homeNav = () => screen.getByRole("navigation", { name: "Home" });
const findHomeNav = () => screen.findByRole("navigation", { name: "Home" });
/** The middle column: the inbox's own bar and the groups under it. */
const inboxBar = () => screen.getByRole("toolbar", { name: "Inbox" });
/** A project's link in the left column. */
const projectLink = (slug: string) =>
  homeNav().querySelector<HTMLAnchorElement>(`a[href="/projects/${slug}"]`);

/** The projects in the left column, in the order it lists them. */
const projectOrder = () =>
  [
    ...homeNav().querySelectorAll<HTMLAnchorElement>('a[href^="/projects/"]'),
  ].map((link) => link.getAttribute("href")?.slice("/projects/".length));

describe("home beside the pane (T-904, T-936)", () => {
  it("is the left column and the inbox, with nothing in <main>", async () => {
    const { router } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 1 }, [inboxItem("alpha", 1)]),
    });
    await findHomeNav();
    await screen.findByText("alpha 1");
    expect(inboxBar()).toBeTruthy();
    const main = document.querySelector("main") as HTMLElement;
    // Settled: the page in <main> is home's, not its skeleton.
    await waitFor(() =>
      expect(main.querySelector('[data-testid="page-skeleton"]')).toBeNull(),
    );
    expect(main.childElementCount).toBe(0);
    expect(main.textContent).toBe("");
    // Neither column is inside it.
    expect(main.contains(homeNav())).toBe(false);
    expect(main.contains(inboxBar())).toBe(false);
    expect(router.state.location.pathname).toBe("/");
  });

  it("opens New project over All projects at /projects?new=1, and closes it in place (T-936)", async () => {
    const { router } = renderHome({
      url: "/projects?new=1",
      projects: [project("alpha")],
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("New project");
    expect(router.state.location.pathname).toBe("/projects");
    // The sidebar stands beside it, its Projects heading the place on
    // screen; hidden from the reader only while the dialog is up.
    const nav = await screen.findByRole("navigation", {
      name: "Home",
      hidden: true,
    });
    const heading = within(nav).getByRole("link", {
      name: "Projects",
      hidden: true,
    });
    expect(heading.getAttribute("aria-current")).toBe("page");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/projects");
    expect(router.state.location.search).toEqual({});
    expect(router.history.length).toBe(1);
  });

  it("lands old /inbox?tab=specs on home with Specs chosen, in place", async () => {
    const { router } = renderHome({
      url: "/inbox?tab=specs",
      projects: [project("alpha")],
      inbox: page({ alpha: 2 }, [
        inboxItem("alpha", 1, { pending_spec_review: true }),
        inboxItem("alpha", 2),
      ]),
    });
    await screen.findByText("alpha 1");
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toEqual({ tab: "specs" });
    expect(router.history.length).toBe(1);
    expect(screen.queryByText("alpha 2")).toBeNull();
  });

  it("keeps the dialog closed on bare home, and opens it from New project", async () => {
    const { router } = renderHome({ projects: [project("plain")] });
    await findHomeNav();
    expect(screen.queryByRole("dialog")).toBeNull();
    const create = within(homeNav()).getByRole("link", { name: "New project" });
    fireEvent.click(create);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("New project");
    // Closing drops the flag in place.
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.search).toEqual({});
  });

  it("lists Inbox, Muted and Settings, then the projects, then New project, every one a link", async () => {
    renderHome({
      projects: [project("alpha"), project("beta")],
      inbox: page({ alpha: 2, beta: 1 }),
      mutes: { issues: [{}, {}], projects: [{}] },
    });
    const nav = await findHomeNav();
    await waitFor(() => expect(projectLink("alpha")).not.toBeNull());
    const links = [...nav.querySelectorAll("a")];
    const hrefs = links.map((link) => link.getAttribute("href"));
    expect(hrefs.slice(0, 4)).toEqual([
      "/",
      "/inbox/muted",
      "/settings",
      "/projects",
    ]);
    expect(hrefs.at(-1)).toBe("/?new=true");
    expect(hrefs.slice(4, -1).sort()).toEqual([
      "/projects/alpha",
      "/projects/beta",
    ]);
    // Nothing in it acts in place: every entry is somewhere to go.
    expect(nav.querySelectorAll("button")).toHaveLength(0);
    // The heading the projects stand under, a link to all of them (T-936).
    const heading = within(nav).getByRole("heading", { name: "Projects" });
    expect(
      within(heading)
        .getByRole("link", { name: "Projects" })
        .getAttribute("href"),
    ).toBe("/projects");
    // Inbox is the place on screen; the counts are the header's and the
    // muted page's.
    const inbox = within(nav).getByRole("link", { name: /^Inbox/ });
    expect(inbox.getAttribute("aria-current")).toBe("page");
    expect(inbox.textContent).toContain("3");
    expect(within(nav).getByRole("link", { name: /^Muted/ }).textContent).toBe(
      "Muted3",
    );
  });

  it("leaves out a project the viewer is not a member of, and keeps one whose server does not say (T-909)", async () => {
    renderHome({
      projects: [
        { ...project("joined"), viewer_is_member: true },
        { ...project("reachable"), viewer_is_member: false },
        project("unsaid"),
      ],
    });
    await findHomeNav();
    await waitFor(() => expect(projectLink("joined")).not.toBeNull());
    expect(projectOrder().sort()).toEqual(["joined", "unsaid"]);
    expect(projectLink("reachable")).toBeNull();
  });

  it("names a project's link by its name and then its REF, and only where it has one", async () => {
    renderHome({
      projects: [project("homelab"), project("plain")],
      directory: {
        entries: [
          {
            prefix: "CH",
            slug: "homelab",
            from: "2020-01-01T00:00:00.000Z",
            to: null,
          },
        ],
        contested: [],
      },
    });
    await findHomeNav();
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "homelab CH" }).getAttribute("href"),
      ).toBe("/projects/homelab"),
    );
    expect(projectLink("plain")?.querySelector(".sr-only")).toBeNull();
    expect(screen.getByRole("link", { name: "plain" })).toBe(
      projectLink("plain"),
    );
  });

  it("draws a project's icon, the REF glyph until an image is uploaded", async () => {
    class LoadedImage extends EventTarget {
      complete = true;
      naturalWidth = 20;
      crossOrigin: string | null = null;
      referrerPolicy = "";
      src = "";
    }
    vi.stubGlobal("Image", LoadedImage);
    const iconUrl = "/api/projects/2/icon?v=home";
    renderHome({
      projects: [project("atlas"), project("drawn", { icon_url: iconUrl })],
      directory: {
        entries: [
          {
            prefix: "XYZ",
            slug: "atlas",
            from: "2020-01-01T00:00:00.000Z",
            to: null,
          },
        ],
        contested: [],
      },
    });
    await findHomeNav();
    const atlas = await screen.findByRole("link", { name: "atlas XYZ" });
    const glyph = within(atlas).getByText("XYZ", {
      selector: '[data-slot="avatar-fallback-glyph"]',
    });
    expectVisible(glyph);
    await waitFor(() =>
      expect(
        projectLink("drawn")?.querySelector("img")?.getAttribute("src"),
      ).toBe(iconUrl),
    );
    // The icon is drawing, not reading: the name stays the project's.
    expect(screen.getByRole("link", { name: "drawn" })).toBe(
      projectLink("drawn"),
    );
  });

  it("orders the projects as the switcher does: by visits, never-visited trailing newest-first and dimmed", async () => {
    recordVisit(1, "busy", Date.now() - 1000);
    renderHome({
      projects: [
        project("old-never", { createdDaysAgo: 400 }),
        project("newer-never", { createdDaysAgo: 100 }),
        project("busy"),
      ],
    });
    await findHomeNav();
    await waitFor(() => expect(projectLink("busy")).not.toBeNull());
    expect(projectOrder()).toEqual(["busy", "newer-never", "old-never"]);
    const look = await todouLook();
    const drawn = (slug: string) => look.on(projectLink(slug) as HTMLElement);
    const quiet = look.words("text-muted-foreground");
    expect(drawn("busy")).not.toMatchObject(quiet);
    expect(drawn("old-never")).toMatchObject(quiet);
  });

  it("floats a project born days ago up by its creation, with no badge (T-87)", async () => {
    renderHome({
      projects: [project("plain"), project("newborn", { createdDaysAgo: 2 })],
    });
    await findHomeNav();
    await waitFor(() => expect(projectLink("newborn")).not.toBeNull());
    expect(projectOrder()).toEqual(["newborn", "plain"]);
    expect(projectLink("newborn")?.textContent).not.toContain("新");
  });

  it("counts each project's unread from the same numbers as the header's total", async () => {
    // One returned alpha row cannot explain a 120 badge: summing the items
    // or grouping them by slug must fail here.
    renderHome({
      projects: [project("alpha"), project("beta"), project("quiet")],
      inbox: page({ alpha: 120, beta: 3 }, [inboxItem("alpha", 1)]),
    });
    await findHomeNav();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "alpha 120 unread" })).toBe(
        projectLink("alpha"),
      ),
    );
    expect(
      projectLink("alpha")?.querySelector('[data-slot="badge"]')?.textContent,
    ).toBe("99+");
    expect(screen.getByRole("link", { name: "beta 3 unread" })).toBe(
      projectLink("beta"),
    );
    expect(screen.getByRole("link", { name: "quiet" })).toBe(
      projectLink("quiet"),
    );
    expect(
      screen.getByRole("link", { name: "Inbox — 123 unread" }),
    ).toBeTruthy();
  });

  it("lights a project for an agent at it or at one of its cards, never for one watching everything", async () => {
    renderHome({
      projects: [
        project("by-project"),
        project("by-card"),
        project("everywhere"),
        project("nobody"),
      ],
      watchers: {
        "by-project": {
          project: [watcher(CLAUDE, { scope: "project" })],
          issues: {},
        },
        "by-card": { project: [], issues: { "4": [watcher(BOT)] } },
        everywhere: {
          project: [watcher(BOT, { scope: "all_projects" })],
          issues: {},
        },
      },
    });
    await findHomeNav();
    const dot = (slug: string) =>
      projectLink(slug)?.querySelector("[data-online-dot]") ?? null;
    await waitFor(() => expect(dot("by-project")).not.toBeNull());
    await waitFor(() => expect(dot("by-card")).not.toBeNull());
    expect(dot("everywhere")).toBeNull();
    expect(dot("nobody")).toBeNull();
  });

  it("puts a Retry where the projects were when they fail to load, and keeps the places", async () => {
    renderHome({ projectsFail: true });
    const nav = await findHomeNav();
    await waitFor(() =>
      expect(within(nav).getByRole("button", { name: /retry/i })).toBeTruthy(),
    );
    for (const name of [/^Inbox/, /^Muted/, /^Settings/]) {
      expect(within(nav).getByRole("link", { name })).toBeTruthy();
    }
  });
});

describe("the left column's New project (T-660)", () => {
  const verdict = (reason: MyProjectCreation["reason"]): MyProjectCreation => ({
    allowed: reason === null,
    reason,
    limit: reason === "limit_reached" ? 3 : null,
    used: reason === "limit_reached" ? 3 : null,
  });
  const newProject = () =>
    within(homeNav()).queryByRole("link", { name: "New project" });
  /** Settled either way, so a link still there is the answer, not a wait. */
  const settled = (client: ReturnType<typeof renderHome>["client"]) =>
    waitFor(() =>
      expect(client.getQueryState(["me", "project-creation"])?.status).not.toBe(
        "pending",
      ),
    );

  it("is gone when only instance admins may create projects", async () => {
    vi.spyOn(api, "getMyProjectCreation").mockResolvedValue(
      verdict("admins_only"),
    );
    const { client } = renderHome();
    await findHomeNav();
    await settled(client);
    expect(newProject()).toBeNull();
    // The column is there: an absence in an empty one would prove nothing.
    expect(within(homeNav()).getByRole("link", { name: "Muted" })).toBeTruthy();
  });

  it("stays at a reached limit, where the dialog says why", async () => {
    vi.spyOn(api, "getMyProjectCreation").mockResolvedValue(
      verdict("limit_reached"),
    );
    const { client } = renderHome();
    await findHomeNav();
    await settled(client);
    expect(client.getQueryData(["me", "project-creation"])).toEqual(
      verdict("limit_reached"),
    );
    expect(newProject()).not.toBeNull();
  });

  it("stays when the answer cannot be read", async () => {
    vi.spyOn(api, "getMyProjectCreation").mockRejectedValue(
      new TodouError(500, "internal", "internal server error"),
    );
    const { client } = renderHome();
    await findHomeNav();
    await settled(client);
    expect(client.getQueryState(["me", "project-creation"])?.status).toBe(
      "error",
    );
    expect(newProject()).not.toBeNull();
  });
});

describe("the left column's Muted (T-904)", () => {
  const issue = {
    project: { slug: "p", name: "Project" },
    number: 7,
    title: "quiet",
    body_preview: null,
    mode: "forever" as const,
    muted_at: "2026-01-01T00:00:00Z",
  };

  function renderColumn(client = testQueryClient()) {
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "getInbox").mockResolvedValue(page({}));
    return renderWithProviders(<HomeSidebar />, client);
  }

  it("counts muted projects and cards together, and follows the shared cache", async () => {
    const client = testQueryClient();
    const mutes = {
      issues: [issue, { ...issue, number: 8 }],
      projects: [
        { slug: "q", name: "Quiet", icon_url: null, muted_at: issue.muted_at },
      ],
    };
    vi.spyOn(api, "getMutes").mockResolvedValue(mutes);
    client.setQueryData(mutesQuery.queryKey, mutes);
    const view = renderColumn(client);
    const link = await view.findByRole("link", { name: "Muted 3" });
    expect(link.getAttribute("href")).toBe("/inbox/muted");
    await act(async () => {
      client.setQueryData(mutesQuery.queryKey, {
        issues: [issue],
        projects: [],
      });
    });
    await view.findByRole("link", { name: "Muted 1" });
    await act(async () => {
      client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    });
    expect(await view.findByRole("link", { name: "Muted" })).toBe(link);
  });

  it.each(["pending", "failed"] as const)(
    "keeps Muted without a count, and without an error, while mutes are %s",
    async (state) => {
      const get = vi.spyOn(api, "getMutes");
      if (state === "pending") get.mockReturnValue(Promise.race([]));
      else get.mockRejectedValue(new Error("mutes unavailable"));
      const client = testQueryClient();
      const view = renderColumn(client);
      const link = await view.findByRole("link", { name: "Muted" });
      if (state === "failed") {
        await waitFor(() =>
          expect(client.getQueryState(mutesQuery.queryKey)?.status).toBe(
            "error",
          ),
        );
      }
      expect(link.getAttribute("href")).toBe("/inbox/muted");
      expect(view.queryByText(/mutes unavailable/)).toBeNull();
    },
  );
});

describe("home on a narrow window (T-904)", () => {
  it("is the inbox alone, with the places in a sheet behind Projects", async () => {
    renderHome({
      width: 390,
      projects: [project("alpha")],
      inbox: page({ alpha: 1 }, [inboxItem("alpha", 1)]),
    });
    await screen.findByText("alpha 1");
    expect(screen.queryByRole("navigation", { name: "Home" })).toBeNull();
    // The inbox is the page itself, in <main>.
    expect(document.querySelector("main")?.contains(inboxBar())).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    const sheet = await screen.findByRole("dialog");
    const nav = within(sheet).getByRole("navigation", { name: "Home" });
    expect(
      [...nav.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    ).toEqual([
      "/",
      "/inbox/muted",
      "/settings",
      "/projects",
      "/projects/alpha",
      "/?new=true",
    ]);
  });

  it("closes the sheet on a plain click, and leaves it for a modified one", async () => {
    renderHome({ width: 390, projects: [project("alpha")] });
    fireEvent.click(await screen.findByRole("button", { name: "Projects" }));
    const sheet = await screen.findByRole("dialog");
    const muted = within(sheet).getByRole("link", { name: /^Muted/ });
    fireEvent.click(muted, { ctrlKey: true });
    expect(screen.getByRole("dialog")).toBe(sheet);
    fireEvent.click(within(sheet).getByRole("link", { name: /^Settings/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

/** The rows of the middle column, by their card's title, top to bottom. */
const rowTitles = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[data-pane-collection='inbox'] [data-return-id] a[href*='/issues/']:not([title]):not([href*='/spec'])",
    ),
  ].map((link) => link.textContent);

async function openRow(
  router: ReturnType<typeof renderHome>["router"],
  title: string,
) {
  const link = await screen.findByRole("link", { name: title });
  fireEvent.click(link);
  await waitFor(() =>
    expect(router.state.location.pathname).toMatch(/\/issues\/\d+$/),
  );
}

describe("the inbox beside an open card (T-904)", () => {
  const rows = [
    inboxItem("alpha", 1),
    inboxItem("alpha", 2),
    inboxItem("alpha", 3),
  ];

  it("marks the row of the card on screen", async () => {
    const { router } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(router, "alpha 2");
    const link = await screen.findByRole("link", { name: "alpha 2" });
    await waitFor(() =>
      expect(link.closest("li")?.hasAttribute("data-current")).toBe(true),
    );
    expect(link.getAttribute("aria-current")).toBe("page");
    // The pane is still there beside it, and <main> is the card's.
    expect(homeNav()).toBeTruthy();
  });

  it("draws the rows of the other projects as before when one is open (T-1135)", async () => {
    const { router } = renderHome({
      projects: [project("alpha"), project("beta")],
      inbox: page({ alpha: 3, beta: 1 }, [...rows, inboxItem("beta", 4)]),
    });
    const look = await todouLook({ orz: ["list"] });
    const drawn = () => {
      const link = screen.getByRole("link", { name: "beta 4" });
      return [".orz-list-item", ".orz-list", ".orz-list-set"].map((part) => {
        const element = link.closest(part);
        if (element === null) throw new Error(`no ${part} around the row`);
        return look.on(element);
      });
    };
    await screen.findByRole("link", { name: "beta 4" });
    const before = drawn();
    await openRow(router, "alpha 2");
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: "alpha 2" })
          .closest("li")
          ?.hasAttribute("data-current"),
      ).toBe(true),
    );
    expect(drawn()).toEqual(before);
  });

  it.each([
    ["two columns, the sidebar moved off", 1600, true],
    ["three columns, the sidebar still there", 1800, false],
  ])(
    "leads the inbox's bar with the places' button in %s: %s (T-936)",
    async (_what, width, shown) => {
      const { router } = renderHome({
        width,
        projects: [project("alpha")],
        inbox: page({ alpha: 3 }, rows),
      });
      await openRow(router, "alpha 2");
      const first = within(inboxBar()).getAllByRole("button")[0];
      expect(first?.getAttribute("aria-label") === "Projects").toBe(shown);
      expect(screen.queryByRole("navigation", { name: "Home" }) !== null).toBe(
        !shown,
      );
    },
  );

  it("keeps the row in its place, read, once the inbox no longer has it", async () => {
    const { router, client } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(router, "alpha 2");
    await act(async () => {
      client.setQueryData(
        ["inbox"],
        page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
      );
    });
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3"]);
    const link = screen.getByRole("link", { name: "alpha 2" });
    const row = link.closest("li") as HTMLElement;
    expect(row.hasAttribute("data-current")).toBe(true);
    expect(within(row).queryByRole("button", { name: /mark as read/ })).toBe(
      null,
    );
    // The rows around it carry on as they were.
    expect(
      within(
        screen
          .getByRole("link", { name: "alpha 1" })
          .closest("li") as HTMLElement,
      ).getByRole("button", { name: /mark as read/ }),
    ).toBeTruthy();
  });

  it("lets the row go once another card is opened", async () => {
    const { router, client } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(router, "alpha 2");
    await act(async () => {
      client.setQueryData(
        ["inbox"],
        page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
      );
    });
    expect(rowTitles()).toContain("alpha 2");
    await openRow(router, "alpha 3");
    await waitFor(() => expect(rowTitles()).toEqual(["alpha 1", "alpha 3"]));
  });

  it("lets the row go when the tab changes", async () => {
    const { router, client } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(router, "alpha 2");
    await act(async () => {
      client.setQueryData(
        ["inbox"],
        page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
      );
    });
    expect(rowTitles()).toContain("alpha 2");
    // Comments, which every row here has: the list changes, and the card
    // beside it goes with the old one, as a mail client's reading pane does.
    fireEvent.click(
      within(inboxBar()).getByRole("button", { name: "Comments" }),
    );
    await waitFor(() =>
      expect(router.state.location.href).toBe("/?tab=comments"),
    );
    await waitFor(() => expect(rowTitles()).toEqual(["alpha 1", "alpha 3"]));
  });

  it("keeps the tab home named while a card is open beside it", async () => {
    const { router } = renderHome({
      url: "/?tab=specs",
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, [
        inboxItem("alpha", 1, { pending_spec_review: true }),
        inboxItem("alpha", 2),
      ]),
    });
    await openRow(router, "alpha 1");
    expect(
      within(inboxBar())
        .getByRole("button", { name: "Specs" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(rowTitles()).toEqual(["alpha 1"]);
  });

  it("draws a row with a question still open as the inbox has it", async () => {
    const asked = inboxItem("alpha", 2, { open_questions: 1 });
    const { router, client } = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, [
        rows[0],
        asked,
        rows[2],
      ] as InboxPage["items"]),
    });
    await openRow(router, "alpha 2");
    const read = { ...asked, unread: false, unread_comments: 0 };
    await act(async () => {
      client.setQueryData(
        ["inbox"],
        page({ alpha: 2 }, [rows[0], read, rows[2]] as InboxPage["items"]),
      );
    });
    expect(rowTitles()).toEqual(["alpha 2", "alpha 1", "alpha 3"]);
    const row = screen
      .getByRole("link", { name: "alpha 2" })
      .closest("li") as HTMLElement;
    expect(
      within(row).getByRole("link", { name: /unanswered question/ }),
    ).toBeTruthy();
  });
});

describe("the open card's kept row goes on updating with the inbox (T-930)", () => {
  const day = (n: number) =>
    `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;
  /**
   * The inbox as the server now has it, in the cache and on a refetch alike.
   * Query observers hear of a write a macrotask later, so the act waits one.
   */
  const serve = (
    { client, getInbox }: ReturnType<typeof renderHome>,
    next: InboxPage,
  ) =>
    act(async () => {
      getInbox.mockResolvedValue(next);
      client.setQueryData(["inbox"], next);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("lets another project's newer activity move past the row's project", async () => {
    const alpha = inboxItem("alpha", 1, { last_activity_at: day(3) });
    const beta = inboxItem("beta", 1, { last_activity_at: day(2) });
    const home = renderHome({
      projects: [project("alpha"), project("beta")],
      inbox: page({ alpha: 1, beta: 1 }, [alpha, beta]),
    });
    await openRow(home.router, "alpha 1");
    await serve(home, page({ beta: 1 }, [beta]));
    // Reading it moves nothing.
    expect(rowTitles()).toEqual(["alpha 1", "beta 1"]);
    await serve(
      home,
      page({ beta: 1 }, [{ ...beta, last_activity_at: day(4) }]),
    );
    expect(rowTitles()).toEqual(["beta 1", "alpha 1"]);
    expect(
      screen
        .getByRole("link", { name: "alpha 1" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("keeps the row in its place among its own project's rows when another project moves", async () => {
    const first = inboxItem("alpha", 1, { last_activity_at: day(5) });
    const beta = inboxItem("beta", 1, { last_activity_at: day(4) });
    const second = inboxItem("alpha", 2, { last_activity_at: day(3) });
    const home = renderHome({
      projects: [project("alpha"), project("beta")],
      inbox: page({ alpha: 2, beta: 1 }, [first, beta, second]),
    });
    await openRow(home.router, "alpha 2");
    await serve(home, page({ alpha: 1, beta: 1 }, [first, beta]));
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "beta 1"]);
    await serve(
      home,
      page({ alpha: 1, beta: 1 }, [
        { ...beta, last_activity_at: day(6) },
        first,
      ]),
    );
    expect(rowTitles()).toEqual(["beta 1", "alpha 1", "alpha 2"]);
  });

  it("keeps the row while another project's card has its database id", async () => {
    // Under dedicated placement every project numbers its own ids.
    const alpha = inboxItem("alpha", 1, { id: 7, last_activity_at: day(3) });
    const gamma = inboxItem("gamma", 1, { id: 7, last_activity_at: day(2) });
    const home = renderHome({
      projects: [project("alpha"), project("gamma")],
      inbox: page({ alpha: 1, gamma: 1 }, [alpha, gamma]),
    });
    await openRow(home.router, "alpha 1");
    await serve(home, page({ gamma: 1 }, [gamma]));
    expect(rowTitles()).toEqual(["alpha 1", "gamma 1"]);
  });

  it("heads the row's project as the inbox now names it", async () => {
    const first = inboxItem("alpha", 1, { last_activity_at: day(3) });
    const second = inboxItem("alpha", 2, { last_activity_at: day(2) });
    const home = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 2 }, [first, second]),
    });
    await openRow(home.router, "alpha 1");
    await serve(
      home,
      page({ alpha: 1 }, [
        { ...second, project: { ...second.project, name: "Renamed" } },
      ]),
    );
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2"]);
    const header = document.querySelector<HTMLAnchorElement>(
      '[data-pane-collection="inbox"] a[href="/projects/alpha"]',
    );
    // After the icon, whose glyph is the name's first letter.
    expect(header?.textContent).toMatch(/Renamed$/);
  });

  const SHIPPED = {
    id: 2,
    name: "Shipped",
    category: "open",
    color: "#00aa00",
    position: 2,
    is_default: false,
    remind_once: false,
  } as const;

  /** The card page's read of an inbox row's card. */
  function cardOf(item: InboxPage["items"][number]): Issue {
    const {
      project: _project,
      last_activity_at: _at,
      pending_spec_review: _pending,
      mentions_you: _mentions,
      ...fields
    } = item;
    return { ...fields, body: "" };
  }

  /** The middle column's row for a card, by its title. */
  const rowOf = (title: string) =>
    screen.getByRole("link", { name: title }).closest("li") as HTMLElement;

  it("draws the row as the card beside it now is", async () => {
    const asked = inboxItem("alpha", 2, {
      open_questions: 1,
      pending_spec_review: true,
      spec_version: 1,
      spec_review_status: "unreviewed",
    });
    const rows = [inboxItem("alpha", 1), asked, inboxItem("alpha", 3)];
    let card = cardOf(asked);
    vi.spyOn(api, "getIssue").mockImplementation(async () => card);
    const home = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(home.router, "alpha 2");
    // On the card beside the inbox: the question answered, the spec approved
    // and the status moved on, which takes the card out of the inbox.
    card = {
      ...card,
      open_questions: 0,
      spec_review_status: "approved",
      status: SHIPPED,
      updated_at: "2026-01-03T00:00:00Z",
    };
    home.client.setQueryData(["issue", "alpha", 2], card);
    await serve(
      home,
      page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
    );
    // Answered and approved, and still where it stood among what waits.
    expect(rowTitles()).toEqual(["alpha 2", "alpha 1", "alpha 3"]);
    const row = rowOf("alpha 2");
    expect(row.hasAttribute("data-current")).toBe(true);
    expect(within(row).queryByRole("link", { name: /question/ })).toBeNull();
    expect(within(row).queryByRole("link", { name: /spec/ })).toBeNull();
    expect(row.textContent).toContain("Shipped");
    expect(row.textContent).not.toContain("Todo");
  });

  it("draws the row as the inbox had it while the card beside it is an older read", async () => {
    const opened = inboxItem("alpha", 2, {
      updated_at: "2026-01-02T00:00:00Z",
    });
    const rows = [inboxItem("alpha", 1), opened, inboxItem("alpha", 3)];
    // The card page shows what it cached on an earlier visit, and its refetch
    // has not landed.
    vi.spyOn(api, "getIssue").mockReturnValue(new Promise(() => {}));
    const home = renderHome({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    home.client.setQueryData(["issue", "alpha", 2], {
      ...cardOf(opened),
      status: SHIPPED,
      updated_at: "2026-01-01T00:00:00Z",
    });
    await openRow(home.router, "alpha 2");
    await serve(
      home,
      page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
    );
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3"]);
    expect(rowOf("alpha 2").textContent).toContain("Todo");
    expect(rowOf("alpha 2").textContent).not.toContain("Shipped");
  });
});

describe("what waits on the reader comes first in each project (T-1193)", () => {
  const day = (n: number) =>
    `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;
  const asked = { open_questions: 1 };
  const pushed = {
    pending_spec_review: true,
    spec_version: 1,
    spec_review_status: "unreviewed",
  } as const;
  const at = (n: number) => ({ last_activity_at: day(n) });
  const all = {
    news9: inboxItem("alpha", 9, at(9)),
    beta: inboxItem("beta", 1, { ...at(8), ...asked }),
    asked7: inboxItem("alpha", 7, { ...at(7), ...asked }),
    news6: inboxItem("alpha", 6, at(6)),
    spec5: inboxItem("alpha", 5, { ...at(5), ...pushed }),
    asked4: inboxItem("alpha", 4, { ...at(4), ...asked }),
  };
  const counts = { alpha: 5, beta: 1 };
  const serve = (
    { client, getInbox }: ReturnType<typeof renderHome>,
    items: InboxPage["items"],
  ) =>
    act(async () => {
      const next = page(counts, items);
      getInbox.mockResolvedValue(next);
      client.setQueryData(["inbox"], next);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const home = () =>
    renderHome({
      projects: [project("alpha"), project("beta")],
      inbox: page(counts, Object.values(all)),
    });

  it("newest first on either side of the line, and the projects as they were", async () => {
    home();
    await screen.findByRole("link", { name: "alpha 9" });
    expect(rowTitles()).toEqual([
      "alpha 7",
      "alpha 5",
      "alpha 4",
      "alpha 9",
      "alpha 6",
      "beta 1",
    ]);
  });

  it("leaves the open card's row where it stood once it is dealt with", async () => {
    const here = home();
    await openRow(here.router, "alpha 5");
    const stood = rowTitles();
    // Reviewed: the inbox has it no longer.
    const { spec5, ...rest } = all;
    await serve(here, Object.values(rest));
    expect(rowTitles()).toEqual(stood);
    // Or has it still, for what was said since, and as the newest of all.
    const said = { ...spec5, pending_spec_review: false, ...at(10) };
    await serve(here, [said, ...Object.values(rest)]);
    expect(rowTitles()).toEqual(stood);
    // The next one opened, it goes where it belongs.
    await openRow(here.router, "alpha 7");
    await waitFor(() =>
      expect(rowTitles()).toEqual([
        "alpha 7",
        "alpha 4",
        "alpha 5",
        "alpha 9",
        "alpha 6",
        "beta 1",
      ]),
    );
  });
});

describe("the open card's kept row leaves with its card (T-994)", () => {
  const rows = [
    inboxItem("alpha", 1),
    inboxItem("alpha", 2),
    inboxItem("alpha", 3),
  ];
  const beta = inboxItem("beta", 1);
  const WITH_BETA = {
    inbox: page({ alpha: 3, beta: 1 }, [...rows, beta]),
    read: page({ alpha: 2, beta: 1 }, [
      rows[0],
      rows[2],
      beta,
    ] as InboxPage["items"]),
  };

  /**
   * The inbox as the server now has it, in the cache and on a refetch alike.
   * Query observers hear of a write a macrotask later, so the act waits one.
   */
  const serve = (
    { client, getInbox }: ReturnType<typeof renderHome>,
    next: InboxPage,
  ) =>
    act(async () => {
      getInbox.mockResolvedValue(next);
      client.setQueryData(["inbox"], next);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  /** Alpha 2 opened from home, once reading it has taken its row out. */
  async function opened(
    width: number,
    {
      inbox = page({ alpha: 3 }, rows),
      read = page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
    } = {},
  ) {
    const home = renderHome({
      width,
      projects: [project("alpha"), project("beta")],
      inbox,
    });
    await openRow(home.router, "alpha 2");
    await serve(home, read);
    return home;
  }

  it.each([
    ["by the left column's Inbox", 1800, "sidebar"],
    ["by Back", 1800, "back"],
    ["by Back from a card alone", 1440, "back"],
  ] as const)(
    "lets the row go once the card is closed %s",
    async (_what, width, how) => {
      const { router } = await opened(width);
      expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3"]);
      if (how === "sidebar") {
        fireEvent.click(
          within(homeNav()).getByRole("link", { name: /^Inbox/ }),
        );
      } else {
        act(() => router.history.back());
      }
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      await waitFor(() => expect(rowTitles()).toEqual(["alpha 1", "alpha 3"]));
    },
  );

  const cardPath = /^\/projects\/alpha\/issues\/2$/;

  /** The sweep answered, and the inbox the refetch after it reads. */
  function sweep(home: ReturnType<typeof renderHome>, after: InboxPage) {
    home.getInbox.mockResolvedValue(after);
    return vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "u" });
  }

  it("lets the row go with its project's Mark read", async () => {
    const home = await opened(1800, WITH_BETA);
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3", "beta 1"]);
    const mark = sweep(home, page({ beta: 1 }, [beta]));
    fireEvent.click(screen.getByRole("button", { name: "Mark alpha as read" }));
    // Not ahead of its neighbours: they go with the sweep's own write, which
    // comes after the click.
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3", "beta 1"]);
    await waitFor(() =>
      expect(mark).toHaveBeenCalledWith({ projects: ["alpha"] }),
    );
    await waitFor(() => expect(rowTitles()).toEqual(["beta 1"]));
    expect(home.router.state.location.pathname).toMatch(cardPath);
  });

  it("lets the row go with the inbox's Mark read when it is all its project has left, which has nothing to mark (T-1140)", async () => {
    // The sweep then clears nothing the list still has of that project.
    const home = await opened(1800, {
      inbox: page({ alpha: 1, beta: 1 }, [rows[1], beta] as InboxPage["items"]),
      read: page({ beta: 1 }, [beta]),
    });
    expect(rowTitles()).toEqual(["alpha 2", "beta 1"]);
    expect(
      screen.queryByRole("button", { name: "Mark alpha as read" }),
    ).toBeNull();
    const mark = sweep(home, page({}, []));
    fireEvent.click(
      screen.getByRole("button", { name: "Mark all read in the inbox" }),
    );
    await waitFor(() => expect(mark).toHaveBeenCalledWith({}));
    await waitFor(() => expect(rowTitles()).toEqual([]));
    expect(home.router.state.location.pathname).toMatch(cardPath);
  });

  it("keeps the row through another project's Mark read", async () => {
    const home = await opened(1800, WITH_BETA);
    const mark = sweep(
      home,
      page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark beta as read" }));
    await waitFor(() =>
      expect(mark).toHaveBeenCalledWith({ projects: ["beta"] }),
    );
    await waitFor(() =>
      expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3"]),
    );
    expect(
      screen
        .getByRole("link", { name: "alpha 2" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("lets the row go with the inbox's Mark all read", async () => {
    const home = await opened(1800, WITH_BETA);
    const mark = sweep(home, page({}, []));
    fireEvent.click(
      within(inboxBar()).getByRole("button", {
        name: "Mark all read in the inbox",
      }),
    );
    await waitFor(() => expect(mark).toHaveBeenCalledWith({}));
    await screen.findByText(/Inbox all dug out/);
    expect(rowTitles()).toEqual([]);
    expect(home.router.state.location.pathname).toMatch(cardPath);
  });

  it("leaves a row the inbox still has to the inbox", async () => {
    const asked = inboxItem("alpha", 2, { open_questions: 1 });
    const read = { ...asked, unread: false, unread_comments: 0 };
    const home = await opened(1800, {
      inbox: page({ alpha: 3, beta: 1 }, [rows[0], asked, rows[2], beta]),
      read: page({ alpha: 3, beta: 1 }, [rows[0], read, rows[2], beta]),
    });
    const mark = sweep(home, page({ alpha: 1, beta: 1 }, [read, beta]));
    fireEvent.click(screen.getByRole("button", { name: "Mark alpha as read" }));
    await waitFor(() =>
      expect(mark).toHaveBeenCalledWith({ projects: ["alpha"] }),
    );
    await waitFor(() => expect(rowTitles()).toEqual(["alpha 2", "beta 1"]));
    const link = screen.getByRole("link", { name: "alpha 2" });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(
      within(link.closest("li") as HTMLElement).getByRole("link", {
        name: /unanswered question/,
      }),
    ).toBeTruthy();
  });
});

describe("the inbox's rows beside an open card add to the history (T-995)", () => {
  const rows = [
    inboxItem("alpha", 1),
    inboxItem("alpha", 2),
    inboxItem("alpha", 3),
  ];

  /** Alpha 1 opened from home, then alpha 3 from the inbox beside it. */
  async function both(width: number) {
    const home = renderHome({
      width,
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }, rows),
    });
    await openRow(home.router, "alpha 1");
    fireEvent.click(await screen.findByRole("link", { name: "alpha 3" }));
    await waitFor(() =>
      expect(home.router.state.location.pathname).toBe(
        "/projects/alpha/issues/3",
      ),
    );
    return home;
  }

  it.each([1800, 1600])(
    "goes Back to the card before, beside the inbox, at %i",
    async (width) => {
      const { router } = await both(width);
      expect(router.history.location.state.__TSR_index).toBe(2);

      act(() => router.history.back());
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/projects/alpha/issues/1"),
      );
      expect((router.state.location.search as { from?: string }).from).toBe(
        "inbox",
      );
      expect(rowTitles()).toContain("alpha 1");

      act(() => router.history.back());
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    },
  );

  it("lets the row kept for the card left go on the way Back", async () => {
    const home = await both(1800);
    const read = page({ alpha: 2 }, [rows[0], rows[1]] as InboxPage["items"]);
    await act(async () => {
      home.getInbox.mockResolvedValue(read);
      home.client.setQueryData(["inbox"], read);
      // Query observers hear of a write a macrotask later.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(rowTitles()).toEqual(["alpha 1", "alpha 2", "alpha 3"]);

    act(() => home.router.history.back());
    await waitFor(() =>
      expect(home.router.state.location.pathname).toBe(
        "/projects/alpha/issues/1",
      ),
    );
    await waitFor(() => expect(rowTitles()).toEqual(["alpha 1", "alpha 2"]));
  });
});

describe("a kept row in a status that reminds once (T-1001)", () => {
  const backlog = {
    id: 2,
    name: "Backlog",
    category: "open" as const,
    color: "#9ca3af",
    position: 0,
    is_default: false,
    remind_once: true,
  };

  it("draws the read spec quiet while the card is open, and goes with it", async () => {
    const waiting = inboxItem("alpha", 2, {
      status: backlog,
      unread_comments: 0,
      pending_spec_review: true,
      spec_version: 1,
      spec_review_status: "unreviewed",
    });
    const rows = [inboxItem("alpha", 1), waiting, inboxItem("alpha", 3)];
    const home = renderHome({
      width: 1800,
      projects: [project("alpha"), project("beta")],
      inbox: page({ alpha: 3 }, rows),
    });
    const specOf = () =>
      within(
        screen
          .getByRole("link", { name: "alpha 2" })
          .closest("li") as HTMLElement,
      ).getByRole("link", { name: "spec" });
    expect(
      partOf(await screen.findByRole("link", { name: "spec" }), "badge").intent,
    ).toBe("warning");

    await openRow(home.router, "alpha 2");
    // Reading the card took it out of the server's inbox: the spec has
    // reminded, and nothing else held the row.
    const read = page({ alpha: 2 }, [rows[0], rows[2]] as InboxPage["items"]);
    await act(async () => {
      home.getInbox.mockResolvedValue(read);
      home.client.setQueryData(["inbox"], read);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(rowTitles()).toEqual(["alpha 2", "alpha 1", "alpha 3"]);
    expect(partOf(specOf(), "badge").variant).toBe("secondary");
    expect(partOf(specOf(), "badge").intent).toBeUndefined();

    act(() => home.router.history.back());
    await waitFor(() => expect(home.router.state.location.pathname).toBe("/"));
    await waitFor(() => expect(rowTitles()).toEqual(["alpha 1", "alpha 3"]));
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/**
 * The three places an unread count is drawn, side by side: the header's
 * Inbox button, a project page's switcher, and home's left column, over the
 * inbox they are all summed from (T-202, T-444). The switcher lives on
 * project pages and home's columns on home, so they share a shim route here.
 */
function renderBadges({
  projects,
  inbox,
  getInbox,
}: {
  projects: Project[];
  inbox: InboxPage;
  getInbox: () => Promise<InboxPage>;
}) {
  const client = testQueryClient();
  client.setQueryData(["me"], me);
  client.setQueryData(["projects"], projects);
  client.setQueryData(["inbox"], inbox);
  client.setQueryDefaults(["inbox"], { staleTime: Number.POSITIVE_INFINITY });
  client.setQueryData(["mutes"], { issues: [], projects: [] });
  client.setQueryDefaults(["mutes"], { staleTime: Number.POSITIVE_INFINITY });
  vi.spyOn(api, "me").mockResolvedValue(me);
  vi.spyOn(api, "listProjects").mockResolvedValue(projects);
  vi.spyOn(api, "projectWatchers").mockResolvedValue(NO_WATCHERS);
  vi.spyOn(api, "getReferenceDirectory").mockResolvedValue({
    entries: [],
    contested: [],
  });
  const inboxSpy = vi.spyOn(api, "getInbox").mockImplementation(getInbox);
  const rootRoute = createRootRoute();
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <TooltipProvider>
        <nav aria-label="Header">
          <InboxButton />
          <ProjectSwitcher slug="alpha" />
        </nav>
        <HomeSidebar />
        <InboxPanel />
      </TooltipProvider>
    ),
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, projectRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, inboxSpy };
}

/** The header's total, the switcher's rows and home's rows, all at once. */
function expectCounts(alpha: number, beta = 0) {
  const total = alpha + beta;
  const header = screen.getByRole("navigation", { name: "Header" });
  const navbar = within(header).getByRole("link", {
    name: total > 0 ? `Inbox — ${total} unread` : "Inbox",
  });
  expect(navbar.querySelector("span[aria-hidden]")?.textContent).toBe(
    total > 0 ? String(total) : undefined,
  );
  for (const [slug, count] of [
    ["alpha", alpha],
    ["beta", beta],
  ] as const) {
    const option = screen.getByRole("option", {
      name: count > 0 ? `${slug} — ${count} unread` : `${slug} ${slug}`,
    });
    expect(
      option.querySelector('[data-slot="project-spelling"] + span[aria-hidden]')
        ?.textContent,
    ).toBe(count > 0 ? String(count) : undefined);
    expect(
      projectLink(slug)?.querySelector('[data-slot="badge"]')?.textContent,
    ).toBe(count > 0 ? String(count) : undefined);
  }
}

describe("Mark all read across every count (T-444, T-904)", () => {
  it("clears all three before the sweep responds, and takes the server's counts after", async () => {
    const sweep = deferred<{ undo: string }>();
    const refresh = deferred<InboxPage>();
    const mark = vi.spyOn(api, "markAllRead").mockReturnValue(sweep.promise);
    const { client, inboxSpy } = renderBadges({
      projects: [project("alpha"), project("beta")],
      inbox: page(
        { alpha: 3 },
        [1, 2, 3].map((number) => inboxItem("alpha", number)),
      ),
      getInbox: () => refresh.promise,
    });
    await screen.findByText("alpha 3");
    fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
    await screen.findByRole("option", { name: "alpha — 3 unread" });
    expectCounts(3);
    fireEvent.click(
      screen.getByRole("button", { name: "Mark all read in the inbox" }),
    );

    // The rows and the counts apart: reverting only the count patch must
    // leave an empty inbox here and still fail.
    await screen.findByText(/Inbox all dug out/);
    expect(client.getQueryData<InboxPage>(["inbox"])?.items).toEqual([]);
    await waitFor(() => expectCounts(0));
    expect(mark).toHaveBeenCalledWith({});
    expect(inboxSpy).not.toHaveBeenCalled();

    await act(async () => sweep.resolve({ undo: "tok" }));
    await waitFor(() => expect(inboxSpy).toHaveBeenCalledTimes(1));
    // The success alone must not bring the old counts back while its
    // refetch is still on the way.
    expectCounts(0);

    await act(async () =>
      refresh.resolve(
        page({ alpha: 2, beta: 1 }, [
          inboxItem("alpha", 4),
          inboxItem("alpha", 5),
          inboxItem("beta", 6),
        ]),
      ),
    );
    await screen.findByText("beta 6");
    await waitFor(() => expectCounts(2, 1));
  });

  it("puts the rows and every count back when the sweep fails", async () => {
    const sweep = deferred<{ undo: string }>();
    const refresh = deferred<InboxPage>();
    vi.spyOn(api, "markAllRead").mockReturnValue(sweep.promise);
    const original = page({ alpha: 3, beta: 1 }, [
      ...[1, 2, 3].map((number) => inboxItem("alpha", number)),
      inboxItem("beta", 4),
    ]);
    const { client, inboxSpy } = renderBadges({
      projects: [project("alpha"), project("beta")],
      inbox: original,
      getInbox: () => refresh.promise,
    });
    await screen.findByText("alpha 3");
    fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
    await screen.findByRole("option", { name: "alpha — 3 unread" });
    expectCounts(3, 1);
    fireEvent.click(screen.getByRole("button", { name: "Mark alpha as read" }));
    await waitFor(() => expectCounts(0, 1));
    expect(screen.queryByText("alpha 1")).toBeNull();
    expect(screen.getByText("beta 4")).toBeTruthy();

    await act(async () => sweep.reject(new Error("read failed")));
    await waitFor(() => expect(inboxSpy).toHaveBeenCalledTimes(1));
    // The refetch is still held, so this recovery is the rollback.
    await waitFor(() => expectCounts(3, 1));
    expect(screen.getByText("alpha 1")).toBeTruthy();
    expect(client.getQueryData(["inbox"])).toEqual(original);
    await act(async () => refresh.resolve(original));
  });
});
