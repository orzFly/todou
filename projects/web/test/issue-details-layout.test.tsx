import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueDetailPage } from "../src/pages/issue-detail.tsx";
import { IssueRouteError } from "../src/pages/issue-route-error.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * Where the card's details live (T-800): a column beside the timeline from
 * `lg` up; under it, a row below the title (status, assignees, Details) and a
 * sheet the Details button opens — one `Sidebar` in the DOM either way.
 *
 * happy-dom answers `matchMedia` from its viewport, so the width is set
 * before the page renders and never switched mid-case.
 */

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const alice = { ...user, id: 2, login: "alice", display_name: "Alice Liu" };

type Card = { assignees?: (typeof user)[]; trashed?: boolean };

const issue = ({ assignees = [], trashed = false }: Card) => ({
  id: 7,
  number: 7,
  title: "Card 7",
  body: "",
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
  },
  author: user,
  assignees,
  labels: [],
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: trashed ? "2026-09-09T09:00:00Z" : null,
  deleted_by: trashed ? user : null,
  unread: false,
  unread_comments: 0,
  moves: [],
  blocked_by: [],
  blocks: [],
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function stubPage(card: Card) {
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/api/me")) return json(user);
    if (url.endsWith("/api/projects")) {
      return json([{ id: 1, slug: "p", name: "p" }]);
    }
    if (url.includes("/attachments")) return json([]);
    if (url.includes("/metadata")) return json({ entries: [] });
    if (url.includes("/prefs")) return json({});
    if (url.includes("/references/config")) {
      return json({ format: { prefix: "T", history: [] }, autolinks: [] });
    }
    if (url.includes("/reference-directory")) {
      return json({ entries: [], contested: [], slug_entries: [] });
    }
    if (url.includes("/timeline")) {
      return json({
        items: [],
        prev_cursor: null,
        next_cursor: null,
        total_count: 0,
      });
    }
    if (/\/issues\/7$/.test(url)) return json(issue(card));
    if (url.endsWith("/labels") || url.endsWith("/statuses")) return json([]);
    if (url.endsWith("/members")) {
      return json(
        [user, alice].map((u) => ({
          user: u,
          role: "writer",
          created_at: "2026-01-01T00:00:00Z",
        })),
      );
    }
    if (url.includes("/projects/p")) {
      return json({ id: 1, slug: "p", name: "p", viewer_role: "admin" });
    }
    return json([]);
  }) as unknown as typeof fetch);
}

function renderPage(width: number, card: Card = {}) {
  happyDom.happyDOM.setViewport({ width });
  stubPage(card);
  const client = testQueryClient();
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const issuesRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => (
      <Suspense fallback={<div>loading</div>}>
        <IssueDetailPage />
      </Suspense>
    ),
    errorComponent: IssueRouteError,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([issuesRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/issues/7"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const statusSections = () =>
  document.querySelectorAll('[data-sidebar-section="status"]');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("the details of a card below lg", () => {
  it("are a sheet the Details button opens, and only ever one sidebar", async () => {
    const view = renderPage(390);
    const row = await view.findByTestId(
      "issue-title-controls",
      {},
      {
        timeout: 5000,
      },
    );
    // No column, no sidebar until asked for.
    expect(view.container.querySelector("aside")).toBeNull();
    expect(statusSections()).toHaveLength(0);

    fireEvent.click(within(row).getByRole("button", { name: "Details" }));
    const sheet = await screen.findByRole("dialog", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(sheet.contains(statusSections()[0] as Node)).toBe(true);
  });

  it("put the status and the people under the title", async () => {
    const view = renderPage(390, { assignees: [alice, user] });
    const row = await view.findByTestId(
      "issue-title-controls",
      {},
      {
        timeout: 5000,
      },
    );
    expect(within(row).getByRole("button", { name: "Todo" })).toBeTruthy();
    const people = within(row).getByRole("button", {
      name: "Assignees: Alice Liu, User",
    });
    expect(people.getAttribute("aria-haspopup")).toBeTruthy();
  });

  it("leave the people out of that row when nobody has the card", async () => {
    const view = renderPage(390);
    const row = await view.findByTestId(
      "issue-title-controls",
      {},
      {
        timeout: 5000,
      },
    );
    expect(
      within(row).queryByRole("button", { name: /^Assignees/ }),
    ).toBeNull();
    // Status and Details, and nothing else.
    expect(within(row).getAllByRole("button")).toHaveLength(2);
  });

  it("change nothing from that row on a card in the trash", async () => {
    const view = renderPage(390, { assignees: [alice], trashed: true });
    const row = await view.findByTestId(
      "issue-title-controls",
      {},
      {
        timeout: 5000,
      },
    );
    expect(row.textContent).toContain("Todo");
    // Details is the one button left: the status is text, the people are
    // not offered.
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Details"]);
  });

  it("follow the reader into the title bar, as controls a screen reader reaches", async () => {
    const view = renderPage(390);
    await view.findByTestId("issue-title-controls", {}, { timeout: 5000 });
    const controls = view.getByTestId("issue-return-row-controls");
    expect(within(controls).getByRole("button", { name: "Details" })).toBe(
      within(controls).getAllByRole("button").at(-1),
    );
    expect(within(controls).getByRole("button", { name: "Todo" })).toBeTruthy();
    expect(controls.closest("[aria-hidden='true']")).toBeNull();
  });
});

describe("the details of a card from lg up", () => {
  it("are the column beside the timeline, with no Details button and no row", async () => {
    const view = renderPage(1280, { assignees: [alice] });
    const aside = await view.findByRole(
      "complementary",
      { name: "Details" },
      { timeout: 5000 },
    );
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(aside.contains(statusSections()[0] as Node)).toBe(true);
    expect(view.queryByTestId("issue-title-controls")).toBeNull();
    expect(view.queryByRole("button", { name: "Details" })).toBeNull();
    expect(
      within(view.getByTestId("issue-return-row")).queryAllByRole("button"),
    ).toHaveLength(0);
  });
});
