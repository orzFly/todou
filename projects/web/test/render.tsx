import { ContentRenderers } from "@orz/ui-content";
import { CompareModeProvider } from "@orz/ui-content/compare";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { type ReactElement, type ReactNode, StrictMode } from "react";
import { onTestFinished } from "vitest";
import { userSearchSchema } from "../src/api/users.ts";
import { CONTENT_RENDERERS } from "../src/lib/content-renderers.ts";
import { ShellHeaderContext } from "../src/lib/shell-header.ts";

// happy-dom ships no EventSource, and the shell opens the user-level stream
// on mount (T-122). An inert stand-in keeps shell-rendering tests mountable;
// real stream behavior is covered in user-events.test.tsx with its own mock.
class InertEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  readyState = InertEventSource.CONNECTING;
  onerror: unknown = null;
  onopen: unknown = null;
  addEventListener() {}
  close() {}
}
if (typeof globalThis.EventSource === "undefined") {
  (globalThis as { EventSource?: unknown }).EventSource = InertEventSource;
}

/**
 * What AppShell hands its pages as the header: here the document's own
 * `<header>`, which a test that needs one appends, read when it is asked for.
 * Without one it is null, as outside the shell.
 */
export const DOCUMENT_HEADER = {
  get current() {
    return document.querySelector("header");
  },
};

/**
 * The content providers `main.tsx` puts around the app, minus the code
 * worker: pierre is mocked in most tests, and a test that wants the worker
 * mounts `CodeWorkerProvider` itself.
 */
export function AppContent({ children }: { children: ReactNode }) {
  return (
    <ContentRenderers renderers={CONTENT_RENDERERS} maxDepth={1}>
      <CompareModeProvider>{children}</CompareModeProvider>
    </ContentRenderers>
  );
}

export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Mount a component that needs router context (Link, useRouterState)
 * without the app router: a shim tree whose index route renders `ui`,
 * plus the issue-detail and user-page paths so issue, comment and user
 * chip links resolve. Memory
 * history keeps one test's navigation from leaking into the next.
 * RouterProvider mounts asynchronously — assert via waitFor/findBy.
 */
export function renderWithProviders(
  ui: ReactElement,
  client: QueryClient = testQueryClient(),
  {
    initialEntry = "/",
    mountAt = "/",
    strict = false,
    history = createMemoryHistory({ initialEntries: [initialEntry] }),
  }: {
    initialEntry?: string;
    /** Instead of the memory history, whose entries are all the router's own. */
    history?: RouterHistory;
    /**
     * The whole tree under Strict Mode, as `main.tsx` renders the app. One
     * around `ui` alone runs no effect twice: `ui` mounts inside the router.
     */
    strict?: boolean;
    /**
     * Where `ui` is the page: home, or at its own address the muted page or
     * one agent's settings page.
     */
    mountAt?: "/" | "/inbox/muted" | "/settings/agents/$login";
  } = {},
) {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (mountAt === "/" ? ui : null),
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  // The real route's own validator, not a passthrough: it drops `role=any`
  // and `state=open`, which is what keeps a user chip's href the bare
  // `/users/<login>` the link assertions are written against.
  const userRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/$ref",
    validateSearch: userSearchSchema,
  });
  const inboxRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox",
  });
  const mutedRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox/muted",
    component: () => (mountAt === "/inbox/muted" ? ui : null),
  });
  const agentsSettingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/agents",
    validateSearch: (search: Record<string, unknown>) => search,
  });
  const agentSettingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/agents/$login",
    component: () => (mountAt === "/settings/agents/$login" ? ui : null),
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
  });
  const searchRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "search",
    validateSearch: (search: Record<string, unknown>) => search,
  });
  const newIssueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/new",
    validateSearch: (search: Record<string, unknown>) => search,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      userRoute,
      inboxRoute,
      mutedRoute,
      agentsSettingsRoute,
      agentSettingsRoute,
      projectRoute.addChildren([
        issueRoute,
        specRoute,
        searchRoute,
        newIssueRoute,
      ]),
    ]),
    history,
  });
  const tree = (
    <ShellHeaderContext.Provider value={DOCUMENT_HEADER}>
      <AppContent>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AppContent>
    </ShellHeaderContext.Provider>
  );
  return {
    ...render(strict ? <StrictMode>{tree}</StrictMode> : tree),
    // Where a gesture ended up, which is the only thing that tells a link that
    // navigates apart from one whose href is right and whose click does nothing.
    router,
  };
}

/**
 * A window too narrow for the shell's pane (T-936), where a list or a board
 * is the page in `<main>` as it always was. happy-dom opens every window
 * 1024px wide, which is the pane's own threshold, so a test of the page on
 * its own says so. Put back to 1024 when the case ends.
 */
export function pageOnItsOwn(width = 900) {
  windowAt(width);
}

/**
 * A window this wide till the case ends. Before the mount: happy-dom says
 * nothing to a media query when a window's width changes.
 */
export function windowAt(width: number) {
  const happy = window as unknown as {
    happyDOM: { setViewport: (viewport: { width: number }) => void };
  };
  happy.happyDOM.setViewport({ width });
  onTestFinished(() => happy.happyDOM.setViewport({ width: 1024 }));
}

// Leaves that need neither router nor query cache mount through the plain
// testing-library render; re-exported here so tests keep one import site.
export { render } from "@testing-library/react";

/**
 * `render` inside a bare query client, for a component that reads a
 * preference but needs no router: every avatar box does (T-555).
 */
export function renderWithClient(
  ui: ReactElement,
  client: QueryClient = testQueryClient(),
) {
  // A wrapper rather than a wrapping element, so `rerender` keeps the client.
  return render(ui, {
    wrapper: ({ children }) => (
      <AppContent>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </AppContent>
    ),
  });
}
