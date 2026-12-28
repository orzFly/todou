import { createBrowserHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { TimelinePage } from "@todou/shared";
import { DEFAULT_REFERENCE_CONFIG } from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ReturnViewProvider } from "../src/components/shared/return-context.tsx";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import type { CardPlace } from "../src/lib/card-place.ts";
import { FakeResizeObserver } from "./fake-resize-observer.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * A card keeps where its reader stands on its history entry, and returning to
 * the entry puts them back there (T-1005).
 *
 * happy-dom lays nothing out, so the list's children are stacked here in
 * document order, each as tall as its kind, as in
 * `timeline-fill-place.test.tsx`; the window's scroll position lives in the
 * same state. The card is the index route of a memory history: pushing
 * another address unmounts it, and Back mounts it again.
 */

/** Page y of the list: a description above it. */
const LIST_TOP = 1200;
const VIEWPORT = 800;
/** The shell's header, as `scroll-padding-top`. */
const HEADER = 56;
/** The composer, below the list and as `scroll-padding-bottom`. */
const COMPOSER = 120;
const PLACEHOLDER = 100;
const UNIT = 300;
/** 20 comments: the bottom six drawn first, 14 filled in above them. */
const COMMENTS = 20;
const SCROLL_IDLE_MS = 150;
const CARD = "p/19";

function comment(id: number) {
  return {
    type: "comment" as const,
    id,
    author: {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human" as const,
      avatar_url: null,
      owner: null,
    },
    body: `c${id}`,
    component: null,
    created_at: "2026-08-11T00:00:00Z",
    edited_at: null,
    resolved_at: null,
    hidden_at: null,
    agent_context: null,
  };
}

function page(ids: number[]): TimelinePage {
  return {
    items: ids.map(comment),
    prev_cursor: null,
    next_cursor: null,
    total_count: ids.length,
  };
}

const box = (top: number, height: number) =>
  ({
    x: 0,
    y: top,
    top,
    left: 0,
    right: 0,
    bottom: top + height,
    width: 0,
    height,
    toJSON: () => ({}),
  }) as DOMRect;

type Options = {
  /** The account the shell knows; none while it is still in flight. */
  viewer?: number | null;
  initialEntry?: string;
  strict?: boolean;
  /** The entry's state before the card first mounts, as a reload finds it. */
  state?: Record<string, unknown>;
  /** On the window's own history, where `openAddress` can reach it. */
  inBrowser?: boolean;
};

function browserHistory(entry: string) {
  window.history.replaceState(null, "", entry);
  const history = createBrowserHistory();
  onTestFinished(() => {
    history.destroy();
    window.history.replaceState(null, "", "/");
  });
  return history;
}

