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
} from "@testing-library/react";
import { can, MEMBER_ROLES, type MemberRole } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectQuery } from "../src/api/queries.ts";
import { NewIssuePage } from "../src/pages/new-issue.tsx";
import { cmGetValue, cmSetValue } from "./cm.ts";
import { testQueryClient } from "./render.tsx";

/** The new-issue page's address, by what the reader may do there (T-1092). */

const TITLE = "You can't open issues in this project";
const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 1,
  is_default: true,
  remind_once: false,
};
const macro = {
  id: 4,
  kind: "issue",
  project: null,
  personal: true,
  name: "Weekly sync",
  title: "Weekly sync",
  body: "Notes\n/label kind:chore",
  position: 0,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const project = (role: MemberRole) => ({
  id: 1,
  slug: "p",
  name: "p",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: role,
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function open(role: MemberRole, search = "") {
  /** Every path asked of the server. */
  const asked: string[] = [];
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith("/api/me")) return json(user);
    if (url.endsWith("/me/macros")) return json([macro]);
    if (url.endsWith("/statuses")) return json([status]);
    if (url.includes("/references/config")) {
      return json({ format: { prefix: "T", history: [] }, autolinks: [] });
    }
    return json([]);
  }) as unknown as typeof fetch);
  const client = testQueryClient();
  client.setQueryData(projectQuery("p").queryKey, project(role));
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([
          createRoute({
            getParentRoute: () => projectRoute,
            path: "issues/new",
            component: NewIssuePage,
            validateSearch: (raw: Record<string, unknown>) => raw,
          }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/p/issues/new${search}`],
    }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      {/* biome-ignore lint/suspicious/noExplicitAny: shim route tree */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
  const become = (next: MemberRole) =>
    act(async () => {
      client.setQueryData(projectQuery("p").queryKey, project(next));
      // react-query tells its observers a task later.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { ...view, asked, become };
}

afterEach(() => vi.unstubAllGlobals());

describe("the new-issue page, by role (T-1092)", () => {
  it.each(MEMBER_ROLES)("is a form for a %s who may open one", async (role) => {
    open(role);
    const may = can(role, "issue.create");
    if (may) await screen.findByLabelText("Title");
    else await screen.findByText(TITLE);
    expect(screen.queryByText(TITLE) !== null).toBe(!may);
    expect(screen.queryByLabelText("Title") !== null).toBe(may);
    expect(
      screen.queryByRole("button", { name: "Create issue" }) !== null,
    ).toBe(may);
  });

  it.each([
    "",
    "?quote_project=p&quote_issue=7&quote_comment=12",
    "?quote_project=p&quote_issue=7",
    "?macro=4",
  ])(
    "points a reader at the issues, and reads nothing to fill it with (%s)",
    async (search) => {
      const { asked } = open("reader", search);
      await screen.findByText(TITLE);
      const link = screen.getByRole("link", { name: "Issues" });
      expect(link.getAttribute("href")).toBe("/projects/p");
      expect(screen.queryByLabelText("Title")).toBeNull();
      expect(asked).toEqual([]);
    },
  );

  it("shows a macro's command to a reporter as the line to take out", async () => {
    const view = open("reporter", "?macro=4");
    await screen.findByLabelText("Title");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "/label: you can't run this command in this project",
      ),
    );
    cmSetValue(view.container, "Notes");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Create issue" }),
      ).toHaveProperty("disabled", false),
    );
  });

  it("becomes the form when the reader is given the role", async () => {
    const view = open("reader");
    await screen.findByText(TITLE);
    await view.become("reporter");
    await screen.findByLabelText("Title");
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  // Its words are kept nowhere else, as an open body editor's are not.
  it("keeps a form already open, and what is in it, when the role is taken away", async () => {
    const view = open("reporter");
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });
    await waitFor(() => cmSetValue(view.container, "They sprouted."));
    await view.become("reader");
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByLabelText("Title")).toHaveProperty(
      "value",
      "Dig up the potatoes",
    );
    expect(cmGetValue(view.container)).toBe("They sprouted.");
  });
});
