import { Button } from "@orz/ui/components/button";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CommentSkeleton,
  EventRowSkeleton,
  FileTreeSkeleton,
  IssueListBodySkeleton,
  IssueListRowSkeleton,
  IssueRowBars,
  PagePending,
  PageSkeleton,
  type PageSkeletonKind,
  SearchResultsSkeleton,
  UserProfileSkeleton,
} from "../src/components/page-skeleton.tsx";
import { COMMENT_CARD_HEADER } from "../src/components/shared/comment-header-meta.tsx";
import {
  ContentWidthContext,
  LayoutContext,
} from "../src/lib/content-width.tsx";
import { router } from "../src/router.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders } from "./render.tsx";
import { NO_BORDER, type TodouLook, todouLook } from "./todou-look.ts";

const KINDS: PageSkeletonKind[] = [
  "list",
  "flat-list",
  "detail",
  "spec",
  "board",
  "insights",
  "sections",
  "home",
  "muted",
  "user",
  "trash",
  "new-issue",
  "search",
  "grant-access",
  "cli-auth",
];

let look: TodouLook;
beforeAll(async () => {
  look = await todouLook({
    orz: ["skeleton", "button"],
  });
});

describe("PageSkeleton", () => {
  it.each(KINDS)("draws the %s shape", (kind) => {
    const view = render(<PageSkeleton kind={kind} />);
    const root = view.getByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe(kind);
    expect(
      root.querySelectorAll("[data-slot=skeleton]").length,
    ).toBeGreaterThan(0);
  });

  it("draws the file page's bar on the ground the real one has (T-1104)", () => {
    const view = render(<PageSkeleton kind="attachment-frame" />);
    const bar = view.getByTestId("page-skeleton");
    const ground = look.on(bar)["background-color"];
    expect(ground).toBe(look.words("bg-sidebar")["background-color"]);
    expect(ground).toBe(
      look.of(".todou-attachment-frame-bar")["background-color"],
    );
    // Which is all but the groove's own, that a placeholder is drawn as.
    for (const bone of bar.querySelectorAll("[data-slot=skeleton]")) {
      expect(look.on(bone)).toMatchObject(look.words("bg-tone-3 shadow-none"));
    }
  });

  it("gives the board a fixed set of columns — the real count is in the data still loading", () => {
    const view = render(<PageSkeleton kind="board" />);
    expect(view.getAllByTestId("board-skeleton-column")).toHaveLength(4);
  });

  it("draws the board's columns as the real ones are, grooves 10px apart and from the edges, right under one bar (T-797, T-914, T-1085)", async () => {
    const view = render(<PageSkeleton kind="board" />);
    const real = await todouLook({ orz: ["board"] });
    const lane = real.of(".orz-board .orz-board-column");
    for (const column of view.getAllByTestId("board-skeleton-column")) {
      const drawn = look.on(column);
      expect(drawn).toMatchObject(NO_BORDER);
      for (const said of ["background-color", "box-shadow"]) {
        expect(drawn[said], said).toBe(lane[said]);
      }
      // orz's own corner, said again for a page whose board is not in yet.
      expect(lane["border-top-left-radius"]).toBe("var(--orz-radius-lane)");
      expect(drawn["border-top-left-radius"]).toMatch(
        /^var\(--orz-radius-lane, ?0\.75rem\)$/,
      );
      expect(look.on(column.parentElement as HTMLElement)).toMatchObject(
        look.words("gap-2.5 p-2.5"),
      );
    }
    expect(view.getAllByTestId("toolbar-skeleton")).toHaveLength(1);
  });

  it("draws the spec page's own envelope: toolbar band, file rail, one document", () => {
    const view = render(<PageSkeleton kind="spec" />);
    expect(view.getByTestId("spec-skeleton-toolbar")).toBeTruthy();
    // Two rows from md up (T-801), picked by the width the page is laid out
    // in, as the page's own rail is (T-904).
    expect(view.getAllByTestId("spec-skeleton-toolbar-row")).toHaveLength(2);
    expect(view.getAllByTestId("spec-skeleton-rail-file")).toHaveLength(4);
    expect(view.getAllByTestId("spec-skeleton-doc")).toHaveLength(1);
  });

  it("draws the inbox for home on its own, where there is no pane (T-904)", () => {
    const view = render(<PageSkeleton kind="home" />);
    const root = view.getByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe("home");
    expect(root.textContent).toBe("");
    expect(root.childElementCount).toBeGreaterThan(0);
  });

  it.each([
    [390, 2],
    [700, 1],
    [800, 2],
  ])(
    "draws the spec page's envelope without its rail %dpx wide, under a toolbar of %d (T-904, T-1084, T-1101)",
    (width, rows) => {
      const view = render(
        <ContentWidthContext.Provider value={width}>
          <PageSkeleton kind="spec" />
        </ContentWidthContext.Provider>,
      );
      expect(view.getAllByTestId("spec-skeleton-toolbar-row")).toHaveLength(
        rows,
      );
      expect(view.queryAllByTestId("spec-skeleton-rail-file")).toHaveLength(0);
    },
  );

  // Beside the sidebar the page's box is the window less a column, and the
  // skeleton asks it what the new-issue form asks (T-973).
  const newIssueIn = (width: number) =>
    render(
      <ContentWidthContext.Provider value={width}>
        <PageSkeleton kind="new-issue" />
      </ContentWidthContext.Provider>,
    ).getByTestId("page-skeleton");

  it("draws the new-issue form without its details in a box too narrow for both", () => {
    const root = newIssueIn(752);
    expect(root.childElementCount).toBe(1);
    // Under any variant: an `lg:` one would answer the window.
    expect(root.className).not.toContain("grid-cols-[1fr_240px]");
  });

  it("draws the new-issue form with its details beside it in a box wide enough", () => {
    const root = newIssueIn(1120);
    expect(root.childElementCount).toBe(2);
    expect(root.className.split(" ")).toContain("grid-cols-[1fr_240px]");
  });

  // Its own row, as high as the real one: a title that is on its way stands
  // where it will be read (T-1182).
  it.each(["sections", "muted", "new-issue", "search"] as const)(
    "starts the %s shape with the row every page's title has",
    (kind) => {
      const { container } = render(<PageSkeleton kind={kind} />);
      const [head, ...more] = container.querySelectorAll<HTMLElement>(
        ".todou-page-head[data-loading]",
      );
      expect(more).toEqual([]);
      expect(look.on(head as HTMLElement)).toMatchObject(look.words("min-h-8"));
      expect(head?.querySelector("[data-slot=skeleton]")).not.toBeNull();
    },
  );

  it("draws Insights controls, two charts and activity", () => {
    const view = render(<PageSkeleton kind="insights" />);
    // One bar as tall as the real one: the title and the two choices.
    const controls = view.getByTestId("insights-skeleton-controls");
    expect(look.on(controls)).toMatchObject(look.words("min-h-8"));
    expect(controls.querySelectorAll("[data-slot=skeleton]")).toHaveLength(3);
    // The page's own module grid, the charts its cells and the calendar a
    // whole row of it.
    const grid = controls.nextElementSibling as HTMLElement;
    expect(grid.dataset.slot).toBe("module-grid");
    expect(grid.className).toContain("xl:grid-cols-2");
    const charts = view.getAllByTestId("insights-skeleton-chart");
    expect(charts).toHaveLength(2);
    for (const chart of charts) {
      expect(chart.dataset.slot).toBe("card");
      expect(chart.parentElement).toBe(grid);
    }
    const activity = view.getByTestId("insights-skeleton-activity");
    expect(activity.parentElement).toBe(grid);
    expect(activity.className).toContain("col-span-full");
    // Nobody knows yet how far down it stands (T-1095).
    expect(activity.className).toContain("invisible");
    expect(
      within(activity).getByTestId("activity-calendar-skeleton").dataset.slot,
    ).toBe("card");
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
    expect(look.on(row)).toMatchObject(look.words("min-h-12.5"));
    expect(row.className).not.toContain("flex-wrap");
  });

  it("lets the list's, the board's and the inbox's bars be as high as what they hold, from a least height up, as the real ones are (T-816, T-1084)", () => {
    // Home on a narrow window is the inbox (T-904).
    for (const kind of ["list", "board", "home"] as const) {
      const view = render(<PageSkeleton kind={kind} />);
      const bar = view.getByTestId("toolbar-skeleton")
        .firstElementChild as HTMLElement;
      for (const media of [{}, { touch: true }]) {
        const drawn = look.on(bar, media);
        expect(drawn).toMatchObject(look.words("min-h-12.5 py-1.5"));
        expect(drawn).not.toHaveProperty("height");
      }
      // The inbox's first is its title, the others' the box that picks all.
      const [first, ...controls] = bar.querySelectorAll("[data-slot=skeleton]");
      expect(first?.classList.contains("todou-page-skeleton-box")).toBe(
        kind !== "home",
      );
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        expect(control.className.split(" ")).toContain("h-control");
      }
      view.unmount();
    }
  });

  it("draws a flat list as one card of rows, with no group header above the first (T-1087)", () => {
    const headers = "[data-slot=card-header], .todou-status-heading";
    const grouped = render(<PageSkeleton kind="list" />);
    expect(grouped.container.querySelectorAll(headers)).not.toHaveLength(0);
    const rows = grouped.getAllByTestId("issue-list-row-skeleton").length;
    grouped.unmount();

    const flat = render(<PageSkeleton kind="flat-list" />);
    expect(flat.getAllByTestId("toolbar-skeleton")).toHaveLength(1);
    expect(flat.container.querySelectorAll(headers)).toHaveLength(0);
    expect(flat.container.querySelectorAll("ul")).toHaveLength(1);
    expect(flat.getAllByTestId("issue-list-row-skeleton")).toHaveLength(rows);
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

  it("draws nothing in `<main>` while the pane holds the collection, which draws its own wait (T-936)", async () => {
    for (const collection of [
      { kind: "inbox" as const },
      { kind: "list" as const, slug: "alpha" },
      { kind: "board" as const, slug: "alpha" },
    ]) {
      const view = renderWithProviders(
        <LayoutContext.Provider
          value={{ sidebar: true, collection, card: null, tier: "three" }}
        >
          <PagePending />
        </LayoutContext.Provider>,
      );
      const root = await screen.findByTestId("page-skeleton");
      expect(root.childElementCount).toBe(0);
      expect(root.textContent).toBe("");
      view.unmount();
    }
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

describe("home's and the muted page's routes (T-797, T-904)", () => {
  it("declare their own shapes, so the shell's first frame is the page's", () => {
    expect(router.routesById["/authed/"].options.staticData).toEqual({
      pageSkeleton: "home",
    });
    expect(router.routesById["/authed/inbox/muted"].options.staticData).toEqual(
      { pageSkeleton: "muted" },
    );
  });
});

describe("a user's page's route (T-1186)", () => {
  it("declares its own shape, so nothing else is drawn before it", () => {
    expect(router.routesById["/authed/users/$ref"].options.staticData).toEqual({
      pageSkeleton: "user",
    });
  });
});

describe("the list route's pending shape (T-797, T-1087)", () => {
  it.each([
    ["/projects/x", "list"],
    ["/projects/x?deleted=true", "trash"],
    ["/projects/x?group=none", "flat-list"],
    ["/projects/x?category=closed", "flat-list"],
    ["/projects/x?category=all", "flat-list"],
    ["/projects/x?deleted=true&group=none", "trash"],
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
    expect(screen.queryAllByTestId("toolbar-skeleton")).toHaveLength(1);
  });
});

describe("the shared skeletons (T-762)", () => {
  it("draws every row of the list body as the one row a pending group shows", () => {
    const body = render(<IssueListBodySkeleton />);
    // Five rows across the two groups, each the shared row.
    expect(body.getAllByTestId("issue-list-row-skeleton")).toHaveLength(5);
    expect(
      body.container.querySelectorAll("ul > li:not([data-testid])"),
    ).toHaveLength(0);
  });

  it("takes the class that spans a real group's grid", () => {
    const view = render(
      <ul>
        <IssueListRowSkeleton className="col-span-full -mx-3.5" />
      </ul>,
    );
    const row = view.getByTestId("issue-list-row-skeleton");
    expect(row.className).toContain("col-span-full");
    expect(row.getAttribute("aria-hidden")).toBe("true");
  });

  it("holds the place of a row's box where the list can select (T-1156)", () => {
    const view = render(
      <ul>
        <IssueListRowSkeleton select />
        <IssueListRowSkeleton />
      </ul>,
    );
    const [picks, reads] = [...view.container.querySelectorAll("li")];
    const area = picks?.querySelector(".todou-issue-row-select-area");
    expect(look.on(area as Element)).toMatchObject(
      look.words("absolute start-0 ps-3"),
    );
    expect(picks?.className).toContain("relative");
    expect(look.on(picks as Element)).toMatchObject(look.words("ps-9.75"));
    expect(reads?.querySelector(".todou-issue-row-select-area")).toBeNull();
    expect(look.on(reads as Element)).toMatchObject(look.words("px-3"));
  });

  it("bars a row's byline as the ref, then the status's stake and name (T-981)", () => {
    for (const dense of [false, true]) {
      const { container, unmount } = render(
        <IssueRowBars width="w-3/5" dense={dense} />,
      );
      const byline = container.lastElementChild as HTMLElement;
      const [ref, status] = [...byline.children] as HTMLElement[];
      expect(byline.children).toHaveLength(2);
      const bar = ref?.firstElementChild as HTMLElement;
      expect(ref?.children).toHaveLength(1);
      expect(bar.dataset.slot).toBe("skeleton");
      expect(bar.className).toContain("w-12");
      // As the real status: a stake of 4 by 14 px, 7px ahead of its name.
      expect(look.on(status as HTMLElement)).toMatchObject(
        look.words("gap-1.75"),
      );
      expect(look.of(".todou-status-pill")).toMatchObject(
        look.words("gap-1.75"),
      );
      const [dot, name] = [...(status?.children ?? [])] as HTMLElement[];
      expect(status?.children).toHaveLength(2);
      expect(dot?.dataset.slot).toBe("skeleton");
      expect(look.on(dot as HTMLElement)).toMatchObject(
        look.words("h-3.5 w-1 rounded-full"),
      );
      expect(name?.dataset.slot).toBe("skeleton");
      expect(name?.className).toContain("h-3");
      unmount();
    }
  });

  it("draws a comment as the timeline draws one: header, then its lines", () => {
    const two = render(<CommentSkeleton />);
    const comment = two.getByTestId("comment-skeleton");
    expect(comment.getAttribute("aria-hidden")).toBe("true");
    expect(comment.getAttribute("data-slot")).toBe("card");
    const header = two.getByTestId("comment-skeleton-header");
    // The real header: orz's card header with the timeline's own classes.
    expect(header.getAttribute("data-slot")).toBe("card-header");
    expect(look.on(header)).toMatchObject(look.words("items-baseline"));
    for (const own of COMMENT_CARD_HEADER.split(" "))
      expect(header.classList).toContain(own);
    expect(two.getAllByTestId("comment-skeleton-line")).toHaveLength(2);
    two.unmount();

    const three = render(<CommentSkeleton lines={3} />);
    expect(three.getAllByTestId("comment-skeleton-line")).toHaveLength(3);
  });

  const WAITING: [string, ReactElement][] = [
    ...KINDS.map((kind): [string, ReactElement] => [
      kind,
      <PageSkeleton key={kind} kind={kind} />,
    ]),
    ["attachment-frame", <PageSkeleton key="frame" kind="attachment-frame" />],
    [
      "search for something",
      <PageSkeleton key="query" kind="search" params={{ query: true }} />,
    ],
    [
      "cli-auth with a code",
      <PageSkeleton
        key="code"
        kind="cli-auth"
        params={{ cliAuth: "approve" }}
      />,
    ],
    ["user", <UserProfileSkeleton key="user" />],
    ["event", <EventRowSkeleton key="event" />],
  ];

  it.each(WAITING)(
    "answers to no pointer where %s wears a real part's class",
    (_, waiting) => {
      const { container } = render(waiting);
      const parts = [...container.querySelectorAll("[data-loading]")];
      for (const part of parts) {
        const rest = look.on(part);
        expect(rest).not.toHaveProperty("cursor");
        // The wait's own is a fade, which orz gives the outermost box.
        expect(rest).not.toHaveProperty("transition-property");
        expect(look.on(part, { state: ":hover" })).toEqual(rest);
      }
      expect(parts.length).toBeGreaterThan(0);
    },
  );

  /** The token a height is, without what orz falls back to. */
  const heightOf = (el: Element, touch: boolean) =>
    /^var\((--[\w-]+)/.exec(
      look.on(el, { touch, container: 1000 }).height ?? "",
    )?.[1];

  // orz made them all a field's height under a finger, and every bar and row
  // that holds one stood higher than its placeholder from then on.
  it("draws what stands for a control as high as orz's button of its size, under a mouse and under a finger (T-1084)", () => {
    const buttons = render(
      <>
        <Button>Go</Button>
        <Button size="sm">Go</Button>
        <Button size="xs">Go</Button>
      </>,
    );
    const heights = new Map(
      buttons
        .getAllByRole("button")
        .map((el) => [heightOf(el, false), heightOf(el, true)]),
    );
    expect([...heights.keys()]).toEqual([
      "--orz-spacing-control",
      "--orz-spacing-control-sm",
      "--orz-spacing-control-xs",
    ]);
    buttons.unmount();

    const without = [];
    for (const [name, waiting] of WAITING) {
      const { container, unmount } = render(waiting);
      const controls = [
        ...container.querySelectorAll('[class*="control"]'),
      ].filter((el) => heights.has(heightOf(el, false)));
      for (const el of controls) {
        expect(`${name}: ${heightOf(el, true)}`).toBe(
          `${name}: ${heights.get(heightOf(el, false))}`,
        );
      }
      if (controls.length === 0) without.push(name);
      unmount();
    }
    // Neither has a control to stand for.
    expect(without).toEqual(["sections", "event"]);
  });

  // It stands only while a timeline fills in between frames, so no page of
  // look-compare can show it.
  it("draws an event's row 32px high at every width, with no type of its own", () => {
    const view = render(<EventRowSkeleton />);
    const row = view.getByTestId("event-row-skeleton");
    for (const width of [390, 1280]) {
      const drawn = look.on(row, { width });
      expect(drawn).toMatchObject(look.words("h-8 gap-2 py-0 pl-0"));
      expect(drawn).not.toHaveProperty("font-size");
      expect(drawn).not.toHaveProperty("color");
    }
  });

  it("draws as many file rows as it is asked for, and at least one", () => {
    const four = render(<FileTreeSkeleton rows={4} />);
    expect(four.getAllByTestId("file-tree-skeleton-row")).toHaveLength(4);
    four.unmount();
    const none = render(<FileTreeSkeleton rows={0} />);
    expect(none.getAllByTestId("file-tree-skeleton-row")).toHaveLength(1);
  });

  // orz draws a placeholder in the colour of a groove, so one that lies on a
  // groove's floor is drawn as nothing at all in the dark (T-1085).
  it.each(["list", "board", "home", "muted"] as const)(
    "keeps the bars in the %s page's heads apart from the groove they lie in",
    (kind) => {
      const { container } = render(<PageSkeleton kind={kind} />);
      const bars = container.querySelectorAll(
        ".todou-group-header [data-slot=skeleton], .todou-page-skeleton-column-head [data-slot=skeleton]",
      );
      expect(bars.length).toBeGreaterThan(1);
      for (const bar of bars) {
        expect(look.on(bar)).toMatchObject(look.words("bg-tone-3 shadow-none"));
      }
    },
  );

  it("lies the bars of a settings page and of the accounts to pick on blocks (T-1085)", () => {
    const settings = render(<PageSkeleton kind="sections" />);
    for (const section of settings.container.querySelectorAll(
      ".todou-page-skeleton-section",
    )) {
      expect(look.on(section)).toMatchObject(
        look.words("bg-card shadow-raised rounded-surface"),
      );
    }
    settings.unmount();
    const cli = render(<PageSkeleton kind="cli-auth" />);
    const accounts = cli.container.querySelectorAll(
      ".todou-auth-target--kind-account",
    );
    expect(accounts.length).toBeGreaterThan(0);
    for (const row of accounts) partOf(row as HTMLElement, "list-item");
  });

  it("stands the muted page's sections as grooves under their heads and the search page's groups as cards in one, as the pages do (T-884, T-1085)", () => {
    const muted = render(<PageSkeleton kind="muted" />);
    const sections =
      muted.container.querySelectorAll<HTMLElement>("[data-slot=list]");
    expect(sections).toHaveLength(2);
    for (const section of sections) {
      partOf(section, "list");
      expect(section.hasAttribute("data-framed")).toBe(true);
      expect(section.firstElementChild?.classList).toContain(
        "todou-group-header",
      );
    }
    muted.unmount();

    const search = render(<SearchResultsSkeleton />);
    expect(
      look.on(search.getByTestId("search-results-skeleton")),
    ).toMatchObject(look.words("bg-groove p-lip shadow-groove"));
    const groups = search.container.querySelectorAll("[data-slot=card]");
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      const list = group.querySelector("[data-slot=list]") as HTMLElement;
      partOf(list, "list");
      expect(list.hasAttribute("data-framed")).toBe(false);
    }
  });

  it("draws the issue page's description and timeline as comments, each as wide as the column with its author where the real ones have them (T-1161)", () => {
    const view = render(<PageSkeleton kind="detail" />);
    const comments = view.getAllByTestId("comment-skeleton");
    // The description, then two timeline entries.
    expect(comments).toHaveLength(3);
    expect(
      comments[0]?.querySelectorAll('[data-testid="comment-skeleton-line"]'),
    ).toHaveLength(3);
    for (const comment of comments) {
      const entry = comment.parentElement as HTMLElement;
      const author = comment.querySelector(
        ".todou-comment-head .todou-page-skeleton-author",
      ) as HTMLElement;
      for (const width of [390, 1280]) {
        expect(look.on(entry, { width })["margin-left"]).toBe("0");
        expect(look.on(author, { width })).toMatchObject(look.words("size-7"));
      }
    }
  });
});

describe("the search page's pending shape (T-762)", () => {
  it("declares the search shape for its route", () => {
    expect(
      router.routesById["/authed/projects/$slug/search"].options.staticData
        ?.pageSkeleton,
    ).toBe("search");
  });

  it.each([
    ["/search", false],
    ["/search?q=%20", false],
    ["/search?q=skeleton", true],
    ["/search?q=12", true],
  ])("draws %s with results under the box: %s", async (entry, results) => {
    const rootRoute = createRootRoute();
    const searchRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/search",
      component: PagePending,
      validateSearch: (search: Record<string, unknown>) => search,
      staticData: { pageSkeleton: "search" },
    });
    const pendingRouter = createRouter({
      routeTree: rootRoute.addChildren([searchRoute]),
      history: createMemoryHistory({ initialEntries: [entry] }),
    });
    render(<RouterProvider router={pendingRouter} />);
    const root = await screen.findByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe("search");
    expect(screen.queryAllByTestId("search-results-skeleton")).toHaveLength(
      results ? 1 : 0,
    );
  });
});

describe("the CLI's sign-in and the access request's pending shapes (T-762)", () => {
  it("declare their own shapes for their routes", () => {
    expect(router.routesById["/authed/cli-auth"].options.staticData).toEqual({
      pageSkeleton: "cli-auth",
    });
    expect(
      router.routesById["/authed/grant-access"].options.staticData,
    ).toEqual({ pageSkeleton: "grant-access" });
  });

  it.each([
    ["/cli-auth?port=4000&state=s", false],
    ["/cli-auth", true],
    // A link's code is not read, so it is not what is coming.
    ["/cli-auth?code=ABCD2345", true],
  ])("draws %s with a field for the one-time code: %s", async (entry, code) => {
    const rootRoute = createRootRoute();
    const cliAuthRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/cli-auth",
      component: PagePending,
      validateSearch: (search: Record<string, unknown>) => search,
      staticData: { pageSkeleton: "cli-auth" },
    });
    const pendingRouter = createRouter({
      routeTree: rootRoute.addChildren([cliAuthRoute]),
      history: createMemoryHistory({ initialEntries: [entry] }),
    });
    render(<RouterProvider router={pendingRouter} />);
    const root = await screen.findByTestId("page-skeleton");
    expect(root.getAttribute("data-kind")).toBe("cli-auth");
    expect(screen.queryAllByTestId("cli-auth-skeleton-entry")).toHaveLength(
      code ? 1 : 0,
    );
    expect(screen.queryAllByTestId("cli-auth-skeleton-code")).toHaveLength(0);
  });
});
