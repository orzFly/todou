import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import type { Project, SpecInfo } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { SpecRouteError } from "../src/pages/issue-route-error.tsx";
import {
  ProjectLayout,
  ProjectRouteError,
} from "../src/pages/project-layout.tsx";
import { SpecViewPage } from "../src/pages/spec-view.tsx";
import { currentMarks } from "./current-marks.ts";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { testQueryClient } from "./render.tsx";

// The real diff renders into a shadow root happy-dom cannot lay out, and no
// assertion here reaches the diff itself.
vi.mock("@pierre/diffs/react", () => ({
  MultiFileDiff: () => <div data-testid="diff" />,
  File: () => <div data-testid="file-view" />,
  CodeView: () => null,
}));

const AUTHOR = {
  id: 1,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const project = (slug: string): Project => ({
  id: slug === "a" ? 1 : 2,
  slug,
  name: slug,
  description: "",
  created_at: "2026-08-01T00:00:00.000Z",
  former_slugs: [],
});

const SPEC: SpecInfo = {
  current_version: 1,
  current_version_cursor: "c1",
  review_status: "unreviewed",
  unresolved_comments: 0,
  unresolved_carried_comments: 0,
  files: [{ path: "design.md", size: 7 }],
  versions: [
    {
      number: 1,
      author: AUTHOR,
      message: "v1",
      created_at: "2026-01-01T00:00:00Z",
    },
  ],
};

const FILES = { version: 1, files: [{ path: "design.md", body: "Alpha.\n" }] };
const REF_CONFIG = { format: { prefix: "T", history: [] }, autolinks: [] };

/** Marks the boundary above the project layer, which nothing is to reach. */
const ABOVE = "handled above the project layer";
const FAILED = "Couldn't load this page";
const SPEC_MISS = "This spec does not exist, or you do not have access to it";

type Reply = [status: number, body: unknown];

const NOT_FOUND: Reply = [
  404,
  { error: { code: "not_found", message: "not found" } },
];

/**
 * Answers from `table`, everything else 404. Stubbed at `fetch` rather than
 * at the api module so the real `errorFromBody` runs — a spied method could
 * only reject with a hand-built error, and which class it is is the thing
 * under test.
 */
function stubFetch(table: Record<string, Reply>): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const [status, body] = table[url] ?? NOT_FOUND;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

/** Everything a spec page at `slug`/`number` reads, all 200. */
const specServed = (slug: string, number: number): Record<string, Reply> => ({
  [`/api/projects/${slug}`]: [200, project(slug)],
  [`/api/projects/${slug}/issues/${number}`]: [
    200,
    { number, title: "a card with a spec" },
  ],
  [`/api/projects/${slug}/issues/${number}/spec`]: [200, SPEC],
  [`/api/projects/${slug}/issues/${number}/spec/files`]: [200, FILES],
  [`/api/projects/${slug}/issues/${number}/spec/comments`]: [
    200,
    { current_version: 1, items: [] },
  ],
  [`/api/projects/${slug}/references/config`]: [200, REF_CONFIG],
  [`/api/projects/${slug}/members`]: [200, []],
  "/api/me": [200, { id: 1, login: "bot-one", name: "Bot One" }],
});

/**
 * The real project layer and both real error boundaries over the real spec
 * page. The pathless "authed" id has to be here: `ProjectLayout` reads its
 * params from "/authed/projects/$slug" and throws without it.
 */
function renderAt(url: string) {
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    errorComponent: () => <div>{ABOVE}</div>,
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
    component: ProjectLayout,
    errorComponent: ProjectRouteError,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => <div>issue page</div>,
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    component: SpecViewPage,
    validateSearch: parseSpecSearch,
    errorComponent: SpecRouteError,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([issueRoute, specRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultPendingMs: 0,
  });
  render(
    <QueryClientProvider client={testQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an old spec deep link (T-245)", () => {
  it("follows the move instead of crashing the router", async () => {
    stubFetch({
      ...specServed("b", 7),
      "/api/projects/a": [200, project("a")],
      "/api/projects/a/issues/1/spec": [
        301,
        { moved_to: { slug: "b", number: 7 } },
      ],
    });
    const router = renderAt("/projects/a/issues/1/spec");

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/b/issues/7/spec"),
    );
    // The screen this card removes: the spec route is a sibling of the issue
    // route, so before it there was no boundary between a MovedError and the
    // router's own crash handler.
    expect(screen.queryByText(ABOVE)).toBeNull();
  });

  it("pins the destination's current version when the address names none", async () => {
    stubFetch({
      ...specServed("b", 7),
      "/api/projects/b/issues/7/spec": [200, { ...SPEC, current_version: 2 }],
      "/api/projects/b/issues/7/spec/files?version=2": [
        200,
        { ...FILES, version: 2 },
      ],
      "/api/projects/a": [200, project("a")],
      "/api/projects/a/issues/1/spec": [
        301,
        { moved_to: { slug: "b", number: 7 } },
      ],
    });
    const router = renderAt("/projects/a/issues/1/spec");

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/b/issues/7/spec"),
    );
    await waitFor(() => expect(router.state.location.search).toEqual({ v: 2 }));
  });

  it("carries every search parameter across verbatim", async () => {
    stubFetch({
      ...specServed("b", 7),
      "/api/projects/a": [200, project("a")],
      "/api/projects/a/issues/1/spec": [
        301,
        { moved_to: { slug: "b", number: 7 } },
      ],
    });
    const router = renderAt(
      "/projects/a/issues/1/spec?v=1&file=design.md&compare=1&view=source",
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/b/issues/7/spec"),
    );
    // None of the four is project-scoped — a move keeps spec version numbers
    // and leaves file paths alone — so all four survive the jump unchanged.
    expect(router.state.location.search).toEqual({
      v: 1,
      file: "design.md",
      compare: 1,
      view: "source",
    });
  });

  it("shows the tombstone to a reader who cannot see the destination", async () => {
    stubFetch({
      "/api/me": [200, { id: 1, login: "bot-one", name: "Bot One" }],
      "/api/projects/a": [200, project("a")],
      "/api/projects/a/issues/1": [200, { number: 1, title: "a card" }],
      "/api/projects/a/issues/1/spec": [
        410,
        { moved: true, title: "A spec that went out of reach" },
      ],
    });
    const router = renderAt("/projects/a/issues/1/spec");

    expect(
      hasEmptyStateIcon(
        await screen.findByText(
          "This issue moved to a project you do not have access to.",
        ),
      ),
    ).toBe(true);
    expect(
      currentMarks(screen.getByRole("link", { name: "All projects" })),
    ).toEqual(["All projects", null, null]);
    expect(router.state.location.pathname).toBe("/projects/a/issues/1/spec");
  });

  it("answers a 404 in its own words, without navigating", async () => {
    // Reached through the file read, not through `/spec` itself: specQuery
    // maps its own 404 to null so a spec-less card shows the page's empty
    // state, which leaves this branch for a spec that vanished under way.
    stubFetch({
      ...specServed("a", 1),
      "/api/projects/a/issues/1/spec/files": NOT_FOUND,
    });
    const router = renderAt("/projects/a/issues/1/spec");

    expect(hasEmptyStateIcon(await screen.findByText(SPEC_MISS))).toBe(true);
    expect(
      currentMarks(screen.getByRole("link", { name: "All projects" })),
    ).toEqual(["All projects", null, null]);
    expect(screen.queryByText(ABOVE)).toBeNull();
    expect(router.state.location.pathname).toBe("/projects/a/issues/1/spec");
  });

  it("reaches a reader of the destination alone as well", async () => {
    // This reader cannot read project a at all, so the project query 404s
    // beside the redirect. It lands anyway: the spec page suspends on its
    // own query, and the boundary that catches the MovedError sits below the
    // project layer. So this route needs no `resolvesProjectMiss` opt-in of
    // the kind T-244 gave the issue route, whose page reads project-scoped
    // queries the spec page does not.
    stubFetch({
      ...specServed("b", 7),
      "/api/projects/a": NOT_FOUND,
      "/api/projects/a/issues/1/spec": [
        301,
        { moved_to: { slug: "b", number: 7 } },
      ],
    });
    const router = renderAt("/projects/a/issues/1/spec");

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/b/issues/7/spec"),
    );
    expect(
      screen.queryByText(
        "This project does not exist, or you do not have access to it",
      ),
    ).toBeNull();
  });

  it("says a read failed some other way, and not that there is no spec (T-1247)", async () => {
    stubFetch({
      ...specServed("a", 1),
      "/api/projects/a/issues/1/spec": [
        500,
        { error: { code: "internal", message: "x" } },
      ],
    });
    renderAt("/projects/a/issues/1/spec");

    await screen.findByText(FAILED);
    expect(screen.queryByText(ABOVE)).toBeNull();
    expect(screen.queryByText(SPEC_MISS)).toBeNull();
  });

  it("does not call a programming TypeError from the files reader a failed read of the spec", async () => {
    stubFetch(specServed("a", 1));
    vi.spyOn(api, "getSpecFiles").mockRejectedValue(
      new TypeError("Cannot read properties of undefined (reading 'version')"),
    );
    renderAt("/projects/a/issues/1/spec");

    await screen.findByText(FAILED);
    expect(screen.queryByText(ABOVE)).toBeNull();
    expect(screen.queryByText("Couldn't load this spec")).toBeNull();
  });
});

