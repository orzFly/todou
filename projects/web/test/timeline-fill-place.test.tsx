import { act, fireEvent } from "@testing-library/react";
import type { TimelinePage } from "@todou/shared";
import { DEFAULT_REFERENCE_CONFIG } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import { FakeResizeObserver } from "./fake-resize-observer.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * Where the reader stands while the timeline fills in above them (T-977).
 *
 * happy-dom lays nothing out, so the list's children are stacked here in
 * document order, each as tall as its kind: a placeholder, a filled unit
 * still behind one, a unit on show. The window's scroll position lives in the
 * same state, so a scroll moves every box. Whether pixels on screen hold
 * still is measured in a browser (`scripts/browser/timeline-fill-place.mjs`).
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

const timeline: TimelinePage = {
  items: Array.from({ length: COMMENTS }, (_, i) => ({
    type: "comment" as const,
    id: i + 1,
    author: {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human" as const,
      avatar_url: null,
      owner: null,
    },
    body: `c${i + 1}`,
    component: null,
    created_at: "2026-08-11T00:00:00Z",
    edited_at: null,
    resolved_at: null,
    hidden_at: null,
    agent_context: null,
  })),
  prev_cursor: null,
  next_cursor: null,
  total_count: COMMENTS,
};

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

async function open() {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  vi.stubGlobal("cancelIdleCallback", () => {});
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    return Response.json(
      url.includes("/timeline")
        ? timeline
        : url.includes("/references/config")
          ? DEFAULT_REFERENCE_CONFIG
          : url.includes("/reference-directory")
            ? { entries: [], contested: [], slug_entries: [] }
            : [],
    );
  }) as typeof fetch);
  document.documentElement.style.scrollPaddingTop = `${HEADER}px`;
  document.documentElement.style.scrollPaddingBottom = `${COMPOSER}px`;

  const state = { y: 0 };
  /** Height a shown comment gains late, as an image or a highlight would. */
  const grown = new Map<number, number>();
  const listOf = () =>
    document.querySelector<HTMLElement>("[data-testid=timeline-scroll]");
  const heightOf = (child: Element) => {
    // Laid over the units of its run, not among them.
    if (child.hasAttribute("data-run-head")) return 0;
    if (child.hasAttribute("data-unfilled")) return PLACEHOLDER;
    if (child.classList.contains("h-0")) return 0;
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
  const scrollTo = (y: number) => {
    state.y = Math.max(0, Math.min(y, scrollHeight() - VIEWPORT));
  };

  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const list = listOf();
      if (list === null) return original.call(this);
      if (this === list) return box(LIST_TOP - state.y, listHeight(list));
      if (this.parentElement !== list) return original.call(this);
      let top = LIST_TOP - state.y;
      for (const child of list.children) {
        if (child === this) break;
        top += heightOf(child);
      }
      return box(top, heightOf(this));
    },
  );
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(VIEWPORT);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => state.y);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    VIEWPORT,
  );
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(
    scrollHeight,
  );
  const scrollBy = vi
    .spyOn(window, "scrollBy")
    .mockImplementation((...args: unknown[]) => {
      scrollTo(state.y + (args[1] as number));
    });
  const scrollToSpy = vi
    .spyOn(window, "scrollTo")
    .mockImplementation((...args: unknown[]) => {
      scrollTo(args[1] as number);
    });

  const view = renderWithProviders(
    <Timeline slug="p" issueNumber={19} pendingComments={[]} />,
    testQueryClient(),
  );
  await view.findByText(`c${COMMENTS}`);
  expect(view.container.querySelectorAll("[data-unfilled]")).toHaveLength(14);
  // Landed on the end of the page.
  expect(state.y).toBe(scrollHeight() - VIEWPORT);

  const unit = (id: number) => {
    const el = view.container
      .querySelector(`[data-comment-id="${id}"]`)
      ?.closest("[data-testid=timeline-scroll] > *");
    if (!el) throw new Error(`c${id} is not drawn`);
    return el;
  };
  return {
    state,
    grown,
    unit,
    top: (id: number) => unit(id).getBoundingClientRect().top,
    scrollBy,
    scrollTo: scrollToSpy,
    fromEnd: () => scrollHeight() - VIEWPORT - state.y,
    /** The idle callbacks waiting, each run with no time left: one unit apiece. */
    pendingIdle: () => idle.length,
    runIdle: async () => {
      const run = idle.shift();
      await act(async () => {
        run?.({ didTimeout: true, timeRemaining: () => 0 });
      });
    },
    unfilled: () => view.container.querySelectorAll("[data-unfilled]").length,
    /** The list's own observer, which hears the late resizes after a fill. */
    resizeList: () => {
      const list = listOf();
      for (const observer of FakeResizeObserver.instances) {
        if (list && observer.observed.includes(list)) observer.fire();
      }
    },
    readerAt: (y: number) => {
      fireEvent.wheel(window);
      state.y = y;
      fireEvent.scroll(window);
    },
  };
}

