import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import type { InboxPage, Project, ProjectWatchers } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { AllProjectsPage } from "../src/pages/projects.tsx";
import { testQueryClient } from "./render.tsx";
import { CLAUDE, watcher } from "./watcher-fixtures.ts";

/**
 * All projects' unread counts and online dots (T-936): read from the inbox
 * and from each project's watchers, as the sidebar reads them.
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

function project(slug: string, description = ""): Project {
  return {
    id: ["alpha", "beta", "quiet"].indexOf(slug) + 1,
    slug,
    name: slug,
    description,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function page(unread_counts: Record<string, number>): InboxPage {
  return { items: [], truncated: false, unread_counts };
}

const NO_WATCHERS: ProjectWatchers = { project: [], issues: {} };

function renderProjects({
  projects,
  inbox,
  getInbox,
  watchers = {},
}: {
  projects: Project[];
  inbox?: InboxPage;
  getInbox?: () => Promise<InboxPage>;
  watchers?: Record<string, ProjectWatchers>;
}) {
  const client = testQueryClient();
  client.setQueryData(["me"], me);
  client.setQueryData(["projects"], projects);
  vi.spyOn(api, "me").mockResolvedValue(me);
  vi.spyOn(api, "listProjects").mockResolvedValue(projects);
  vi.spyOn(api, "projectWatchers").mockImplementation(async (slug) =>
    structuredClone(watchers[slug] ?? NO_WATCHERS),
  );
  if (inbox) {
    client.setQueryData(["inbox"], inbox);
    client.setQueryDefaults(["inbox"], { staleTime: Infinity });
  }
  const inboxSpy = vi
    .spyOn(api, "getInbox")
    .mockImplementation(getInbox ?? (() => new Promise<InboxPage>(() => {})));
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectsRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects",
    component: AllProjectsPage,
    validateSearch: (): { new?: boolean } => ({}),
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectsRoute, projectRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, client, inboxSpy };
}

function linkOf(container: HTMLElement, slug: string): HTMLAnchorElement {
  const link = container.querySelector<HTMLAnchorElement>(
    `[data-slot="card-title"] a[href="/projects/${slug}"]`,
  );
  if (!link) throw new Error(`missing project card: ${slug}`);
  return link;
}

function cardOf(container: HTMLElement, slug: string): HTMLElement {
  return linkOf(container, slug).closest('[data-slot="card"]') as HTMLElement;
}

const actionOf = (card: HTMLElement) =>
  card.querySelector('[data-slot="card-header"] [data-slot="card-action"]');

const dotOf = (card: HTMLElement) => card.querySelector("[data-online-dot]");

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("All projects' unread counts (T-382, T-936)", () => {
  it("puts a positive count in the card's header, said after the name, and nothing on a quiet card", async () => {
    const { container } = renderProjects({
      projects: [
        project("alpha", "Alpha description"),
        project("beta"),
        project("quiet"),
      ],
      inbox: page({ alpha: 2, beta: 1 }),
    });
    await waitFor(() =>
      expect(actionOf(cardOf(container, "alpha"))).not.toBeNull(),
    );
    const alpha = cardOf(container, "alpha");
    expect(
      actionOf(alpha)?.querySelector("span[aria-hidden]")?.textContent,
    ).toBe("2");
    expect(actionOf(alpha)?.querySelector(".sr-only")?.textContent).toBe(
      "2 unread",
    );
    expect(
      actionOf(cardOf(container, "beta"))?.querySelector("span[aria-hidden]")
        ?.textContent,
    ).toBe("1");
    expect(actionOf(cardOf(container, "quiet"))).toBeNull();
    // The link carries the name; the description is the card's.
    const link = linkOf(container, "alpha");
    expect(screen.getByRole("link", { name: "alpha" })).toBe(link);
    expect(alpha.textContent).toContain("Alpha description");
    expect(link.textContent).not.toContain("Alpha description");
  });

  it("keeps the cards and their links without counts while the inbox is out, or failed", async () => {
    const loading = renderProjects({ projects: [project("alpha")] });
    await waitFor(() =>
      expect(cardOf(loading.container, "alpha")).toBeTruthy(),
    );
    expect(actionOf(cardOf(loading.container, "alpha"))).toBeNull();
    loading.unmount();

    const failed = renderProjects({
      projects: [project("alpha")],
      getInbox: () => Promise.reject(new Error("inbox unavailable")),
    });
    await waitFor(() =>
      expect(failed.client.getQueryState(["inbox"])?.status).toBe("error"),
    );
    expect(linkOf(failed.container, "alpha").getAttribute("href")).toBe(
      "/projects/alpha",
    );
    expect(actionOf(cardOf(failed.container, "alpha"))).toBeNull();
  });

  it("follows the inbox cache without fetching it again", async () => {
    const { container, client, inboxSpy } = renderProjects({
      projects: [project("alpha")],
      inbox: page({ alpha: 1 }),
    });
    await waitFor(() =>
      expect(actionOf(cardOf(container, "alpha"))).not.toBeNull(),
    );
    const card = cardOf(container, "alpha");
    client.setQueryData(["inbox"], page({ alpha: 5 }));
    // React Query hands the new data to the page's observer on a timer
    // (`notifyManager`'s `setTimeout(0)`), which `act` does not wait for.
    await waitFor(() =>
      expect(
        actionOf(card)?.querySelector("span[aria-hidden]")?.textContent,
      ).toBe("5"),
    );
    expect(cardOf(container, "alpha")).toBe(card);
    expect(inboxSpy).not.toHaveBeenCalled();
  });
});

describe("All projects' online dot (T-936)", () => {
  it("lights a project an agent watches, at the project or at one of its cards, and never one watching everything", async () => {
    const { container } = renderProjects({
      projects: [project("alpha"), project("beta"), project("quiet")],
      inbox: page({}),
      watchers: {
        alpha: { project: [watcher(CLAUDE, { scope: "project" })], issues: {} },
        beta: { project: [], issues: { "7": [watcher(CLAUDE)] } },
        quiet: {
          project: [watcher(CLAUDE, { scope: "all_projects" })],
          issues: {},
        },
      },
    });
    await waitFor(() =>
      expect(dotOf(cardOf(container, "alpha"))).not.toBeNull(),
    );
    await waitFor(() =>
      expect(dotOf(cardOf(container, "beta"))).not.toBeNull(),
    );
    expect(dotOf(cardOf(container, "quiet"))).toBeNull();
    // Beside the name, outside the link and out of its name.
    const alpha = cardOf(container, "alpha");
    expect(linkOf(container, "alpha").contains(dotOf(alpha))).toBe(false);
    expect(dotOf(alpha)?.getAttribute("aria-hidden")).toBe("true");
  });

  it("nests no control inside a card's link", async () => {
    const { container } = renderProjects({
      projects: [project("alpha")],
      inbox: page({ alpha: 3 }),
    });
    await waitFor(() =>
      expect(actionOf(cardOf(container, "alpha"))).not.toBeNull(),
    );
    expect(container.querySelector("a a, a button")).toBeNull();
  });
});
