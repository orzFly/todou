import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Issue, Label, Me, Member, Project, Status } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { issueQuery } from "../src/api/issues.ts";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { mutesQuery } from "../src/api/mutes.ts";
import {
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { LabelChip, LabelChips } from "../src/components/issue/label-chip.tsx";
import { Sidebar } from "../src/pages/issue-detail.tsx";
import { NewIssuePage } from "../src/pages/new-issue.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/* Wrapping is layout, and happy-dom has none, so these assert the structure
   the wrap depends on; `scripts/label-wrap-smoke.mjs` measures the wrap
   itself in a real browser (T-1004). */

const label = (id: number, name: string): Label => ({
  id,
  name,
  color: "#3b82f6",
});

/** Handed over out of order, so the order on screen is the component's. */
const LABELS: Label[] = [
  label(1, "area:web"),
  label(2, "kind:bug"),
  label(3, "area:cli"),
  label(4, "needs-brainstorm"),
  label(5, "area:docs"),
];

const classes = (el: Element | null) =>
  (el?.getAttribute("class") ?? "").split(/\s+/);

const groupsIn = (root: ParentNode) => [
  ...root.querySelectorAll<HTMLElement>("[data-label-group]"),
];

/** A scoped group: its prefix, then one block holding every chip. */
function expectScoped(group: HTMLElement, prefix: string, names: string[]) {
  const [scope, values, ...rest] = [...group.children];
  expect(rest).toHaveLength(0);
  expect(scope?.hasAttribute("data-label-scope")).toBe(true);
  expect(scope?.textContent).toBe(prefix);
  expect(values?.hasAttribute("data-label-values")).toBe(true);
  expect(
    [...(values?.children ?? [])].map((chip) => chip.getAttribute("title")),
  ).toEqual(names);

  expect(classes(group)).toEqual(
    expect.arrayContaining(["min-w-0", "items-start"]),
  );
  expect(classes(scope ?? null)).toEqual(
    expect.arrayContaining(["shrink-0", "whitespace-nowrap"]),
  );
  expect(look.on(scope)).toMatchObject(
    look.words("h-chip text-ui-xs text-muted-foreground"),
  );
  expect(classes(values ?? null)).toEqual(
    expect.arrayContaining(["flex-wrap", "min-w-0"]),
  );
}

describe("a scope's chips wrap beside their prefix (T-1004)", () => {
  it("puts a scoped group's chips in one wrapping block after the prefix", async () => {
    const view = renderWithProviders(<LabelChips labels={LABELS} />);
    await view.findByTitle("area:web");

    const groups = groupsIn(view.container);
    expect(groups).toHaveLength(3);
    // T-996: unscoped first, then by scope, then by value.
    expectScoped(groups[1] as HTMLElement, "area:", [
      "area:cli",
      "area:docs",
      "area:web",
    ]);
    expectScoped(groups[2] as HTMLElement, "kind:", ["kind:bug"]);
  });

  it("leaves an unscoped label's group as it was", async () => {
    const view = renderWithProviders(<LabelChips labels={LABELS} />);
    await view.findByTitle("needs-brainstorm");

    const plain = groupsIn(view.container)[0] as HTMLElement;
    expect(plain.querySelector("[data-label-scope]")).toBeNull();
    expect(plain.querySelector("[data-label-values]")).toBeNull();
    expect(
      [...plain.children].map((chip) => chip.getAttribute("title")),
    ).toEqual(["needs-brainstorm"]);
    expect(plain.getAttribute("class")).toBe(
      "todou-label-chip-group inline-flex min-w-0 items-center align-middle",
    );
    expect(look.on(plain)).toMatchObject(look.words("gap-1"));
  });

  it("draws a single scoped label the same way", async () => {
    const view = renderWithProviders(
      <LabelChip label={label(9, "area:web")} />,
    );
    await view.findByTitle("area:web");

    const groups = groupsIn(view.container);
    expect(groups).toHaveLength(1);
    expectScoped(groups[0] as HTMLElement, "area:", ["area:web"]);
  });
});

/* The box around the people's chips is a flex item of the field; without
   `min-w-0` it cannot narrow past its content, so a long display name never
   reaches the `UserChip`'s own ellipsis and pushes the sidebar sideways. */
const ASSIGNEE_BOX =
  '[data-sidebar-section="assignees"] [data-field-value] > span';

const SLUG = "p";

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const TODO: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 0,
  is_default: true,
  remind_once: false,
};

