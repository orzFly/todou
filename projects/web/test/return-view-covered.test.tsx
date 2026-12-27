import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ReturnViewProvider,
  restoreLinkState,
  useInheritedOrigin,
  useRegisterReturnArea,
  useReturnLinkState,
} from "../src/components/shared/return-context.tsx";
import type { ReturnView } from "../src/lib/return-view.ts";
import { readCurrentReturnEntry } from "../src/lib/return-view-history.ts";
import { useReturnView } from "../src/lib/use-return-view.ts";
import { FakeResizeObserver } from "./fake-resize-observer.ts";

/**
 * A collection the shell keeps mounted while a card stands in its place
 * (T-965): not laid out then, so everything about it measures 0 (T-1144).
 */

const VIEWER = 7;
const ROW = 40;
/** How far down the list the reader read. */
const READ_TO = 900;

const list = { kind: "list", slug: "alpha", search: {} } as const;

function Collection() {
  const scroller = useRef<HTMLDivElement>(null);
  useRegisterReturnArea({
    region: "pane-list",
    element: () => scroller.current,
    rows: () =>
      [...(scroller.current?.children ?? [])].map((element) => ({
        id: (element as HTMLElement).dataset.returnId ?? "",
        element: element as HTMLElement,
      })),
  });
  useReturnView({ target: list, ready: true });
  return (
    <div ref={scroller} data-testid="list">
      {Array.from({ length: 60 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows never move.
        <div key={i} data-return-id={String(i)} />
      ))}
    </div>
  );
}

/** A card, and the two ways out of it: on to another one, and its ←. */
function Card() {
  const origin = useInheritedOrigin();
  return (
    <>
      <Link
        to="/projects/$slug/issues/$number"
        params={{ slug: "alpha", number: "2" }}
        state={useReturnLinkState()}
      >
        another card
      </Link>
      <Link
        to="/projects/$slug"
        params={{ slug: "alpha" }}
        replace
        state={origin && restoreLinkState(origin)}
      >
        back
      </Link>
    </>
  );
}

const rect = (top: number, height: number) =>
  ({ top, left: 0, height, width: 400, bottom: top + height }) as DOMRect;

/** The app at `path`, its list laid out or, under a card, not. */
async function open(path: string, entries?: { state: unknown }[]) {
  const root = createRootRoute({
    component: () => (
      <ReturnViewProvider viewerId={VIEWER}>
        <Collection />
        <Outlet />
      </ReturnViewProvider>
    ),
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  for (const [i, { state }] of (entries ?? []).entries()) {
    const href = i === 0 ? path : `/projects/alpha/issues/${i}`;
    if (i === 0) history.replace(href, state as never);
    else history.push(href, state as never);
    history.flush();
  }
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/projects/$slug",
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/projects/$slug/issues/$number",
        component: Card,
      }),
    ]),
    history,
  });
  const page = { covered: (entries?.length ?? 0) > 1 };
  // As a browser has it: a box that is not laid out has no rectangle, reads
  // 0 and takes no position, and stands where it stood once it is back.
  let at = 0;
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    function (this: HTMLElement) {
      return (page.covered
        ? []
        : [this.getBoundingClientRect()]) as unknown as DOMRectList;
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (page.covered) return rect(0, 0);
      const row = this.dataset.returnId;
      return row === undefined
        ? rect(0, 800)
        : rect(Number(row) * ROW - at, ROW);
    },
  );
  const size = (property: "scrollHeight" | "clientHeight", value: number) =>
    vi
      .spyOn(HTMLElement.prototype, property, "get")
      .mockImplementation(() => (page.covered ? 0 : value));
  size("scrollHeight", 60 * ROW);
  size("clientHeight", 800);
  vi.spyOn(HTMLDivElement.prototype, "scrollTop", "get").mockImplementation(
    () => (page.covered ? 0 : at),
  );
  vi.spyOn(HTMLDivElement.prototype, "scrollTop", "set").mockImplementation(
    (to: number) => {
      if (!page.covered) at = to;
    },
  );
  render(<RouterProvider router={router} />);
  await screen.findByTestId("list");
  const pause = (ms = 60) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  await pause();
  const entry = () => readCurrentReturnEntry(router, VIEWER);
  return {
    page,
    router,
    entry,
    pause,
    /** What a reload would put back: how far down, and the row there. */
    remembered: () => placeIn(entry().pending?.view ?? entry().view),
    at: () => at,
    loseScroll() {
      at = 0;
    },
    read(to: number) {
      at = to;
    },
    press: () =>
      act(async () => {
        document.body.dispatchEvent(
          new Event("pointerdown", { bubbles: true }),
        );
      }),
    /** The card is scrolled, and the reader pauses there. */
    async scrollCard() {
      window.dispatchEvent(new Event("scroll"));
      await pause(250);
    },
  };
}

