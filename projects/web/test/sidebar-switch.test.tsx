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
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { InboxPage, Project } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { HomeSidebar } from "../src/components/home/home-sidebar.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * The sidebar's project rows land where the header's switcher does
 * (T-973): on the same kind of page in that project. The routes are the
 * app's paths with every page stubbed to nothing, under `/authed` so their
 * ids are the app's.
 */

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

const project = (id: number, slug: string): Project => ({
  id,
  slug,
  name: slug,
  description: "",
  created_at: "2026-01-01T00:00:00Z",
});

const PROJECTS = [project(1, "alpha"), project(2, "beta")];
const NO_INBOX: InboxPage = { items: [], truncated: false, unread_counts: {} };

function renderAt(url: string) {
  const client = testQueryClient();
  client.setQueryData(["me"], me);
  client.setQueryData(["projects"], PROJECTS);
  client.setQueryData(["inbox"], NO_INBOX);
  client.setQueryData(["mutes"], { issues: [], projects: [] });
  vi.spyOn(api, "me").mockResolvedValue(me);
  vi.spyOn(api, "listProjects").mockResolvedValue(PROJECTS);
  vi.spyOn(api, "getInbox").mockResolvedValue(NO_INBOX);
  vi.spyOn(api, "getMutes").mockResolvedValue({
    issues: [],
    projects: [],
  } as never);
  vi.spyOn(api, "projectWatchers").mockResolvedValue({
    project: [],
    issues: {},
  });
  vi.spyOn(api, "getReferenceDirectory").mockResolvedValue({
    entries: [],
    contested: [],
  });

  const rootRoute = createRootRoute({
    component: () => (
      <TooltipProvider>
        <HomeSidebar />
        <Outlet />
      </TooltipProvider>
    ),
  });
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: Outlet,
  });
  const child = (parent: AnyRoute, path: string, keepsSearch = false) =>
    createRoute({
      getParentRoute: () => parent,
      path,
      ...(keepsSearch ? { validateSearch: (s: object) => s } : {}),
    });
  const projectRoute = child(authedRoute, "/projects/$slug");
  const settingsRoute = child(projectRoute, "settings");
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        child(authedRoute, "/"),
        child(authedRoute, "/inbox/muted"),
        child(authedRoute, "/settings"),
        child(authedRoute, "/projects", true),
        projectRoute.addChildren([
          child(projectRoute, "/", true),
          child(projectRoute, "board"),
          child(projectRoute, "insights", true),
          child(projectRoute, "search", true),
          child(projectRoute, "issues/new", true),
          child(projectRoute, "issues/$number", true),
          settingsRoute.addChildren([
            child(settingsRoute, "/"),
            child(settingsRoute, "labels"),
          ]),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** A project's row in the sidebar, once the projects have loaded. */
async function rowOf(slug: string): Promise<HTMLAnchorElement> {
  const nav = await screen.findByRole("navigation", { name: "Home" });
  return waitFor(() => {
    // By the name it draws: the icon and the REF beside it are text too.
    const row = [...nav.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) => link.querySelector("span.truncate")?.textContent === slug,
    );
    if (row === undefined) throw new Error(`no row for ${slug}`);
    return row;
  });
}

/** An address, its params as a map so their order does not matter. */
function destination(href: string | null) {
  const url = new URL(href ?? "", "http://todou.example");
  return { path: url.pathname, search: Object.fromEntries(url.searchParams) };
}

describe("the place the screen is at (T-1085)", () => {
  it.each([
    ["/projects/alpha/issues/1", "alpha"],
    ["/projects/alpha/issues/1?from=list", "alpha"],
    ["/projects/alpha/issues/1?from=board", "alpha"],
    ["/projects/alpha/issues/1?from=inbox", "Inbox"],
  ])("on the card at %s is %s", async (url, place) => {
    renderAt(url);
    await rowOf("alpha");
    const nav = screen.getByRole("navigation", { name: "Home" });
    const marked = [...nav.querySelectorAll("a[aria-current]")].map(
      (link) => link.querySelector("span.truncate")?.textContent,
    );
    expect(marked).toEqual([place]);
  });
});

describe("the sidebar's project rows keep the page (T-973)", () => {
  it.each([
    ["/projects/alpha/board", "/projects/beta/board", {}],
    [
      "/projects/alpha/insights?range=90d",
      "/projects/beta/insights",
      { range: "90d" },
    ],
    ["/projects/alpha/settings/labels", "/projects/beta/settings/labels", {}],
    [
      "/projects/alpha/issues/new?quote_issue=5",
      "/projects/beta/issues/new",
      { quote_issue: "5", quote_project: "alpha" },
    ],
    [
      "/projects/alpha/search?q=foo&status=3",
      "/projects/beta/search",
      { q: "foo" },
    ],
    ["/projects/alpha/issues/7?from=board", "/projects/beta", {}],
    ["/", "/projects/beta", {}],
  ])("from %s, beta's row goes to %s", async (at, path, search) => {
    renderAt(at);
    const beta = await rowOf("beta");
    expect(destination(beta.getAttribute("href"))).toEqual({ path, search });
  });

  it("points the current project's row at the page on screen, and marks it", async () => {
    renderAt("/projects/alpha/board");
    const alpha = await rowOf("alpha");
    expect(alpha.getAttribute("href")).toBe("/projects/alpha/board");
    expect(alpha.getAttribute("aria-current")).toBe("page");
    expect((await rowOf("beta")).hasAttribute("aria-current")).toBe(false);
  });

  it("goes where the row points on a click", async () => {
    const router = renderAt("/projects/alpha/search?q=foo&status=3");
    fireEvent.click(await rowOf("beta"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta/search"),
    );
    expect(router.state.location.search).toEqual({ q: "foo" });
  });
});
