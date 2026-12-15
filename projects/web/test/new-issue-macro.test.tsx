import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  Issue,
  Label,
  Macro,
  Me,
  Member,
  Project,
  Status,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import { issueQuery, newIssueSearchSchema } from "../src/api/issues.ts";
import { macrosQuery, projectMacrosQuery } from "../src/api/macros.ts";
import {
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { NewIssuePage } from "../src/pages/new-issue.tsx";
import { cmGetValue } from "./cm.ts";
import { testQueryClient } from "./render.tsx";

/** The new-issue page filled in from a macro (T-1002). */

const SLUG = "todou";

const author = {
  id: 2,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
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
const LABELS: Label[] = [{ id: 5, name: "kind:chore", color: "#6b7280" }];
const MEMBERS: Member[] = [
  { user: author, role: "admin", created_at: "2026-08-01T00:00:00.000Z" },
];
const ME: Me = {
  ...author,
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-01T00:00:00.000Z",
};

const macro = (over: Partial<Macro> & { id: number }): Macro => ({
  kind: "issue",
  project: null,
  personal: true,
  name: "Weekly sync",
  title: "Weekly sync",
  body: "Agenda\n/label kind:chore",
  position: 0,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  ...over,
});

const WEEKLY = macro({ id: 1 });
const ELSEWHERE = macro({
  id: 2,
  name: "Elsewhere",
  title: "Elsewhere",
  project: { id: 9, slug: "other", name: "Other" },
});
const SHARED = macro({
  id: 3,
  name: "Bug report",
  title: null,
  body: "Steps:",
  personal: false,
  project: { id: 1, slug: SLUG, name: "todou" },
});

function renderAt(
  search: string,
  seed?: (client: ReturnType<typeof testQueryClient>) => void,
) {
  const project: Project = {
    id: 1,
    slug: SLUG,
    name: "todou",
    description: "",
    created_at: "2026-08-01T00:00:00.000Z",
    viewer_role: "admin",
  };
  const client = testQueryClient();
  client.setQueryData(projectQuery(SLUG).queryKey, project);
  client.setQueryData(statusesQuery(SLUG).queryKey, STATUSES);
  client.setQueryData(labelsQuery(SLUG).queryKey, LABELS);
  client.setQueryData(membersQuery(SLUG).queryKey, MEMBERS);
  client.setQueryData(meQuery.queryKey, ME);
  client.setQueryData(macrosQuery.queryKey, [WEEKLY, ELSEWHERE]);
  client.setQueryData(projectMacrosQuery(SLUG).queryKey, [SHARED]);
  seed?.(client);

  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const newIssueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/new",
    component: NewIssuePage,
    // The app's own, so `?macro=` arrives as the number it parses to.
    validateSearch: newIssueSearchSchema,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([newIssueRoute])]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/${SLUG}/issues/new${search}`],
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      {/* biome-ignore lint/suspicious/noExplicitAny: shim route tree */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
}

const titleBox = () =>
  screen.findByRole("textbox", { name: "Title" }) as Promise<HTMLInputElement>;

const sidebarText = (name: string) =>
  screen.getByRole("heading", { name }).closest("[data-sidebar-section]")
    ?.textContent;

describe("a new issue opened from a macro", () => {
  it("fills the title and the body, the body's commands into the sidebar", async () => {
    const view = renderAt("?macro=1");
    expect((await titleBox()).value).toBe("Weekly sync");
    await waitFor(() =>
      expect(cmGetValue(view.container)).toBe("Agenda\n/label kind:chore"),
    );
    await waitFor(() => expect(sidebarText("Labels")).toContain("kind:chore"));
  });

  it("is not an edit until something changes", async () => {
    renderAt("?macro=1");
    const title = await titleBox();
    await waitFor(() => expect(sidebarText("Labels")).toContain("kind:chore"));
    expect(hasUnsavedWork()).toBe(false);
    fireEvent.change(title, { target: { value: "Weekly sync, again" } });
    await waitFor(() => expect(hasUnsavedWork()).toBe(true));
  });

  it("takes a shared macro of this project, an absent title as none", async () => {
    const view = renderAt("?macro=3");
    expect((await titleBox()).value).toBe("");
    await waitFor(() => expect(cmGetValue(view.container)).toBe("Steps:"));
  });

  it("opens the blank page for another project's macro, or one that is gone", async () => {
    for (const id of [2, 99]) {
      const view = renderAt(`?macro=${id}`);
      expect((await titleBox()).value).toBe("");
      expect(cmGetValue(view.container)).toBe("");
      view.unmount();
    }
  });

  it("quotes, rather than fill in, when it is also opened to quote", async () => {
    const issue = {
      id: 11,
      number: 370,
      title: "The card",
      body: "the issue body",
      author,
    } as unknown as Issue;
    const view = renderAt(
      `?quote_project=${SLUG}&quote_issue=370&macro=1`,
      (client) => client.setQueryData(issueQuery(SLUG, 370).queryKey, issue),
    );
    await waitFor(() =>
      expect(cmGetValue(view.container)).toMatch(/^> the issue body/),
    );
    expect((await titleBox()).value).toBe("");
  });
});
