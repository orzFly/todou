import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, waitFor } from "@testing-library/react";
import type { SpecComments, SpecFiles, SpecInfo } from "@todou/shared";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  ContentWidthContext,
  LayoutContext,
} from "../src/lib/content-width.tsx";
import type { Layout } from "../src/lib/layout.ts";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { SpecViewPage } from "../src/pages/spec-view.tsx";
import { happyDom, renderIssuePage } from "./issue-page.tsx";
import { mockProjectRole } from "./project-role.ts";
import { testQueryClient } from "./render.tsx";

/**
 * The card page and the spec page, laid out by the box they are in rather
 * than by the window (T-904): beside the home page's dock, a 1600px window
 * leaves the page under 900px of it. Every case here is a 1600px window, so
 * what changes from one to the next is the box alone.
 */

vi.mock("@pierre/diffs/react", () => ({
  MultiFileDiff: () => <div data-testid="diff" />,
  File: () => <div data-testid="file-view" />,
  CodeView: () => null,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

/** Where the page stands when it is on its own. */
const ALONE: Layout = {
  sidebar: false,
  collection: null,
  card: null,
  tier: "narrow",
};

/** A card opened from the inbox, beside it (T-936). */
const BESIDE_INBOX: Layout = {
  sidebar: true,
  collection: { kind: "inbox" },
  card: "beside",
  tier: "three",
};

/**
 * A card opened from a project's list, alone where the two do not fit side
 * by side (T-965): the pane still holds the list, out of sight.
 */
const ALONE_OVER_LIST: Layout = {
  sidebar: true,
  collection: { kind: "list", slug: "p" },
  card: "alone",
  tier: "float",
};

/** The providers the shell puts around `<main>` beside the pane. */
function inBox(width: number | null, layout: Layout = ALONE) {
  return (page: ReactNode) => (
    <LayoutContext.Provider value={layout}>
      <ContentWidthContext.Provider value={width}>
        {page}
      </ContentWidthContext.Provider>
    </LayoutContext.Provider>
  );
}

/** The ✕ beside the collection: back to it, named for it, an `X` drawn. */
const closesToInbox = (link: Element) =>
  link.getAttribute("aria-label") === "Back to Inbox" &&
  link.getAttribute("href") === "/" &&
  link.querySelector("svg.lucide-x") !== null;

const statusSections = () =>
  document.querySelectorAll('[data-sidebar-section="status"]');

/** Every back control the two pages draw is a link named "Back to …". */
const backLinks = () =>
  [...document.querySelectorAll("a[aria-label]")].filter((link) =>
    link.getAttribute("aria-label")?.startsWith("Back to"),
  );

describe("the card page in a box", () => {
  it("puts the details behind a button in a box narrower than lg", async () => {
    const view = renderIssuePage(1600, {}, { wrap: inBox(560) });
    await view.findByTestId("issue-title-controls");
    expect(view.container.querySelector("aside")).toBeNull();
    expect(view.getAllByRole("button", { name: "Details" })).not.toHaveLength(
      0,
    );
  });

  it("stands the details beside the timeline in a box from lg up", async () => {
    const view = renderIssuePage(1600, {}, { wrap: inBox(1200) });
    const aside = await view.findByRole("complementary", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(aside.contains(statusSections()[0] as Node)).toBe(true);
    expect(view.queryByTestId("issue-title-controls")).toBeNull();
  });

  it("asks the window where there is no box, as it always has", async () => {
    const view = renderIssuePage(1600);
    const aside = await view.findByRole("complementary", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(aside.contains(statusSections()[0] as Node)).toBe(true);
    expect(view.queryByTestId("issue-title-controls")).toBeNull();
    expect(view.queryByRole("button", { name: "Details" })).toBeNull();
    // The heading's back control and its mirror in the title bar.
    expect(backLinks()).toHaveLength(2);
  });

  it("stands alone as on its own, its arrow back to the list (T-965)", async () => {
    const view = renderIssuePage(
      1600,
      {},
      {
        wrap: inBox(null, ALONE_OVER_LIST),
        entry: "/projects/p/issues/7?from=list",
      },
    );
    const aside = await view.findByRole("complementary", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(aside.contains(statusSections()[0] as Node)).toBe(true);
    // The heading's arrow and its mirror's in the title bar, no ✕.
    expect(backLinks()).toHaveLength(2);
    for (const link of backLinks()) {
      expect(link.getAttribute("aria-label")).toBe("Back to Issues");
      expect(link.getAttribute("href")).toBe("/projects/p");
      expect(link.querySelector("svg.lucide-x")).toBeNull();
    }
  });

  it("closes with a ✕ instead of a back arrow beside the collection (T-936)", async () => {
    const view = renderIssuePage(1600, {}, { wrap: inBox(1200, BESIDE_INBOX) });
    await view.findByRole("complementary", { name: "Details" });
    expect(view.getByTestId("issue-title-block")).toBeTruthy();
    // The heading's ✕ and its mirror's in the title bar.
    expect(backLinks()).toHaveLength(2);
    expect(backLinks().every(closesToInbox)).toBe(true);
  });
});

const AUTHOR = {
  id: 1,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

function mockSpec() {
  const files = [
    { path: "a.md", body: "# A\n" },
    { path: "b.md", body: "# B\n" },
  ];
  const info: SpecInfo = {
    current_version: 1,
    current_version_cursor: "c1",
    review_status: "unreviewed",
    unresolved_comments: 0,
    unresolved_carried_comments: 0,
    files: files.map((f) => ({ path: f.path, size: f.body.length })),
    versions: [
      {
        number: 1,
        author: AUTHOR,
        message: "v1",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
  };
  mockProjectRole();
  vi.spyOn(api, "getSpec").mockResolvedValue(info);
  vi.spyOn(api, "getSpecFiles").mockResolvedValue({
    version: 1,
    files: files.map((f) => ({ ...f, size: f.body.length })),
  } satisfies SpecFiles);
  vi.spyOn(api, "getSpecComments").mockResolvedValue({
    current_version: 1,
    items: [],
  } satisfies SpecComments);
  vi.spyOn(api, "getReferenceConfig").mockResolvedValue({
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
}

function renderSpecPage(wrap: (page: ReactNode) => ReactNode) {
  happyDom.happyDOM.setViewport({ width: 1600 });
  mockSpec();
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    component: SpecViewPage,
    validateSearch: parseSpecSearch,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([issueRoute, specRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: ["/projects/demo/issues/1/spec"],
    }),
    defaultPendingMs: 0,
  });
  return render(
    <QueryClientProvider client={testQueryClient()}>
      {wrap(<RouterProvider router={router} />)}
    </QueryClientProvider>,
  );
}

describe("the spec page in a box", () => {
  it("puts the files behind a button in a box narrower than lg", async () => {
    const view = renderSpecPage(inBox(560));
    await view.findByRole("button", { name: /finish review/i });
    expect(view.queryByRole("navigation", { name: "Files" })).toBeNull();
    expect(view.getByRole("button", { name: "Files" })).toBeTruthy();
  });

  it("stands the files beside the document in a box from lg up", async () => {
    const view = renderSpecPage(inBox(1200));
    await view.findByRole("button", { name: /finish review/i });
    expect(view.getByRole("navigation", { name: "Files" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Files" })).toBeNull();
  });

  it("asks the window where there is no box, as it always has", async () => {
    const view = renderSpecPage(inBox(null));
    await view.findByRole("button", { name: /finish review/i });
    expect(view.getByRole("navigation", { name: "Files" })).toBeTruthy();
    expect(backLinks()).toHaveLength(1);
  });

  it("goes back to its card alone over the collection, as on its own (T-965)", async () => {
    const view = renderSpecPage(inBox(null, ALONE_OVER_LIST));
    await view.findByRole("button", { name: /finish review/i });
    expect(view.getByRole("navigation", { name: "Files" })).toBeTruthy();
    expect(backLinks()).toHaveLength(1);
    expect(backLinks()[0]?.querySelector("svg.lucide-x")).toBeNull();
  });

  it("closes with a ✕ beside the collection, and keeps the card's ref (T-936)", async () => {
    const view = renderSpecPage(inBox(1200, BESIDE_INBOX));
    await view.findByRole("button", { name: /finish review/i });
    expect(backLinks()).toHaveLength(1);
    expect(backLinks().every(closesToInbox)).toBe(true);
    // Merged into the back control elsewhere, the ref stands on its own here.
    await waitFor(() => expect(view.getByText("T-1")).toBeTruthy());
  });
});
