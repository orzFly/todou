import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { Me, Member, Project, Status } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { router as appRouter } from "../src/router.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * One route, two projects (T-973): moving from alpha's copy of a page to
 * beta's changes only the slug, and the page has to start over from beta
 * rather than keep what it seeded from alpha. Mounted on the app's own route
 * table, so the key the router hands the page is the real one.
 */

const ME: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-01T00:00:00.000Z",
};

const STATUSES: Status[] = [
  {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 1,
    is_default: true,
    remind_once: false,
  },
];

const MEMBERS: Member[] = [
  {
    user: {
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "admin",
    created_at: "2026-08-01T00:00:00.000Z",
  },
];

const project = (id: number, slug: string): Project => ({
  id,
  slug,
  name: slug,
  description: "",
  created_at: "2026-08-01T00:00:00.000Z",
  former_slugs: [],
  viewer_role: "admin",
});

const PROJECTS = [project(1, "alpha"), project(2, "beta")];

function renderAt(url: string) {
  // Anything not seeded below is a server this test does not have.
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { error: { code: "not_found", message: "no such fixture" } },
      { status: 404 },
    ),
  );
  const client = testQueryClient();
  client.setQueryData(meQuery.queryKey, ME);
  client.setQueryData(["projects"], PROJECTS);
  for (const p of PROJECTS) {
    client.setQueryData(projectQuery(p.slug).queryKey, p);
    client.setQueryData(statusesQuery(p.slug).queryKey, STATUSES);
    client.setQueryData(labelsQuery(p.slug).queryKey, []);
    client.setQueryData(membersQuery(p.slug).queryKey, MEMBERS);
  }
  vi.spyOn(api, "me").mockResolvedValue(ME);
  vi.spyOn(api, "listProjects").mockResolvedValue(PROJECTS);
  vi.spyOn(api, "getProject").mockImplementation(
    async (slug) => PROJECTS.find((p) => p.slug === slug) as Project,
  );
  const router = createRouter({
    routeTree: appRouter.routeTree,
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
  vi.unstubAllGlobals();
});

describe("moving to another project's copy of the same page (T-973)", () => {
  it("starts project Settings over from the other project", async () => {
    const router = renderAt("/projects/alpha/settings");
    const alphaSlug = await screen.findByRole("textbox", { name: "Slug" });
    expect((alphaSlug as HTMLInputElement).value).toBe("alpha");

    await act(() =>
      router.navigate({
        to: "/projects/$slug/settings",
        params: { slug: "beta" },
      }),
    );

    await waitFor(() =>
      expect(
        (screen.getByRole("textbox", { name: "Slug" }) as HTMLInputElement)
          .value,
      ).toBe("beta"),
    );
    expect(alphaSlug.isConnected).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("starts New issue over from the other project", async () => {
    const router = renderAt("/projects/alpha/issues/new");
    const alphaTitle = await screen.findByRole("textbox", { name: "Title" });

    await act(() =>
      router.navigate({
        to: "/projects/$slug/issues/new",
        params: { slug: "beta" },
      }),
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/beta/issues/new"),
    );
    const betaTitle = await screen.findByRole("textbox", { name: "Title" });
    expect(betaTitle).not.toBe(alphaTitle);
    expect(alphaTitle.isConnected).toBe(false);
  });
});
