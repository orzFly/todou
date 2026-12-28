import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Suspense, use } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowPlace } from "../src/lib/use-window-place.ts";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";

/**
 * A page that is neither a collection nor a card is put back where it was
 * scrolled to (T-1139). happy-dom lays nothing out, so how tall the page is
 * and how far down it stands are kept here, and `scrollTo` clamps as a
 * browser does. `/long` is read before it is drawn, as a spec is.
 */

const VIEWPORT = 800;
let tall = VIEWPORT;
let y = 0;

/** What `/long` waits for, renewed for each time it is opened. */
let read: { promise: Promise<void>; answer: () => void };
function hold() {
  let answer = () => {};
  const promise = new Promise<void>((resolve) => {
    answer = resolve;
  });
  read = { promise, answer };
}

function Long() {
  return (
    <Suspense fallback={<p>reading</p>}>
      <LongText />
    </Suspense>
  );
}

function LongText() {
  use(read.promise);
  return <p>a long text</p>;
}

function mount(entry = "/long", state?: Record<string, unknown>) {
  const rootRoute = createRootRoute({
    component: () => {
      useWindowPlace(1);
      return <Outlet />;
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/long",
        component: Long,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/other",
        component: () => <p>another page</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  if (state !== undefined) {
    router.history.replace(entry, state as never);
    router.history.flush();
  }
  const view = render(<RouterProvider router={router as never} />);
  return { ...view, router };
}

/** The text is in, and the page is as tall as it makes it. */
async function drawn() {
  await act(async () => read.answer());
  await screen.findByText("a long text");
  tall = 5000;
  act(resizePage);
}

async function readTo(to: number) {
  y = to;
  fireEvent.scroll(window);
  fireEvent.pointerDown(document.body);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

async function leave(router: ReturnType<typeof mount>["router"]) {
  await act(async () => {
    router.history.push("/other");
  });
  await screen.findByText("another page");
  tall = VIEWPORT;
  y = 0;
  hold();
}

beforeEach(() => {
  tall = VIEWPORT;
  y = 0;
  hold();
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
  vi.spyOn(window, "scrollTo").mockImplementation(((
    ...args: [ScrollToOptions] | [number, number]
  ) => {
    const to = typeof args[0] === "number" ? args[1] : (args[0]?.top ?? 0);
    y = Math.min(Math.max(to ?? 0, 0), tall - VIEWPORT);
  }) as typeof window.scrollTo);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("where a page is scrolled to (T-1139)", () => {
  it("is where it was left once the page is read again on Back", async () => {
    const { router } = mount();
    await drawn();
    await readTo(700);
    await leave(router);

    await act(async () => router.history.back());
    await screen.findByText("reading");
    expect(y).toBe(0);
    await drawn();
    expect(y).toBe(700);
  });

  it("is kept while the page goes on growing, until the reader's first input", async () => {
    const { router } = mount();
    await drawn();
    await readTo(700);
    await leave(router);
    await act(async () => router.history.back());
    await drawn();

    y = 640;
    act(resizePage);
    expect(y).toBe(700);

    fireEvent.wheel(window);
    y = 900;
    act(resizePage);
    expect(y).toBe(900);
  });

  it("is where it was after a reload", async () => {
    mount("/long", { todouReturn: { windowPlace: { path: "/long", y: 700 } } });
    await drawn();
    expect(y).toBe(700);
  });

  it("is the top of the page opened anew, whatever an earlier entry says", async () => {
    const { router } = mount();
    await drawn();
    await readTo(700);
    await leave(router);
    await act(async () => {
      router.history.push("/long");
    });
    await drawn();
    expect(y).toBe(0);
  });

  it("is not taken from an entry of another page", async () => {
    mount("/long", {
      todouReturn: { windowPlace: { path: "/other", y: 700 } },
    });
    await drawn();
    expect(y).toBe(0);
  });

  it("leaves the rest of what the entry holds", async () => {
    const { router } = mount("/long", { todouReturn: { openedFrom: 3 } });
    await drawn();
    await readTo(700);
    await waitFor(() =>
      expect(router.history.location.state).toMatchObject({
        todouReturn: { openedFrom: 3, windowPlace: { path: "/long", y: 700 } },
      }),
    );
  });
});