async function open({
  viewer = 1,
  initialEntry = "/",
  strict = false,
  state,
  inBrowser = false,
}: Options = {}) {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  vi.stubGlobal("cancelIdleCallback", () => {});
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => {};
  });
  const served = { timeline: page(range(1, COMMENTS)) };
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    return Response.json(
      url.includes("/timeline")
        ? served.timeline
        : url.includes("/references/config")
          ? DEFAULT_REFERENCE_CONFIG
          : url.includes("/reference-directory")
            ? { entries: [], contested: [], slug_entries: [] }
            : [],
    );
  }) as typeof fetch);
  document.documentElement.style.scrollPaddingTop = `${HEADER}px`;
  document.documentElement.style.scrollPaddingBottom = `${COMPOSER}px`;

  const layout = { y: 0 };
  /** Height a shown comment gains late, as an image or a highlight would. */
  const grown = new Map<number, number>();
  const listOf = () =>
    document.querySelector<HTMLElement>("[data-testid=timeline-scroll]");
  const heightOf = (child: Element) => {
    // Laid over the units of its run, not among them.
    if (child.hasAttribute("data-run-head")) return 0;
    if (child.hasAttribute("data-unfilled")) return PLACEHOLDER;
    if (child.classList.contains("h-0")) return 0;
    if (child.classList.contains("sticky")) return 0;
    const id = child
      .querySelector("[data-comment-id]")
      ?.getAttribute("data-comment-id");
    return UNIT + (grown.get(Number(id)) ?? 0);
  };
  const listHeight = (list: Element) =>
    [...list.children].reduce((sum, child) => sum + heightOf(child), 0);
  const scrollHeight = () => {
    const list = listOf();
    return list ? LIST_TOP + listHeight(list) + COMPOSER : VIEWPORT;
  };
  const moveTo = (y: number) => {
    layout.y = Math.max(0, Math.min(y, scrollHeight() - VIEWPORT));
  };

  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const list = listOf();
      if (list === null) return original.call(this);
      if (this === list) return box(LIST_TOP - layout.y, listHeight(list));
      if (this.parentElement !== list) return original.call(this);
      let top = LIST_TOP - layout.y;
      for (const child of list.children) {
        if (child === this) break;
        top += heightOf(child);
      }
      return box(top, heightOf(this));
    },
  );
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(VIEWPORT);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => layout.y);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    VIEWPORT,
  );
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(
    scrollHeight,
  );
  const scrollBy = vi
    .spyOn(window, "scrollBy")
    .mockImplementation((...args: unknown[]) => {
      moveTo(layout.y + (args[1] as number));
    });
  // The router puts the window at the top with `scrollTo({ top, left })`.
  const scrollTo = vi
    .spyOn(window, "scrollTo")
    .mockImplementation((...args: unknown[]) => {
      const [first, second] = args;
      moveTo(
        typeof first === "object" && first !== null
          ? ((first as ScrollToOptions).top ?? layout.y)
          : (second as number),
      );
    });
  // A reveal puts the unit under the header.
  const scrollIntoView = vi
    .spyOn(Element.prototype, "scrollIntoView")
    .mockImplementation(function (this: Element) {
      const unit = this.closest("[data-testid=timeline-scroll] > *");
      if (unit) moveTo(layout.y + unit.getBoundingClientRect().top - HEADER);
    });

  const card = <Timeline slug="p" issueNumber={19} pendingComments={[]} />;
  const withViewer: ReactElement =
    viewer === null ? (
      card
    ) : (
      <ReturnViewProvider viewerId={viewer}>{card}</ReturnViewProvider>
    );
  const client = testQueryClient();
  const view = renderWithProviders(withViewer, client, {
    initialEntry,
    strict,
    ...(inBrowser ? { history: browserHistory(initialEntry) } : {}),
  });
  const { router } = view;
  if (state !== undefined) {
    // Before the card has read it.
    expect(listOf()).toBeNull();
    router.history.replace(router.history.location.href, {
      ...router.history.location.state,
      ...state,
    });
  }
  await view.findByText(`c${COMMENTS}`);

  const unit = (id: number) => {
    const el = document
      .querySelector(`[data-comment-id="${id}"]`)
      ?.closest("[data-testid=timeline-scroll] > *");
    if (!el) throw new Error(`c${id} is not drawn`);
    return el;
  };
  const top = (id: number) => unit(id).getBoundingClientRect().top;
  const history = router.history;
  return {
    view,
    client,
    router,
    history,
    layout,
    grown,
    served,
    unit,
    top,
    scrollBy,
    scrollTo,
    scrollIntoView,
    /** Where c<id>'s top stands below the header. */
    offsetOf: (id: number) => top(id) - HEADER,
    fromEnd: () => scrollHeight() - VIEWPORT - layout.y,
    place: () =>
      (
        history.location.state as {
          todouReturn?: { place?: CardPlace };
        }
      ).todouReturn?.place,
    mounted: () => listOf() !== null,
    /** The router has rendered the entry the history stands on. */
    rendered: () =>
      waitFor(() =>
        expect(router.state.resolvedLocation?.state.__TSR_key).toBe(
          history.location.state.__TSR_key,
        ),
      ),
    unfilled: () => document.querySelectorAll("[data-unfilled]").length,
    pendingIdle: () => idle.length,
    runIdle: async () => {
      const run = idle.shift();
      await act(async () => {
        run?.({ didTimeout: true, timeRemaining: () => 0 });
      });
    },
    runFrames: () => {
      for (const frame of frames.splice(0)) frame(performance.now());
    },
    /** Every resize of the page that a live hold would hear. */
    resizePage: () => {
      for (const observer of FakeResizeObserver.instances) {
        if (observer.observed.includes(document.body)) observer.fire();
      }
    },
    /** The reader scrolls the window themselves. */
    readerAt: (y: number) => {
      fireEvent.wheel(window);
      moveTo(y);
      fireEvent.scroll(window);
    },
    /**
     * The reader opens an address of this card from outside the page, as from
     * the address bar: nothing pressed in the page, and an entry of the
     * browser's making, which carries no state (T-1129). Past the router's own
     * `pushState`, as the browser goes. The address the page is already on
     * replaces its entry, and in Firefox only the scroll says so.
     */
    openAddress: async (hash: string, { silent = false } = {}) => {
      const { prototype } = History;
      const again = hash === window.location.hash;
      await act(async () => {
        (again ? prototype.replaceState : prototype.pushState).call(
          window.history,
          null,
          "",
          hash,
        );
        document.getElementById(hash.slice(1))?.scrollIntoView();
        if (!silent) {
          window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
        }
        fireEvent.scroll(window);
      });
    },
    /** The reader stops scrolling, long enough for the entry to be written. */
    pause: () =>
      act(() => new Promise((done) => setTimeout(done, SCROLL_IDLE_MS + 50))),
  };
}