describe("a spec address for a card that is not there (T-876)", () => {
  const NO_SPEC = "This issue has no spec yet";
  // `/spec` answers 404 for this as well as for a card without a spec, and
  // `specServed` serves card 1 only, so everything about 99 is a 404.
  const MISSING = "T-99 does not exist, or you do not have access to it";

  it("answers as the card's own page does", async () => {
    stubFetch(specServed("a", 1));
    const router = renderAt("/projects/a/issues/99/spec");

    expect(hasEmptyStateIcon(await screen.findByText(MISSING))).toBe(true);
    const links = screen
      .getAllByRole("link")
      .filter((a) => /^(Issues|All projects)$/.test(a.textContent ?? ""));
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Issues", "/projects/a"],
      ["All projects", "/projects"],
    ]);
    expect(links.map(currentMarks)).toEqual([
      ["Issues", null, null],
      ["All projects", null, null],
    ]);
    expect(screen.queryByText(NO_SPEC)).toBeNull();
    expect(screen.queryByText(ABOVE)).toBeNull();
    expect(router.state.location.pathname).toBe("/projects/a/issues/99/spec");
  });

  it("keeps the empty state for a card that is there without a spec", async () => {
    stubFetch({
      ...specServed("a", 1),
      "/api/projects/a/issues/1/spec": NOT_FOUND,
    });
    renderAt("/projects/a/issues/1/spec");

    expect(hasEmptyStateIcon(await screen.findByText(NO_SPEC))).toBe(true);
    // Found rather than got: the ref reads `#1` until the project's reference
    // config lands.
    const back = await screen.findByRole("link", { name: "Back to T-1" });
    expect(back.getAttribute("href")).toBe("/projects/a/issues/1");
    expect(screen.queryByText(/does not exist/)).toBeNull();
  });

  it("says a read of the card failed, and not that it is not there", async () => {
    stubFetch({
      ...specServed("a", 1),
      "/api/projects/a/issues/1/spec": NOT_FOUND,
      "/api/projects/a/issues/1": [
        500,
        { error: { code: "internal", message: "x" } },
      ],
    });
    renderAt("/projects/a/issues/1/spec");

    // Without the card the page cannot tell which of its two answers is true,
    // and guessing "no spec yet" is the guess this card was filed against.
    await screen.findByText(FAILED);
    expect(screen.queryByText(ABOVE)).toBeNull();
    expect(screen.queryByText(NO_SPEC)).toBeNull();
    expect(screen.queryByText(/does not exist/)).toBeNull();
  });
});
