import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import type { Me, ReferenceConfig, Status } from "@todou/shared";
import postcss from "postcss";
import { Suspense } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { windowArea } from "../src/components/layout/window-scrollbar.tsx";
import { PageSkeleton } from "../src/components/page-skeleton.tsx";
import { AppShell } from "../src/components/shell.tsx";
import { BoardRoute } from "../src/pages/board.tsx";
import { pageOnItsOwn, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();
/**
 * happy-dom performs no layout, so nothing here can see a scrollbar. What it
 * can hold is the structural rule the fix rests on: inside `<main>` the board
 * takes its size from its parent, never from the viewport. A viewport unit
 * does not subtract the scrollbar the other axis is spending, which is how two
 * page-level scrollbars used to keep each other alive.
 */
const VIEWPORT_UNIT = /\b\d+(?:\.\d+)?[dsl]?v(?:w|h|i|b|min|max)\b/;

function viewportSized(root: HTMLElement): string[] {
  const hits: string[] = [];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (!(el instanceof HTMLElement)) continue;
    if (VIEWPORT_UNIT.test(el.className)) hits.push(el.className);
    if (el.style.height !== "") hits.push(`style.height=${el.style.height}`);
  }
  return hits;
}

const BOARD_STATUSES: Status[] = [
  {
    id: 1,
    name: "Todo",
    color: "#123456",
    category: "open",
    position: 1,
    is_default: true,
    remind_once: false,
  },
  {
    id: 2,
    name: "Next",
    color: "#a855f7",
    category: "open",
    position: 2,
    is_default: false,
    remind_once: false,
  },
];

function boardTree() {
  const client = testQueryClient();
  client.setQueryData(statusesQuery("p").queryKey, BOARD_STATUSES);
  for (const status of BOARD_STATUSES) {
    client.setQueryData(boardColumnQuery("p", status.id).queryKey, {
      items: [],
      next_cursor: null,
    });
  }
  client.setQueryData(referenceConfigQuery("p").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  } satisfies ReferenceConfig);

  // BoardRoute reads its params strictly from "/authed/projects/$slug", so the
  // shim tree needs that same pathless "authed" id.
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const boardRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "board",
    component: () => (
      <Suspense fallback={<div>loading board</div>}>
        <BoardRoute />
      </Suspense>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([boardRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/board"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("the board takes its size from its parent", () => {
  it("draws no viewport-sized element in the skeleton", async () => {
    const view = render(<PageSkeleton kind="board" />);
    await screen.findByTestId("page-skeleton");
    expect(viewportSized(view.container)).toEqual([]);
  });

  it("draws no viewport-sized element in the board itself", async () => {
    const view = boardTree();
    await screen.findByTestId("column-Todo");
    expect(viewportSized(view.container)).toEqual([]);
  });
});

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: true,
  created_at: "2026-01-01T00:00:00Z",
};

/**
 * These pin the classes down and nothing more: that they produce a page which
 * does not scroll was read in a real browser, and neither check stands in for
 * the other.
 */