type Page = Awaited<ReturnType<typeof open>>;

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** The y that puts c<id>'s top `offset` below the header. */
function yFor(id: number, offset: number): number {
  return LIST_TOP + (id - 1) * UNIT - HEADER - offset;
}

afterEach(() => {
  // Unmounted while the idle callbacks it cancels are still stubbed.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeResizeObserver.instances = [];
  document.documentElement.style.removeProperty("scroll-padding-top");
  document.documentElement.style.removeProperty("scroll-padding-bottom");
});

async function fillAll(card: Page) {
  while (card.pendingIdle() > 0) await card.runIdle();
  expect(card.unfilled()).toBe(0);
}

describe("the card writes where the reader stands on its entry", () => {
  it("once the reader stops scrolling", async () => {
    const card = await open();
    await fillAll(card);
    card.readerAt(yFor(12, -40));
    expect(card.place()).toBeUndefined();

    await card.pause();

    expect(card.place()).toEqual({
      card: CARD,
      end: false,
      unit: "comment-12",
      offset: -40,
      y: yFor(12, -40),
    });
  });

  it("at once when the reader presses, before a click can leave", async () => {
    const card = await open();
    await fillAll(card);
    // Moved without a scroll event to be heard.
    card.layout.y = yFor(9, -25);

    fireEvent.pointerDown(window);

    expect(card.place()).toEqual({
      card: CARD,
      end: false,
      unit: "comment-9",
      offset: -25,
      y: yFor(9, -25),
    });
  });

  it("not on the next page's entry while the card is still up", async () => {
    const card = await open();
    await fillAll(card);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    card.readerAt(yFor(12, 0));

    card.history.push("/users/user");
    vi.advanceTimersByTime(SCROLL_IDLE_MS);

    expect(card.mounted()).toBe(true);
    expect(card.history.location.pathname).toBe("/users/user");
    expect(card.place()).toBeUndefined();
    vi.useRealTimers();
    await waitFor(() => expect(card.mounted()).toBe(false));
  });

  it("not before the account is known", async () => {
    const card = await open({ viewer: null });
    await fillAll(card);
    card.readerAt(yFor(12, 0));
    await card.pause();
    fireEvent.pointerDown(window);
    expect(card.place()).toBeUndefined();
  });

  it("not on an entry the question landing is about to replace", async () => {
    const card = await open({ initialEntry: "/#unanswered-questions" });
    await fillAll(card);
    card.readerAt(yFor(12, 0));
    await card.pause();
    fireEvent.pointerDown(window);
    expect(card.history.location.hash).toBe("#unanswered-questions");
    expect(card.place()).toBeUndefined();
  });

  // An address pasted in carries nothing telling the router to leave its hash
  // alone, and each write makes it land the page again.
  it("without the router scrolling the address's hash back into view", async () => {
    const card = await open({ initialEntry: "/#comment-5" });
    await fillAll(card);
    card.scrollIntoView.mockClear();
    card.readerAt(yFor(12, -40));
    await card.pause();
    expect(card.place()?.unit).toBe("comment-12");
    await waitFor(() =>
      expect(card.router.state.resolvedLocation?.state.__TSR_key).toBe(
        card.history.location.state.__TSR_key,
      ),
    );
    expect(card.scrollIntoView).not.toHaveBeenCalled();
  });

  it("not again for the same place", async () => {
    const card = await open();
    await fillAll(card);
    const replace = vi.spyOn(card.history, "replace");
    card.readerAt(yFor(12, 0));
    await card.pause();
    expect(replace).toHaveBeenCalledTimes(1);

    fireEvent.scroll(window);
    await card.pause();
    fireEvent.pointerDown(window);

    expect(replace).toHaveBeenCalledTimes(1);
    expect(card.place()?.unit).toBe("comment-12");
  });
});

/** c3's top this far below the header when the reader leaves. */
const LEFT_AT = -120;