async function fillAll(page: Awaited<ReturnType<typeof open>>) {
  while (page.pendingIdle() > 0) await page.runIdle();
  expect(page.unfilled()).toBe(0);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeResizeObserver.instances = [];
  document.documentElement.style.removeProperty("scroll-padding-top");
  document.documentElement.style.removeProperty("scroll-padding-bottom");
});

describe("the reader's place while the timeline fills in (T-977)", () => {
  // A key or a click lets the page's hold go, and no scroll follows to say
  // where the reader was.
  it("keeps the unit a key was pressed over where it was", async () => {
    const page = await open();
    // At the end, c18 is the first unit showing under the header.
    expect(page.unit(17).getBoundingClientRect().bottom).toBeLessThanOrEqual(
      HEADER,
    );
    const before = page.top(18);
    expect(before + UNIT).toBeGreaterThan(HEADER);

    fireEvent.keyDown(window, { key: "Shift" });
    await fillAll(page);
    // A unit above it grows late, after the fill is done.
    page.grown.set(15, 50);
    page.resizeList();

    expect(Math.abs(page.top(18) - before)).toBeLessThanOrEqual(1);
  });

  it("leaves a reader in the description where they are", async () => {
    const page = await open();
    page.readerAt(300);
    expect(LIST_TOP - 300).toBeGreaterThan(VIEWPORT);
    page.scrollBy.mockClear();
    page.scrollTo.mockClear();

    await fillAll(page);
    page.resizeList();

    expect(page.scrollBy).not.toHaveBeenCalled();
    expect(page.scrollTo).not.toHaveBeenCalled();
    expect(page.state.y).toBe(300);
  });

  // The hold puts the end back only next frame, after the growth is laid out.
  it("puts an untouched reader back in the task that reveals the fill", async () => {
    const page = await open();
    const before = page.top(18);
    const resizes = vi.spyOn(FakeResizeObserver.prototype, "fire");
    // One unit per idle callback: 13 go behind their placeholders, the 14th
    // reveals them all.
    for (let i = 0; i < 13; i++) await page.runIdle();
    expect(page.unfilled()).toBe(14);
    page.scrollBy.mockClear();

    await page.runIdle();

    expect(page.unfilled()).toBe(0);
    expect(page.scrollBy).toHaveBeenCalled();
    expect(Math.abs(page.top(18) - before)).toBeLessThanOrEqual(1);
    expect(page.fromEnd()).toBeLessThanOrEqual(1);
    expect(resizes).not.toHaveBeenCalled();
  });

  it("leaves a reader over nothing but placeholders where they are", async () => {
    const page = await open();
    // The list's top at the window's: its 14 placeholders run past the bottom.
    page.readerAt(LIST_TOP);
    page.scrollBy.mockClear();

    await fillAll(page);

    expect(page.scrollBy).not.toHaveBeenCalled();
    expect(page.state.y).toBe(LIST_TOP);
  });
});
