import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  CardLink,
  SpecLink,
  useCardSearch,
} from "../src/components/shared/card-link.tsx";
import { SpecCommentAnchorCard } from "../src/components/timeline/spec-comment-card.tsx";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";
import { AppContent, testQueryClient } from "./render.tsx";

/** A link to the card the page is of, and one to a place on it. */
function OwnLinks() {
  return (
    <>
      <CardLink slug="alpha" number={1}>
        this card
      </CardLink>
      <CardLink slug="alpha" number={1} hash="comment-9">
        its comment
      </CardLink>
      <SpecLink slug="alpha" number={1} hash="comment-9">
        its spec's comment
      </SpecLink>
    </>
  );
}

function SearchProbe() {
  const cardSearch = useCardSearch();
  return <output>{JSON.stringify(cardSearch())}</output>;
}

function Links() {
  return (
    <>
      <CardLink slug="alpha" number={2}>
        same project
      </CardLink>
      <CardLink slug="beta" number={3}>
        other project
      </CardLink>
      <CardLink slug="alpha" number={4} hash="comment-9">
        with a hash
      </CardLink>
      <CardLink slug="beta" number={5} from="board">
        explicit
      </CardLink>
      <SpecLink slug="alpha" number={2} search={{ v: 3 }}>
        same spec
      </SpecLink>
      <SpecLink slug="beta" number={3}>
        other spec
      </SpecLink>
      <SearchProbe />
    </>
  );
}

/** The card and spec routes as the app spells them, with their own parsers. */
function renderAt(entry: string, Page: () => ReactNode = Links) {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: Page,
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  const listRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>) => search,
    component: Page,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    validateSearch: parseViewerSearch,
    component: Page,
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    validateSearch: parseSpecSearch,
    component: Page,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      projectRoute.addChildren([listRoute, issueRoute, specRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  render(
    <AppContent>
      <QueryClientProvider client={testQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContent>,
  );
  return router;
}

const href = async (name: string) =>
  (await screen.findByRole("link", { name })).getAttribute("href");

/**
 * Where a plain click on the link named `name` lands, starting at `entry`.
 * A click leaves the page, so each one starts from a fresh render.
 */
async function landing(
  entry: string,
  name: string,
  Page: () => ReactNode = Links,
) {
  cleanup();
  const router = renderAt(entry, Page);
  fireEvent.click(await screen.findByRole("link", { name }));
  await waitFor(() => expect(router.state.location.href).not.toBe(entry));
  return router.state.location.href;
}

const probe = () => document.querySelector("output")?.textContent;

describe("CardLink and SpecLink (T-936, T-963)", () => {
  it("tells a screen reader of this page, and not of a place on it (T-1165)", async () => {
    renderAt("/projects/alpha/issues/1", OwnLinks);
    const current = async (name: string) =>
      (await screen.findByText(name)).getAttribute("aria-current");
    expect(await current("this card")).toBe("page");
    expect(await current("its comment")).toBeNull();
    expect(await current("its spec's comment")).toBeNull();
  });

  // The collection follows the card to its project (T-965): another
  // project's card opens beside that project's list.
  it("keep a list's from for every project's cards", async () => {
    const entry = "/projects/alpha/issues/1?from=list";
    renderAt(entry);
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(await href("other project")).toBe("/projects/beta/issues/3");
    expect(await href("with a hash")).toBe(
      "/projects/alpha/issues/4#comment-9",
    );
    expect(await href("same spec")).toBe("/projects/alpha/issues/2/spec?v=3");
    expect(await href("other spec")).toBe("/projects/beta/issues/3/spec");
    expect(probe()).toBe('{"from":"list"}');
    expect(await landing(entry, "same project")).toBe(
      "/projects/alpha/issues/2?from=list",
    );
    expect(await landing(entry, "other project")).toBe(
      "/projects/beta/issues/3?from=list",
    );
    expect(await landing(entry, "with a hash")).toBe(
      "/projects/alpha/issues/4?from=list#comment-9",
    );
    expect(await landing(entry, "same spec")).toBe(
      "/projects/alpha/issues/2/spec?v=3&from=list",
    );
    expect(await landing(entry, "other spec")).toBe(
      "/projects/beta/issues/3/spec?from=list",
    );
  });

  it("keep a board's from for every project's cards", async () => {
    const entry = "/projects/alpha/issues/1?from=board";
    renderAt(entry);
    expect(await href("other project")).toBe("/projects/beta/issues/3");
    expect(probe()).toBe('{"from":"board"}');
    expect(await landing(entry, "other project")).toBe(
      "/projects/beta/issues/3?from=board",
    );
  });

  it("take an explicit from over the one on screen", async () => {
    const entry = "/projects/alpha/issues/1?from=list";
    renderAt(entry);
    expect(await href("explicit")).toBe("/projects/beta/issues/5");
    expect(await landing(entry, "explicit")).toBe(
      "/projects/beta/issues/5?from=board",
    );
  });

  it("keep the inbox's from in every project, from the spec page too", async () => {
    const entry = "/projects/alpha/issues/1/spec?from=inbox";
    renderAt(entry);
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(await href("other project")).toBe("/projects/beta/issues/3");
    expect(await href("other spec")).toBe("/projects/beta/issues/3/spec");
    expect(probe()).toBe('{"from":"inbox"}');
    expect(await landing(entry, "same project")).toBe(
      "/projects/alpha/issues/2?from=inbox",
    );
    expect(await landing(entry, "other project")).toBe(
      "/projects/beta/issues/3?from=inbox",
    );
    expect(await landing(entry, "other spec")).toBe(
      "/projects/beta/issues/3/spec?from=inbox",
    );
  });

  it("hand nothing on from a card whose from is not one of the three", async () => {
    const entry = "/projects/alpha/issues/1?from=nonsense";
    renderAt(entry);
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(probe()).toBe("{}");
    expect(await landing(entry, "same project")).toBe(
      "/projects/alpha/issues/2",
    );
  });

  it("read a from on a page that is not a card as nothing", async () => {
    const entry = "/projects/alpha?from=list";
    renderAt(entry);
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(await href("explicit")).toBe("/projects/beta/issues/5");
    expect(await landing(entry, "same project")).toBe(
      "/projects/alpha/issues/2",
    );
    expect(await landing(entry, "explicit")).toBe(
      "/projects/beta/issues/5?from=board",
    );
  });

  it("leave a modified or middle click to the browser, which opens the href", async () => {
    const entry = "/projects/alpha/issues/1?from=list";
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      cleanup();
      const router = renderAt(entry);
      const link = await screen.findByRole("link", { name: "same project" });
      expect(fireEvent.click(link, init), JSON.stringify(init)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(router.history.location.href).toBe(entry);
      expect(router.state.location.href).toBe(entry);
    }
  });

  it("leave from off a spec comment's file name too, and put it on its click", async () => {
    const entry = "/projects/alpha/issues/1?from=list";
    const Anchor = () => (
      <SpecCommentAnchorCard
        slug="alpha"
        issueNumber={1}
        commentId={7}
        component={{
          type: "spec_comment",
          anchor: {
            path: "design.md",
            version: 2,
            line_start: 3,
            line_end: 3,
            col_start: null,
            col_end: null,
            quote: "line three",
          },
        }}
        resolvedAt={null}
        canResolve={false}
      />
    );
    renderAt(entry, Anchor);
    expect(await href("design.md")).toBe(
      "/projects/alpha/issues/1/spec?file=design.md&v=2",
    );
    expect(await landing(entry, "design.md", Anchor)).toBe(
      "/projects/alpha/issues/1/spec?file=design.md&v=2&from=list",
    );
  });
});