/** The reader reads down to c3, stops, and follows a link to another page. */
async function readAndLeave(card: Page) {
  await fillAll(card);
  card.readerAt(yFor(3, LEFT_AT));
  await card.pause();
  expect(card.place()).toMatchObject({ unit: "comment-3", offset: LEFT_AT });
  fireEvent.pointerDown(window);
  await act(async () => {
    card.history.push("/users/user");
  });
  await waitFor(() => expect(card.mounted()).toBe(false));
  card.scrollTo.mockClear();
  card.scrollIntoView.mockClear();
}

/** `readAndLeave`, and back with Back. */
async function readLeaveAndReturn(card: Page) {
  await readAndLeave(card);
  await act(async () => {
    card.history.back();
  });
  await waitFor(() => expect(card.mounted()).toBe(true));
}

describe("returning to the entry puts the reader back", () => {
  it("on the unit they left, drawn for real from it down", async () => {
    const card = await open();
    await readLeaveAndReturn(card);

    expect(card.offsetOf(3)).toBe(LEFT_AT);
    for (const id of range(3, COMMENTS)) {
      expect(card.unit(id).hasAttribute("data-unfilled")).toBe(false);
    }
    expect(card.unfilled()).toBe(2);
  });

  it("after the router has put the window at the top", async () => {
    const card = await open();
    await readLeaveAndReturn(card);
    await card.rendered();

    expect(card.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0 }),
    );
    expect(card.offsetOf(3)).toBe(LEFT_AT);
  });

  it("while the page grows above it, until the reader's first input", async () => {
    const card = await open();
    await readLeaveAndReturn(card);
    await card.rendered();
    card.runFrames();
    await fillAll(card);
    card.grown.set(2, 80);
    card.resizePage();
    expect(card.offsetOf(3)).toBe(LEFT_AT);

    fireEvent.wheel(window);
    card.grown.set(1, 50);
    card.resizePage();

    expect(card.offsetOf(3)).toBe(LEFT_AT + 50);
  });

  it("and holds it there under Strict Mode", async () => {
    const card = await open({ strict: true });
    await readLeaveAndReturn(card);
    await card.rendered();
    expect(card.offsetOf(3)).toBe(LEFT_AT);
    expect(card.unfilled()).toBe(2);

    await fillAll(card);
    card.grown.set(2, 80);
    card.resizePage();

    expect(card.offsetOf(3)).toBe(LEFT_AT);
  });

  it("at the end when they left there, following what arrives", async () => {
    const card = await open();
    await fillAll(card);
    expect(card.fromEnd()).toBe(0);
    fireEvent.pointerDown(window);
    expect(card.place()).toMatchObject({ end: true });
    await act(async () => {
      card.history.push("/users/user");
    });
    await waitFor(() => expect(card.mounted()).toBe(false));
    await act(async () => {
      card.history.back();
    });
    await waitFor(() => expect(card.mounted()).toBe(true));
    await card.rendered();
    expect(card.fromEnd()).toBe(0);

    card.served.timeline = page(range(1, COMMENTS + 1));
    await act(() => card.client.refetchQueries());
    await card.view.findByText(`c${COMMENTS + 1}`);
    card.resizePage();

    expect(card.fromEnd()).toBe(0);
    expect(
      card.view.queryByRole("button", { name: /New messages/ }),
    ).toBeNull();
  });

  it("in the middle, announcing what arrives below rather than following it", async () => {
    const card = await open();
    await readLeaveAndReturn(card);
    await card.rendered();
    const y = card.layout.y;

    // Before any scroll event has said where the window is.
    card.served.timeline = page(range(1, COMMENTS + 1));
    await act(() => card.client.refetchQueries());
    await card.view.findByText(`c${COMMENTS + 1}`);
    card.resizePage();

    expect(card.layout.y).toBe(y);
    expect(card.offsetOf(3)).toBe(LEFT_AT);
    expect(
      card.view.getByRole("button", { name: /New messages/ }),
    ).toBeTruthy();
  });

  it("rather than on the anchor the entry's address names", async () => {
    const card = await open({ initialEntry: "/#comment-5" });
    expect(card.scrollIntoView).toHaveBeenCalled();
    await readLeaveAndReturn(card);
    await card.rendered();

    expect(card.offsetOf(3)).toBe(LEFT_AT);
    expect(card.scrollIntoView).not.toHaveBeenCalled();
    expect(
      document.getElementById("comment-5")?.closest(".anchor-flash"),
    ).toBeNull();
    expect(document.querySelector(".anchor-flash")).toBeNull();
  });

  it("between two entries of the card, which stays up", async () => {
    const card = await open();
    await fillAll(card);
    card.readerAt(yFor(3, LEFT_AT));
    await card.pause();
    await act(async () => {
      await card.router.navigate({ to: "/", hash: "comment-18" });
    });
    await waitFor(() => expect(card.offsetOf(18)).toBe(0));
    const entry = card.history.location.state.__TSR_index;

    await act(async () => {
      card.history.back();
    });
    expect(card.history.location.state.__TSR_index).toBe(entry - 1);
    await card.rendered();

    expect(card.mounted()).toBe(true);
    expect(card.offsetOf(3)).toBe(LEFT_AT);
  });

  it("where the window was, once the unit is gone", async () => {
    const card = await open();
    await fillAll(card);
    const y = yFor(3, LEFT_AT);
    card.readerAt(y);
    await card.pause();
    await act(async () => {
      card.history.push("/users/user");
    });
    await waitFor(() => expect(card.mounted()).toBe(false));
    // c3 deleted while the reader was away, and the card read afresh.
    card.served.timeline = page(range(1, COMMENTS).filter((id) => id !== 3));
    card.client.removeQueries({ queryKey: ["timeline"] });
    card.scrollTo.mockClear();
    await act(async () => {
      card.history.back();
    });
    await card.view.findByText(`c${COMMENTS}`);

    expect(card.scrollTo).toHaveBeenCalledWith(0, y);
    expect(card.layout.y).toBe(y);
  });

  it("after a reload, from the place already on the entry", async () => {
    const place: CardPlace = {
      card: CARD,
      end: false,
      unit: "comment-3",
      offset: LEFT_AT,
      y: yFor(3, LEFT_AT),
    };
    const card = await open({ state: { todouReturn: { place } } });
    await card.rendered();

    expect(card.offsetOf(3)).toBe(LEFT_AT);
    expect(card.unfilled()).toBe(2);
  });
});