describe("the shell's box follows the route", () => {
  // The collections the pane draws for a collection's route ask the server;
  // these cases are about the boxes, so the answers never come.
  afterEach(() => vi.unstubAllGlobals());

  function renderShell(
    fillsViewport: boolean,
    path = "/page",
    staticData: { chromeless?: boolean } = {},
    search = "",
  ) {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const authedRoute = createRoute({
      getParentRoute: () => rootRoute,
      id: "authed",
      component: () => (
        <AppShell me={me}>
          <Outlet />
        </AppShell>
      ),
    });
    const pageRoute = createRoute({
      getParentRoute: () => authedRoute,
      // Not home or a collection, which the pane holds (T-904, T-936).
      path,
      staticData: { ...staticData, ...(fillsViewport && { fillsViewport }) },
      component: () => <div>page</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([authedRoute.addChildren([pageRoute])]),
      history: createMemoryHistory({ initialEntries: [path + search] }),
    });
    return render(
      <QueryClientProvider client={testQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  }

  it("tops the page with orz's masthead, the page in no frame (UI-522)", async () => {
    const view = renderShell(false);
    await screen.findByText("page");
    expect(
      view.container.querySelector('header[data-slot="masthead"]'),
    ).not.toBeNull();
    const main = view.container.querySelector("main") as HTMLElement;
    expect(main.closest('[data-slot="pane"]')).toBeNull();
  });

  it("gives a chromeless page no masthead", async () => {
    const view = renderShell(false, "/page", { chromeless: true });
    await screen.findByText("page");
    expect(view.container.querySelector("[data-chromeless]")).not.toBeNull();
    expect(view.container.querySelector('[data-slot="masthead"]')).toBeNull();
  });

  it("hands a filling route the leftover height and the full width", async () => {
    const view = renderShell(true);
    await screen.findByText("page");
    const main = view.container.querySelector("main") as HTMLElement;
    expect(main.className).toContain("flex-1");
    expect(look.on(main)).not.toHaveProperty("max-width");
  });

  it("hands a filling route one surface to the window's edges, the paper every page is on (T-914, T-1085)", async () => {
    const view = renderShell(true);
    await screen.findByText("page");
    const main = view.container.querySelector("main") as HTMLElement;
    expect(look.on(main)).toMatchObject(look.words("bg-background"));
    // What Tailwind's reset leaves an element with.
    for (const side of ["top", "right", "bottom", "left"]) {
      expect(look.on(main)[`padding-${side}`]).toBe("0");
    }
    expect(main.hasAttribute("data-fills-viewport")).toBe(true);
  });

  it("draws the paper's pinned corner only beside a sidebar (T-1085)", async () => {
    const corner = (view: { container: HTMLElement }) =>
      view.container.querySelector(".todou-page-corner");
    const insights = "/projects/$slug/insights";
    const paned = renderShell(false, insights);
    await screen.findByText("page");
    const main = paned.container.querySelector("main") as HTMLElement;
    const paper = main.parentElement as HTMLElement;
    expect(look.on(paper)).toMatchObject(look.words("bg-background"));
    // Over the sticky sidebar, whose last pixel the seam stands on.
    expect(paper.className.split(" ")).toContain("relative");
    expect(paper.firstElementChild).toBe(corner(paned));
    expect(look.on(corner(paned) as Element, {}, "::before")).toHaveProperty(
      "background-image",
    );
    paned.unmount();

    pageOnItsOwn();
    const alone = renderShell(false, insights);
    await screen.findByText("page");
    expect(corner(alone)).toBeNull();
    expect(
      look.on(alone.container.querySelector(".todou-page") as Element),
    ).toMatchObject(look.words("bg-background"));
  });

  it("lays a card and the collection beside it on one sheet, the card right after the rows (T-1112)", async () => {
    pageOnItsOwn(2300);
    const view = renderShell(
      false,
      "/projects/$slug/issues/$number",
      {},
      "?from=list",
    );
    await screen.findByText("page");
    const main = view.container.querySelector("main") as HTMLElement;
    const paper = main.parentElement as HTMLElement;
    expect(look.on(paper)).toMatchObject(look.words("bg-background"));
    // The seam along the top, and none on the side of the collection.
    expect(look.on(paper)["box-shadow"].replace(/\s+/g, " ")).toBe(
      "0 -1px 0 0 var(--orz-color-seam), 0 2px 0 0 var(--orz-background)",
    );
    const corner = view.container.querySelector(".todou-page-corner");
    expect(look.on(corner as Element, {}, "::before").content).toBe("none");
    // What is left over in a wide window is all on the card's right.
    expect(look.on(main)).toMatchObject(look.words("max-w-6xl"));
    expect(main.className.split(" ")).not.toContain("mx-auto");
    // 36px from the rows to the card, most of them the column's.
    const rows = view.container.querySelector("[data-pane-collection]");
    expect(look.on(rows as Element)).toMatchObject(look.words("pr-6.5"));
    expect(look.on(main)).toMatchObject(look.words("pl-2.75"));
  });

  // happy-dom lays nothing out, and orz's bar draws none where the browser's
  // could not be hidden: when it shows is read in `page-scrollbar-smoke`.
  it("draws one scrollbar for the window, over the paper where a sidebar stands beside it (T-1112)", async () => {
    const bars = (view: { container: HTMLElement }) =>
      view.container.querySelectorAll('[data-slot="page-scrollbar"]');
    const paned = renderShell(false, "/projects/$slug/insights");
    await screen.findByText("page");
    expect(bars(paned)).toHaveLength(1);
    expect(windowArea.current).toBe(
      paned.container.querySelector("main")?.parentElement,
    );
    paned.unmount();
    expect(windowArea.current).toBeNull();

    // A board scrolls by itself, and the paper under it holds nothing.
    const board = renderShell(true, "/projects/$slug/board");
    await screen.findByText("page");
    expect(windowArea.current).toBeNull();
    board.unmount();

    const chromeless = renderShell(false, "/page", { chromeless: true });
    await screen.findByText("page");
    expect(bars(chromeless)).toHaveLength(0);
  });

  it("leaves the window's scrollbar to a look that draws the browser's (T-1112)", async () => {
    document.documentElement.dataset.skin = "luna-desk";
    onTestFinished(() => {
      delete document.documentElement.dataset.skin;
    });
    const view = renderShell(false, "/projects/$slug/insights");
    await screen.findByText("page");
    expect(
      view.container.querySelector('[data-slot="page-scrollbar"]'),
    ).toBeNull();
  });

  it("leaves the list's paper room for its seam under the header (T-1085)", async () => {
    const view = renderShell(false, "/");
    await screen.findByText("page");
    const pane = view.container.querySelector("[data-vt='collection']");
    expect(look.on(pane as Element, { width: 1280 })).toMatchObject(
      look.words("mt-0.5"),
    );
  });

  // Chromium paints a colour under a gutter and no image, so with a gradient
  // the strip beside the page was the browser's own white, or black (T-1085).
  it("paints the scrollbar's gutter in a colour and no image", () => {
    const sheet = postcss.parse(
      readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8"),
    );
    const grounds: string[] = [];
    sheet.walkDecls(/^background(?:-image|-color)?$/, (node) => {
      const rule = node.parent;
      if (rule?.type !== "rule") return;
      const { selector } = rule as postcss.Rule;
      if (/^(?:html|:root|body)\b(?!.*\s)/.test(selector)) {
        grounds.push(node.value);
      }
    });
    expect(grounds).toEqual(["var(--orz-background)"]);
  });

  it("keeps every other route in the centred column", async () => {
    const view = renderShell(false);
    await screen.findByText("page");
    const main = view.container.querySelector("main") as HTMLElement;
    expect(look.on(main)).toMatchObject(look.words("mx-auto max-w-6xl"));
    expect(main.hasAttribute("data-fills-viewport")).toBe(false);
  });

  it("gives home's pane the whole width, `<main>` none (T-904, T-936)", async () => {
    // Home's own route id: a pathless `authed` route and `/` under it.
    const view = renderShell(false, "/");
    await screen.findByText("page");
    const pane = view.container.querySelector("[data-pane]") as HTMLElement;
    expect(pane.querySelector('[data-vt="collection"]')?.className).toContain(
      "flex-1",
    );
    expect(pane.hasAttribute("data-fills-viewport")).toBe(false);
    const main = view.container.querySelector("main") as HTMLElement;
    // In the card's column, which is hidden; the boxes between are none.
    expect(main.closest(".hidden")).not.toBeNull();
  });

  it("stands the board in the pane, a column to the window's foot, and lets `<main>` go (T-936)", async () => {
    // The board's own route id, whose `fillsViewport` the pane now answers.
    const view = renderShell(true, "/projects/$slug/board");
    await screen.findByText("page");
    const column = view.container.querySelector(
      '[data-pane] [data-pane-collection="board"]',
    ) as HTMLElement;
    expect(look.on(column)).toMatchObject(look.words("p-0"));
    // No ground of its own: it lies on the pane's paper, as the list does.
    expect(look.on(column)).not.toHaveProperty("background-color");
    expect(column.className.split(" ")).toContain("flex-1");
    expect(column.parentElement?.className.split(" ")).toContain("flex-1");
    expect(
      view.container
        .querySelector("[data-pane]")
        ?.hasAttribute("data-fills-viewport"),
    ).toBe(true);
    const main = view.container.querySelector("main") as HTMLElement;
    expect(main.hasAttribute("data-fills-viewport")).toBe(false);
    expect(main.closest(".hidden")).not.toBeNull();
  });

  it("gives the gutter back to the page under a card opened from the board", async () => {
    const view = renderShell(
      false,
      "/projects/$slug/issues/$number",
      {},
      "?from=board",
    );
    await screen.findByText("page");
    const pane = view.container.querySelector("[data-pane]") as HTMLElement;
    expect(pane.className.split(" ")).toContain("hidden");
    expect(view.container.querySelector("[data-fills-viewport]")).toBeNull();
  });

  it("fills the viewport with the board where the window has no room for the pane", async () => {
    pageOnItsOwn();
    const view = renderShell(true, "/projects/$slug/board");
    await screen.findByText("page");
    expect(view.container.querySelector("[data-pane]")).toBeNull();
    const main = view.container.querySelector("main") as HTMLElement;
    expect(main.hasAttribute("data-fills-viewport")).toBe(true);
  });
});