function placeIn(view: ReturnView | undefined) {
  const region = view?.scroll.find((each) => each.region === "pane-list");
  return region && { y: region.y, row: region.candidates[0]?.id };
}

/** The first row that starts below the list's top edge there. */
const READ = { y: READ_TO, row: String(Math.ceil(READ_TO / ROW)) };

async function readThenOpen() {
  const app = await open("/projects/alpha");
  app.read(READ_TO);
  await app.press();
  expect(app.remembered()).toEqual(READ);
  await act(() =>
    app.router.navigate({
      to: "/projects/$slug/issues/$number",
      params: { slug: "alpha", number: "1" },
    }),
  );
  app.page.covered = true;
  return app;
}

beforeEach(() => {
  FakeResizeObserver.instances.length = 0;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a collection under the card that stands in its place (T-1144)", () => {
  it("still has the place it was read to on its entry, back from the card", async () => {
    const app = await readThenOpen();
    await act(async () => app.router.history.back());
    // Under the card for as long as the router takes to draw the list.
    await app.pause(200);
    expect(app.entry().pending).toBeUndefined();
    expect(app.remembered()).toEqual(READ);

    app.page.covered = false;
    await app.pause();
    expect(app.at()).toBe(READ_TO);
    expect(app.remembered()).toEqual(READ);
  });

  it("is where it was read to in what the card's links freeze, once the card has been scrolled", async () => {
    const app = await readThenOpen();
    await app.scrollCard();
    expect(app.entry().view).toBeUndefined();

    await act(async () => screen.getByText("another card").click());
    await app.pause();
    expect(app.router.state.location.pathname).toMatch(/issues\/2$/);
    expect(placeIn(app.entry().origin)).toEqual(READ);
  });

  it("keeps its entry's place when it was never drawn: a reload on the card, then Back", async () => {
    const read = await open("/projects/alpha");
    read.read(READ_TO);
    await read.press();
    const { state } = read.router.history.location;
    vi.restoreAllMocks();
    document.body.replaceChildren();

    const app = await open("/projects/alpha", [{ state }, { state: {} }]);
    await act(async () => app.router.history.back());
    await app.pause(200);
    expect(app.entry().pending).toBeUndefined();
    expect(app.remembered()).toEqual(READ);
  });

  it("is put back by the ← of a second card, and owes nothing after", async () => {
    const app = await readThenOpen();
    await act(async () => screen.getByText("another card").click());
    await app.pause();
    // A list drawn again under the card has lost where it stood.
    app.loseScroll();

    await act(async () => screen.getByText("back").click());
    await app.pause(200);
    expect(app.router.state.location.pathname).toBe("/projects/alpha");
    app.page.covered = false;
    act(() => {
      for (const observer of FakeResizeObserver.instances) observer.fire();
    });
    await app.pause();
    expect(app.at()).toBe(READ_TO);
    expect(app.entry().pending).toBeUndefined();

    // What is read on to from there is what a reload finds.
    app.read(READ_TO + 5 * ROW);
    await app.press();
    expect(app.remembered()?.y).toBe(READ_TO + 5 * ROW);
  });

  it("hands on where the card's origin has it, mounted under the card", async () => {
    const read = await readThenOpen();
    await act(async () => screen.getByText("another card").click());
    await read.pause();
    const { state } = read.router.history.location;
    vi.restoreAllMocks();
    document.body.replaceChildren();

    const app = await open("/projects/alpha", [{ state: {} }, { state }]);
    await app.scrollCard();
    await act(async () => screen.getByText("another card").click());
    await app.pause();
    expect(app.router.state.location.pathname).toMatch(/issues\/2$/);
    expect(placeIn(app.entry().origin)).toEqual(READ);
  });
});
