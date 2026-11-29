import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  IssueListBodySkeleton,
  PagePending,
  PageSkeleton,
  type PageSkeletonKind,
} from "../src/components/page-skeleton.tsx";
import { router } from "../src/router.tsx";
import { renderWithProviders } from "./render.tsx";

const KINDS: PageSkeletonKind[] = [
  "list",
  "detail",
  "spec",
  "board",
  "insights",
  "sections",
  "projects",
  "inbox",
  "muted",
  "trash",
  "new-issue",
];

describe("PageSkeleton", () => {
  it.each(KINDS)("draws the %s shape", (kind) => {
    const view = render(<PageSkeleton kind={kind} />);
    const root = view.getByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe(kind);
    expect(
      root.querySelectorAll("[data-slot=skeleton]").length,
    ).toBeGreaterThan(0);
  });

  it("gives the board a fixed set of columns — the real count is in the data still loading", () => {
    const view = render(<PageSkeleton kind="board" />);
    expect(view.getAllByTestId("board-skeleton-column")).toHaveLength(4);
  });

  it("draws the board's columns as the real ones are, tinted and unframed, under one bar (T-797)", () => {
    const view = render(<PageSkeleton kind="board" />);
    for (const column of view.getAllByTestId("board-skeleton-column")) {
      expect(column.className.split(" ")).not.toContain("border");
      expect(column.className).toContain("bg-muted/40");
    }
    expect(view.getAllByTestId("toolbar-skeleton")).toHaveLength(1);
  });

  it("draws the spec page's own envelope: toolbar band, file rail, one document", () => {
    const view = render(<PageSkeleton kind="spec" />);
    expect(view.getByTestId("spec-skeleton-toolbar")).toBeTruthy();
    // Two rows from lg up, three below it (T-593); CSS picks one set.
    expect(view.getAllByTestId("spec-skeleton-toolbar-row")).toHaveLength(5);
    expect(view.getAllByTestId("spec-skeleton-rail-file")).toHaveLength(4);
    expect(view.getAllByTestId("spec-skeleton-doc")).toHaveLength(1);
  });

  it("draws Insights controls, two charts and activity", () => {
    const view = render(<PageSkeleton kind="insights" />);
    const controls = view.getByTestId("insights-skeleton-controls");
    expect(controls.querySelectorAll("[data-slot=skeleton]")).toHaveLength(4);
    expect(view.getAllByTestId("insights-skeleton-chart")).toHaveLength(2);
    expect(view.getByTestId("insights-results-skeleton")).toBeTruthy();
    expect(view.getByTestId("insights-skeleton-activity")).toBeTruthy();
  });

  it("builds the list shape out of the body the list page reuses", () => {
    const view = render(<PageSkeleton kind="list" />);
    expect(view.getByTestId("issue-list-body-skeleton")).toBeTruthy();
  });

  it("stands one bar for the list's toolbar, as tall as the real one (T-797)", () => {
    const view = render(<PageSkeleton kind="list" />);
    const bars = view.getAllByTestId("toolbar-skeleton");
    expect(bars).toHaveLength(1);
    const row = bars[0]?.firstElementChild as HTMLElement;
    // The SelectionBar's height, which the plain bar takes too; one line.
    expect(row.className).toContain("h-11");
    expect(row.className).not.toContain("flex-wrap");
  });

  it("draws the list's, the board's and the inbox's bars as the real ones are drawn, under either pointer (T-816)", () => {
    // The real bars are toolbar panes of 24px controls: 44px under a mouse,
    // and the pane's touch height on a touch screen, where it outranks the
    // bars' own `min-h-11`. Measured in Chromium, 2026-11-29.
    for (const kind of ["list", "board", "inbox"] as const) {
      const view = render(<PageSkeleton kind={kind} />);
      const bar = (
        kind === "inbox"
          ? view.getByTestId("page-skeleton").firstElementChild
          : view.getByTestId("toolbar-skeleton").firstElementChild
      ) as HTMLElement;
      expect(bar.className.split(" ")).toEqual(
        expect.arrayContaining(["h-11", "touch:h-touch"]),
      );
      // The inbox's first is its title, not a control.
      const controls = [...bar.querySelectorAll("[data-slot=skeleton]")].slice(
        kind === "inbox" ? 1 : 0,
      );
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        expect(control.className.split(" ")).toContain("h-control-sm");
      }
      view.unmount();
    }
  });

  it("renders the body half on its own", () => {
    const view = render(<IssueListBodySkeleton />);
    expect(view.getByTestId("issue-list-body-skeleton")).toBeTruthy();
    expect(view.queryByTestId("page-skeleton")).toBeNull();
  });
});

describe("PagePending", () => {
  it("falls back to sections where no route declares a shape", async () => {
    renderWithProviders(<PagePending />);
    const root = await screen.findByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe("sections");
  });

  it("uses the Insights staticData declaration over its parent's shape", async () => {
    const rootRoute = createRootRoute();
    const projectRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$slug",
      component: Outlet,
      staticData: { pageSkeleton: "sections" },
    });
    const insightsRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "insights",
      component: PagePending,
      staticData: { pageSkeleton: "insights" },
    });
    const pendingRouter = createRouter({
      routeTree: rootRoute.addChildren([
        projectRoute.addChildren([insightsRoute]),
      ]),
      history: createMemoryHistory({
        initialEntries: ["/projects/x/insights?range=30d&bucket=week"],
      }),
    });
    render(<RouterProvider router={pendingRouter} />);
    const root = await screen.findByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe("insights");
    expect(screen.getAllByTestId("insights-skeleton-chart")).toHaveLength(2);
  });
});

describe("spec route", () => {
  // The one thing tsc cannot catch about this wiring: every kind is a valid
  // member of the union, so declaring the wrong shape — or forgetting to
  // change it — compiles either way.
  it("declares the spec shape rather than the issue page's", () => {
    const spec =
      router.routesById["/authed/projects/$slug/issues/$number/spec"];
    expect(spec.options.staticData?.pageSkeleton).toBe("spec");
  });
});

describe("insights route", () => {
  it("declares the Insights shape for the shell's pending fallback", () => {
    const insights = router.routesById["/authed/projects/$slug/insights"];
    expect(insights.options.staticData?.pageSkeleton).toBe("insights");
    expect(insights.options.pendingComponent).toBeUndefined();
  });
});

describe("the inbox's and the muted page's routes (T-797)", () => {
  it("declare their own shapes, so the shell's first frame is the page's", () => {
    expect(router.routesById["/authed/inbox"].options.staticData).toEqual({
      pageSkeleton: "inbox",
    });
    expect(router.routesById["/authed/inbox/muted"].options.staticData).toEqual(
      { pageSkeleton: "muted" },
    );
  });
});

describe("the trash's pending shape (T-797)", () => {
  it.each([
    ["/projects/x", "list"],
    ["/projects/x?deleted=true", "trash"],
  ])("draws %s as %s", async (entry, kind) => {
    const rootRoute = createRootRoute();
    const listRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$slug",
      component: PagePending,
      validateSearch: (search: Record<string, unknown>) => search,
      staticData: { pageSkeleton: "list" },
    });
    const pendingRouter = createRouter({
      routeTree: rootRoute.addChildren([listRoute]),
      history: createMemoryHistory({ initialEntries: [entry] }),
    });
    render(<RouterProvider router={pendingRouter} />);
    const root = await screen.findByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe(kind);
    // No toolbar to stand in for on the trash.
    expect(screen.queryAllByTestId("toolbar-skeleton")).toHaveLength(
      kind === "trash" ? 0 : 1,
    );
  });
});
