import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { InboxItem, InboxPage } from "@todou/shared";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { InboxPanel } from "../src/components/inbox/inbox-panel.tsx";
import type { PaneHost } from "../src/lib/pane-host.ts";
import { listItem, mountPane } from "./pane-fixtures.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * What opening a card beside a collection draws again (T-982): only the row
 * of the card opened, not every row of the collection; and as a navigation
 * resolves, not the shell around it.
 */

// Each render of an `IssueRow` reads the list's ref placement exactly once,
// and nothing else these collections draw reads it, so the count is the
// rows drawn.
const renders = vi.hoisted(() => ({ rows: 0, shell: 0 }));
vi.mock("../src/api/prefs.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/prefs.ts")>();
  return {
    ...actual,
    useRefPlacement: ((
      surface: Parameters<typeof actual.useRefPlacement>[0],
    ) => {
      if (surface === "list") renders.rows++;
      return actual.useRefPlacement(surface);
    }) as typeof actual.useRefPlacement,
  };
});

// `AppShell` is the one caller of `useVisualViewportInsets` in `src`, once
// per render, so the count is the shell's renders.
vi.mock("@orz/ui/hooks/viewport-chrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@orz/ui/hooks/viewport-chrome")>();
  return {
    ...actual,
    useVisualViewportInsets: () => {
      renders.shell++;
      return actual.useVisualViewportInsets();
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
});

describe("what opening a card beside a collection draws again (T-982)", () => {
  it("draws the list's row of the card opened, and no other", async () => {
    const view = mountPane(["/projects/alpha"], 1800);
    const title = await screen.findByRole("link", {
      name: /water the potatoes/,
    });
    await waitFor(() => expect(view.client.isFetching()).toBe(0));
    renders.rows = 0;

    fireEvent.click(title);
    await screen.findByTestId("card");
    await waitFor(() => expect(view.router.state.status).toBe("idle"));
    expect(view.router.state.location.pathname).toBe(
      "/projects/alpha/issues/2",
    );
    expect(renders.rows).toBe(1);
  });

  it("draws the inbox's row of the card opened, and no other", async () => {
    const items: InboxItem[] = [1, 2, 3].map((number) => ({
      ...listItem(number, `issue ${number}`),
      project: { id: 1, slug: "alpha", name: "Alpha" },
      last_activity_at: "2026-08-11T00:00:00Z",
      pending_spec_review: false,
      mentions_you: false,
    }));
    const page: InboxPage = { items, truncated: false, unread_counts: {} };
    vi.spyOn(api, "getInbox").mockResolvedValue(page);
    vi.spyOn(api, "getMutes").mockResolvedValue({ issues: [], projects: [] });
    // What else the rows read answers nothing: none of it moves a row.
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));

    let open: (pane: Omit<PaneHost, "scroller">) => void = () => undefined;
    function Pane() {
      const scroller = useRef<HTMLElement>(null);
      const [pane, setPane] = useState<Omit<PaneHost, "scroller">>({
        current: null,
      });
      open = setPane;
      return <InboxPanel pane={{ ...pane, scroller }} />;
    }
    const rootRoute = createRootRoute();
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/",
          component: Pane,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const client = testQueryClient();
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole("link", { name: /issue 2/ });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    renders.rows = 0;

    act(() => open({ current: { slug: "alpha", number: 2 } }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: /issue 2/ })
          .getAttribute("aria-current"),
      ).toBe("page"),
    );
    expect(renders.rows).toBe(1);
  });
});

describe("what a navigation resolving draws again (T-982)", () => {
  it("leaves the shell alone while the routes drawn stay the same", async () => {
    const card = "/projects/alpha/issues/7";
    const view = mountPane([`${card}?from=list`], 1800);
    await screen.findByTestId("card");
    await waitFor(() => expect(view.router.state.status).toBe("idle"));
    await waitFor(() => expect(view.client.isFetching()).toBe(0));
    renders.shell = 0;
    // Set aside, so that only the entry being kept to the card on screen as
    // the navigation resolves puts it back (T-962). The card's is `manual`
    // (T-1005).
    window.history.scrollRestoration = "auto";

    // Only the hash changes: the same card, drawn by the same routes, while
    // the router still goes through a navigation and resolves it.
    await act(() =>
      view.router.navigate({ href: `${card}?from=list#comment-1` }),
    );
    await waitFor(() => {
      expect(view.router.state.resolvedLocation?.hash).toBe("comment-1");
      expect(view.router.state.status).toBe("idle");
    });
    expect(renders.shell).toBe(0);
    expect(window.history.scrollRestoration).toBe("manual");
  });
});