describe("an address of the card opened from outside the page (T-1129)", () => {
  /** The page has rendered, been drawn, and grown since. */
  async function settle(card: Page) {
    await card.rendered();
    card.runFrames();
    card.grown.set(1, 340);
    card.resizePage();
  }

  it("lands on its comment after a return, and stays there", async () => {
    const card = await open({ inBrowser: true });
    await readLeaveAndReturn(card);
    await waitFor(() => expect(card.offsetOf(3)).toBe(LEFT_AT));

    await card.openAddress("#comment-18");
    await settle(card);

    expect(card.offsetOf(18)).toBe(0);
    expect(document.querySelector(".anchor-flash")?.textContent).toContain(
      "c18",
    );
  });

  it.each([
    ["with a popstate, as in Chromium", false],
    ["without one, as in Firefox", true],
  ])(
    "lands on the comment the returned entry already names, %s",
    async (_, silent) => {
      const card = await open({ inBrowser: true, initialEntry: "/#comment-5" });
      await readLeaveAndReturn(card);
      await waitFor(() => expect(card.offsetOf(3)).toBe(LEFT_AT));

      await card.openAddress("#comment-5", { silent });
      await card.rendered();
      card.runFrames();
      card.resizePage();

      expect(card.offsetOf(5)).toBe(0);
      // And that is where a later return finds the reader.
      await card.pause();
      expect(card.place()).toMatchObject({ unit: "comment-5", offset: 0 });
    },
  );

  it("lands on its comment when the timeline was still being read", async () => {
    const card = await open({ inBrowser: true });
    await readAndLeave(card);
    card.client.removeQueries({ queryKey: ["timeline"] });
    let answer = () => {};
    const { fetch } = window;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).includes("/timeline")) {
        await new Promise<void>((done) => {
          answer = done;
        });
      }
      return fetch(...args);
    });
    await act(async () => {
      card.history.back();
    });
    await waitFor(() => expect(card.history.location.pathname).toBe("/"));
    await card.rendered();
    expect(card.mounted()).toBe(false);

    await card.openAddress("#comment-18");
    await act(async () => answer());
    await card.view.findByText("c18");
    await settle(card);

    expect(card.offsetOf(18)).toBe(0);
  });

  it("leaves the entry before it saying where the reader stood", async () => {
    const card = await open({ inBrowser: true });
    await readLeaveAndReturn(card);
    await waitFor(() => expect(card.offsetOf(3)).toBe(LEFT_AT));
    await card.openAddress("#comment-18");
    await card.rendered();
    expect(card.offsetOf(18)).toBe(0);

    await act(async () => {
      card.history.back();
    });
    await waitFor(() => expect(card.history.location.hash).toBe(""));
    await card.rendered();

    expect(card.offsetOf(3)).toBe(LEFT_AT);
  });
});
