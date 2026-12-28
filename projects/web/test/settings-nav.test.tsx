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
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type AuthMode, MEMBER_ROLES } from "@todou/shared";
import { afterEach, describe, expect, it } from "vitest";
import { authModeQuery } from "../src/api/queries.ts";
import { projectSettings } from "../src/components/settings-categories.ts";
import { AdminLayout } from "../src/pages/admin-layout.tsx";
import { ProjectSettingsLayout } from "../src/pages/project-settings.tsx";
import { UserSettingsLayout } from "../src/pages/user-settings-layout.tsx";
import { testQueryClient } from "./render.tsx";

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const USER = [
  ["Profile", "/settings/profile"],
  ["Appearance", "/settings/appearance"],
  ["Inbox", "/settings/inbox"],
  ["Macros", "/settings/macros"],
  ["Agents", "/settings/agents"],
  ["Personal tokens", "/settings/tokens"],
] as const;

const PROJECT = [
  ["General", "/projects/p/settings"],
  ["Members", "/projects/p/settings/members"],
  ["Statuses", "/projects/p/settings/statuses"],
  ["Labels", "/projects/p/settings/labels"],
  ["Macros", "/projects/p/settings/macros"],
  ["References", "/projects/p/settings/references"],
] as const;

const ADMIN = [
  ["Projects", "/admin/projects"],
  ["Users", "/admin/users"],
  ["Branding", "/admin/branding"],
] as const;

/**
 * The layouts at the real paths, with every category's page stubbed to one
 * field: what is under test is the nav, which only reads the URL, and that a
 * page stays as it is around it.
 * `/authed` mirrors the app's id prefix, which the project layout's
 * `useParams({ from })` names.
 */
