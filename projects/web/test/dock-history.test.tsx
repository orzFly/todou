import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DOCK_KEY, isDockRoute, useDocked } from "../src/lib/dock-history.ts";
import { router as appRouter } from "../src/router.tsx";

/**
 * Which screens are drawn beside the home page's dock (T-904), over a route
 * table with the app's own ids: home, a card, its spec, and the board as the
 * one screen that never is. The shell is stood in for by a root that asks
 * `useDocked` and draws a probe while the answer is yes.
 */

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

afterEach(() => {
  happyDom.happyDOM.setViewport({ width: 1024 });
});

let mounts = 0;
function Probe() {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <div data-testid="dock" />;
}

function Shell() {
  const docked = useDocked();
  return (
    <>
      {docked && <Probe />}
      <Outlet />
    </>
  );
}

function makeRouter(history: ReturnType<typeof createMemoryHistory>) {
  const rootRoute = createRootRoute({ component: Shell });
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const homeRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/",
    component: () => <p>home</p>,
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => <p>card</p>,
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    component: () => <p>spec</p>,
  });
  const boardRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "board",
    component: () => <p>board</p>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        homeRoute,
        projectRoute.addChildren([issueRoute, specRoute, boardRoute]),
      ]),
    ]),
    history,
  });
}

function mount(initial: string, width = 1280) {
  happyDom.happyDOM.setViewport({ width });
  mounts = 0;
  const history = createMemoryHistory({ initialEntries: [initial] });
  const router = makeRouter(history);
  const view = render(<RouterProvider router={router} />);
  return { view, router, history };
}

const docked = () => document.querySelector('[data-testid="dock"]') !== null;
const marked = (history: ReturnType<typeof createMemoryHistory>) =>
  (history.location.state as unknown as Record<string, unknown>)[DOCK_KEY] ===
  true;

async function go(
  router: ReturnType<typeof makeRouter>,
  to: string,
  text: string,
) {
  await act(() => router.navigate({ to }));
  await waitFor(() => expect(document.body.textContent).toContain(text));
}

describe("which screens the dock stands beside (T-904)", () => {
  it("names the app's own routes", () => {
    for (const id of [
      "/authed/",
      "/authed/projects/$slug/issues/$number",
      "/authed/projects/$slug/issues/$number/spec",
    ]) {
      expect(appRouter.routesById).toHaveProperty([id]);
      expect(isDockRoute(id)).toBe(true);
    }
    expect(isDockRoute("/authed/projects/$slug/board")).toBe(false);
  });

  it("stands beside home", async () => {
    const { view } = mount("/");
    await view.findByText("home");
    expect(docked()).toBe(true);
  });

  it("carries on to a card opened from home, and marks its entry", async () => {
    const { view, router, history } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    expect(docked()).toBe(true);
    expect(marked(history)).toBe(true);
  });

  it("carries on to the card's spec and to another card", async () => {
    const { view, router, history } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    await go(router, "/projects/p/issues/1/spec", "spec");
    expect(docked()).toBe(true);
    expect(marked(history)).toBe(true);
    await go(router, "/projects/q/issues/9", "card");
    expect(docked()).toBe(true);
    expect(marked(history)).toBe(true);
  });

  it("folds away for the board, and a card opened from the board has none", async () => {
    const { view, router, history } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    await go(router, "/projects/p/board", "board");
    expect(docked()).toBe(false);
    await go(router, "/projects/p/issues/2", "card");
    expect(docked()).toBe(false);
    expect(marked(history)).toBe(false);
  });

  it("comes back with Back to an entry that had it", async () => {
    const { view, router } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    await go(router, "/projects/p/board", "board");
    expect(docked()).toBe(false);
    await act(() => router.history.back());
    await waitFor(() => expect(document.body.textContent).toContain("card"));
    expect(docked()).toBe(true);
  });

  it("comes back on a reload of an entry that had it", async () => {
    const { view, router, history } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    view.unmount();
    const reloaded = render(<RouterProvider router={makeRouter(history)} />);
    await reloaded.findByText("card");
    expect(docked()).toBe(true);
  });

  it("stays away from a card whose entry carries no mark: an address typed in", async () => {
    const { view } = mount("/projects/p/issues/1");
    await view.findByText("card");
    expect(docked()).toBe(false);
  });

  it("leaves a window narrower than lg alone, on home and on a card", async () => {
    const { view, router, history } = mount("/", 1000);
    await view.findByText("home");
    expect(docked()).toBe(false);
    await go(router, "/projects/p/issues/1", "card");
    expect(docked()).toBe(false);
    // The entry is marked all the same: widened, the window gets it back.
    expect(marked(history)).toBe(true);
  });

  it("is never taken down between two cards: the inbox beside them lives on", async () => {
    const { view, router } = mount("/");
    await view.findByText("home");
    await go(router, "/projects/p/issues/1", "card");
    expect(mounts).toBe(1);
    await go(router, "/projects/p/issues/2", "card");
    await go(router, "/projects/p/issues/2/spec", "spec");
    expect(docked()).toBe(true);
    expect(mounts).toBe(1);
  });

  it("falls back to home alone where the history will not take the mark", async () => {
    const { view, router, history } = mount("/");
    await view.findByText("home");
    const replace = history.replace;
    history.replace = (path, state, options) => {
      if ((state as Record<string, unknown> | undefined)?.[DOCK_KEY]) {
        throw new Error("quota exceeded");
      }
      replace(path, state, options);
    };
    await go(router, "/projects/p/issues/1", "card");
    expect(docked()).toBe(false);
    await go(router, "/", "home");
    expect(docked()).toBe(true);
  });
});