const MEMBERS = [
  { user, role: "admin", created_at: "2026-08-01T00:00:00.000Z" },
] as unknown as Member[];

describe("the assignees field can narrow (T-1004)", () => {
  it("on a card's sidebar", async () => {
    const NUMBER = 7;
    const issue = {
      id: 11,
      number: NUMBER,
      title: "Fix the potato",
      body: "",
      status: TODO,
      author: user,
      assignees: [user],
      labels: [],
      created_at: "2026-09-08T09:00:00Z",
      updated_at: "2026-09-08T09:00:00Z",
      body_edited_at: null,
      open_questions: 0,
      spec_version: null,
      spec_review_status: null,
      spec_unresolved_comments: 0,
      deleted_at: null,
      blocked_by: [],
      blocks: [],
    } as unknown as Issue;
    // What the sidebar's own queries would otherwise fetch, held fresh, as
    // `sidebar-order.test.tsx` seeds them.
    const client = testQueryClient();
    client.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    });
    client.setQueryData(projectQuery(SLUG).queryKey, {
      id: 1,
      slug: SLUG,
      name: SLUG,
      description: "",
      created_at: "2026-01-01T00:00:00Z",
      viewer_role: "writer",
    });
    client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    client.setQueryData(issueMetadataQuery(SLUG, NUMBER).queryKey, {
      entries: [],
    });
    client.setQueryData(attachmentsQuery(SLUG, NUMBER).queryKey, []);
    client.setQueryData(issueQuery(SLUG, NUMBER).queryKey, issue);

    const view = renderWithProviders(
      <Sidebar
        slug={SLUG}
        issue={issue}
        statuses={[TODO]}
        allLabels={[]}
        members={MEMBERS}
        canDelete={true}
        canMove={true}
        trashed={false}
      />,
      client,
    );
    await view.findByTestId("issue-sidebar");

    const box = document.querySelector(ASSIGNEE_BOX);
    expect(box?.textContent).toContain("User");
    expect(classes(box)).toContain("min-w-0");
  });

  it("on the new-issue page's sidebar", async () => {
    const project: Project = {
      id: 1,
      slug: SLUG,
      name: SLUG,
      description: "",
      created_at: "2026-08-01T00:00:00.000Z",
      viewer_role: "admin",
    };
    const me: Me = {
      ...user,
      email: null,
      is_instance_admin: false,
      created_at: "2026-08-01T00:00:00.000Z",
    };
    const client = testQueryClient();
    client.setQueryData(projectQuery(SLUG).queryKey, project);
    client.setQueryData(statusesQuery(SLUG).queryKey, [TODO]);
    client.setQueryData(labelsQuery(SLUG).queryKey, []);
    client.setQueryData(membersQuery(SLUG).queryKey, MEMBERS);
    client.setQueryData(meQuery.queryKey, me);

    // The page reads its params from this route id, as
    // `new-issue-triage.test.tsx` mounts it.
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
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        authedRoute.addChildren([projectRoute.addChildren([newIssueRoute])]),
      ]),
      history: createMemoryHistory({
        initialEntries: [`/projects/${SLUG}/issues/new`],
      }),
    });
    render(
      <QueryClientProvider client={client}>
        {/* biome-ignore lint/suspicious/noExplicitAny: shim route tree */}
        <RouterProvider router={router as any} />
      </QueryClientProvider>,
    );
    await screen.findByLabelText("Title");

    fireEvent.click(
      await screen.findByRole("button", { name: "Add assignees" }),
    );
    fireEvent.click(await screen.findByRole("option", { name: /User/ }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter people" }), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.querySelector(ASSIGNEE_BOX)?.textContent).toContain(
        "User",
      ),
    );

    expect(classes(document.querySelector(ASSIGNEE_BOX))).toContain("min-w-0");
  });
});
