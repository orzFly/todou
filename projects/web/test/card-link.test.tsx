import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CardLink,
  SpecLink,
  useCardSearch,
} from "../src/components/shared/card-link.tsx";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";

function SearchProbe({ slug }: { slug: string }) {
  const cardSearch = useCardSearch();
  return <output data-slug={slug}>{JSON.stringify(cardSearch(slug))}</output>;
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
      <SearchProbe slug="alpha" />
      <SearchProbe slug="beta" />
    </>
  );
}

/** The card and spec routes as the app spells them, with their own parsers. */
function renderAt(entry: string) {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: Links,
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  const listRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>) => search,
    component: Links,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    validateSearch: parseViewerSearch,
    component: Links,
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    validateSearch: parseSpecSearch,
    component: Links,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      projectRoute.addChildren([listRoute, issueRoute, specRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  render(<RouterProvider router={router} />);
}

const href = async (name: string) =>
  (await screen.findByRole("link", { name })).getAttribute("href");

const probe = (slug: string) =>
  document.querySelector(`output[data-slug="${slug}"]`)?.textContent;

describe("CardLink and SpecLink (T-936)", () => {
  it("keep a list's from for its own project's cards and drop it elsewhere", async () => {
    renderAt("/projects/alpha/issues/1?from=list");
    expect(await href("same project")).toBe(
      "/projects/alpha/issues/2?from=list",
    );
    expect(await href("other project")).toBe("/projects/beta/issues/3");
    expect(await href("with a hash")).toBe(
      "/projects/alpha/issues/4?from=list#comment-9",
    );
    expect(await href("same spec")).toBe(
      "/projects/alpha/issues/2/spec?v=3&from=list",
    );
    expect(await href("other spec")).toBe("/projects/beta/issues/3/spec");
    expect(probe("alpha")).toBe('{"from":"list"}');
    expect(probe("beta")).toBe("{}");
  });

  it("take an explicit from over the one on screen", async () => {
    renderAt("/projects/alpha/issues/1?from=list");
    expect(await href("explicit")).toBe("/projects/beta/issues/5?from=board");
  });

  it("keep the inbox's from in every project, from the spec page too", async () => {
    renderAt("/projects/alpha/issues/1/spec?from=inbox");
    expect(await href("same project")).toBe(
      "/projects/alpha/issues/2?from=inbox",
    );
    expect(await href("other project")).toBe(
      "/projects/beta/issues/3?from=inbox",
    );
    expect(await href("other spec")).toBe(
      "/projects/beta/issues/3/spec?from=inbox",
    );
    expect(probe("beta")).toBe('{"from":"inbox"}');
  });

  it("hand nothing on from a card whose from is not one of the three", async () => {
    renderAt("/projects/alpha/issues/1?from=nonsense");
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(probe("alpha")).toBe("{}");
  });

  it("read a from on a page that is not a card as nothing", async () => {
    renderAt("/projects/alpha?from=list");
    expect(await href("same project")).toBe("/projects/alpha/issues/2");
    expect(await href("explicit")).toBe("/projects/beta/issues/5?from=board");
  });
});