function renderAt(url: string, authMode: AuthMode = { mode: "single" }) {
  const client = testQueryClient();
  client.setQueryData(authModeQuery.queryKey, authMode);
  const rootRoute = createRootRoute();
  const authed = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: Outlet,
  });
  const child = (parent: AnyRoute, path: string, extra: object = {}) =>
    createRoute({
      getParentRoute: () => parent,
      path,
      component: () => <input aria-label="field" />,
      ...extra,
    });
  const user = createRoute({
    getParentRoute: () => authed,
    path: "/settings",
    component: UserSettingsLayout,
  });
  const project = createRoute({
    getParentRoute: () => authed,
    path: "/projects/$slug",
    component: Outlet,
  });
  const projectSettings = createRoute({
    getParentRoute: () => project,
    path: "settings",
    component: ProjectSettingsLayout,
  });
  const admin = createRoute({
    getParentRoute: () => authed,
    path: "/admin",
    component: AdminLayout,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authed.addChildren([
        user.addChildren(
          [
            "profile",
            "appearance",
            "inbox",
            "macros",
            "sign-in",
            "tokens",
            "agents/$login",
          ]
            .map((path) => child(user, path))
            .concat(
              child(user, "agents", {
                validateSearch: (s: Record<string, unknown>) => s,
              }),
            ),
        ),
        project.addChildren([
          projectSettings.addChildren(
            ["/", "members", "statuses", "labels", "macros", "references"].map(
              (path) => child(projectSettings, path),
            ),
          ),
        ]),
        admin.addChildren(
          ["projects", "users", "users/$login"].map((path) =>
            child(admin, path),
          ),
        ),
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

async function navLinks(label: string) {
  const nav = await screen.findByRole("navigation", { name: label });
  return within(nav).getAllByRole("link");
}

const marked = (links: HTMLElement[]) =>
  links
    .filter((a) => a.hasAttribute("aria-current"))
    .map((a) => [a.textContent, a.getAttribute("aria-current")]);

describe("a project's categories by role (T-1247)", () => {
  const labels = (role: Parameters<typeof projectSettings>[1]) =>
    projectSettings("p", role).map(({ label }) => label);
  const every = PROJECT.map(([label]) => label);

  it("leaves out the pages a guest is refused", () => {
    expect(labels("guest")).toEqual(["General", "Labels", "References"]);
  });

  it.each(MEMBER_ROLES.filter((role) => role !== "guest"))(
    "lists them all to a %s",
    (role) => {
      expect(labels(role)).toEqual(every);
    },
  );

  it("lists them all while the role is not known", () => {
    expect(labels(undefined)).toEqual(every);
  });
});

describe("settings categories are links (T-557)", () => {
  for (const [label, items] of [
    ["Account settings", USER],
    ["Project settings", PROJECT],
    ["Administration", ADMIN],
  ] as const) {
    describe(label, () => {
      it("gives every category its own address, in order", async () => {
        renderAt(items[0][1]);
        const links = await navLinks(label);
        expect(
          links.map((a) => [a.textContent, a.getAttribute("href")]),
        ).toEqual(items.map(([name, href]) => [name, href]));
      });

      for (const [name, href] of items) {
        it(`marks only ${name} as current at ${href}`, async () => {
          renderAt(href);
          expect(marked(await navLinks(label))).toEqual([[name, "page"]]);
        });
      }

      it("puts one nav in the page", async () => {
        renderAt(items[0][1]);
        await navLinks(label);
        expect(
          document.querySelectorAll(`nav[aria-label="${label}"]`),
        ).toHaveLength(1);
      });
    });
  }

  it("keeps Agents the current page on its Deactivated segment, a search param", async () => {
    renderAt("/settings/agents?state=deactivated");
    expect(marked(await navLinks("Account settings"))).toEqual([
      ["Agents", "page"],
    ]);
  });

  it("marks Agents as the location on one agent's page beneath it", async () => {
    renderAt("/settings/agents/bot-one");
    expect(marked(await navLinks("Account settings"))).toEqual([
      ["Agents", "location"],
    ]);
  });

  it("marks Users as the location on one account's admin page beneath it (T-909)", async () => {
    renderAt("/admin/users/bot-one");
    expect(marked(await navLinks("Administration"))).toEqual([
      ["Users", "location"],
    ]);
  });
});

describe("the Sign-in category (T-675)", () => {
  const cloud = { id: "cloud", label: "Cloud SSO" };
  const providers = [{ id: "oidc", label: "Home SSO" }, cloud];

  it("leads the Access group under oidc with two providers", async () => {
    renderAt("/settings/sign-in", { mode: "oidc", providers });
    const links = await navLinks("Account settings");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Profile", "/settings/profile"],
      ["Appearance", "/settings/appearance"],
      ["Inbox", "/settings/inbox"],
      ["Macros", "/settings/macros"],
      ["Sign-in", "/settings/sign-in"],
      ["Agents", "/settings/agents"],
      ["Personal tokens", "/settings/tokens"],
    ]);
    expect(marked(links)).toEqual([["Sign-in", "page"]]);
    const nav = screen.getByRole("navigation", { name: "Account settings" });
    // The group heading stands right before Sign-in, not before Agents.
    expect(nav.textContent).toContain("AccessSign-inAgents");
  });

  it("is absent with a single oidc provider", async () => {
    renderAt("/settings/profile", { mode: "oidc", providers: [cloud] });
    const links = await navLinks("Account settings");
    expect(links.map((a) => a.textContent)).not.toContain("Sign-in");
  });

  it("is absent outside oidc mode", async () => {
    renderAt("/settings/profile", { mode: "forward" });
    const links = await navLinks("Account settings");
    expect(links.map((a) => a.textContent)).not.toContain("Sign-in");
  });
});

describe("below md the categories are in a sheet", () => {
  afterEach(() => happyDom.happyDOM.setViewport({ width: 1024 }));

  it.each([
    "/settings/profile",
    "/projects/p/settings/members",
    "/admin/users",
  ])(
    "keeps the page at %s, and what is typed there, across md",
    async (url) => {
      // Narrow first: happy-dom tells nobody of a query that held from the
      // start and holds no more.
      renderNarrow(url);
      const field = await screen.findByLabelText("field");
      expect(screen.queryByRole("navigation")).toBeNull();
      for (const width of [1024, 700]) {
        act(() => happyDom.happyDOM.setViewport({ width }));
        await waitFor(() =>
          expect(screen.queryByRole("navigation") === null).toBe(width === 700),
        );
        expect(screen.getByLabelText("field")).toBe(field);
      }
    },
  );

  function renderNarrow(url: string) {
    happyDom.happyDOM.setViewport({ width: 700 });
    return renderAt(url);
  }

  const button = () => screen.findByRole("button", { name: /Members/ });

  it("names the current category on the button, and keeps the nav out of the page until opened", async () => {
    renderNarrow("/projects/p/settings/members");
    expect((await button()).textContent).toBe("Members");
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("opens a sheet holding the same links", async () => {
    renderNarrow("/projects/p/settings/members");
    fireEvent.click(await button());
    const sheet = await screen.findByRole("dialog", {
      name: "Project settings",
    });
    const links = within(
      within(sheet).getByRole("navigation", { name: "Project settings" }),
    ).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
      PROJECT.map(([name, href]) => [name, href]),
    );
    expect(marked(links)).toEqual([["Members", "page"]]);
  });

  it("goes to a category on a plain click and closes the sheet", async () => {
    const router = renderNarrow("/projects/p/settings/members");
    fireEvent.click(await button());
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("link", { name: "Labels" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/p/settings/labels",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      (await screen.findByRole("button", { name: /Labels/ })).textContent,
    ).toBe("Labels");
  });

  it("leaves a modified click to the browser and keeps the sheet open", async () => {
    const router = renderNarrow("/projects/p/settings/members");
    fireEvent.click(await button());
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("link", { name: "Labels" }), {
      ctrlKey: true,
    });
    expect(screen.getByRole("dialog")).toBe(sheet);
    expect(router.state.location.pathname).toBe("/projects/p/settings/members");
  });
});
