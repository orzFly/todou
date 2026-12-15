import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAboveLine } from "../src/components/issue/above-line.ts";
import {
  type Pinned,
  pinTarget,
  settleColumn,
} from "../src/components/layout/app-pane.tsx";
import { FakeResizeObserver } from "./fake-resize-observer.ts";

describe("pinTarget (T-994)", () => {
  /** A collection of the rows `ids`, in that order. */
  function collection(ids: string[]): HTMLElement {
    const root = document.createElement("div");
    for (const id of ids) {
      const row = document.createElement("li");
      row.dataset.returnId = id;
      root.append(row);
    }
    document.body.append(root);
    return root;
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  const pinned: Pinned = {
    id: "b",
    top: 100,
    after: "c",
    before: { id: "a", top: 40 },
  };

  const picked = (root: HTMLElement, at: Pinned | null) => {
    const target = pinTarget(root, at);
    return target === null
      ? null
      : { id: target.row.dataset.returnId, top: target.top };
  };

  it("keeps the row itself where it is still there", () => {
    expect(picked(collection(["a", "b", "c", "d"]), pinned)).toEqual({
      id: "b",
      top: 100,
    });
  });

  it("puts the row after it at its height once it is gone", () => {
    expect(picked(collection(["a", "c", "d"]), pinned)).toEqual({
      id: "c",
      top: 100,
    });
  });

  it("keeps the row before it at its own height once the row after it is gone too", () => {
    expect(picked(collection(["a", "d"]), pinned)).toEqual({
      id: "a",
      top: 40,
    });
  });

  it("keeps nothing when none of the three is left", () => {
    expect(picked(collection(["d"]), pinned)).toBeNull();
  });

  it("keeps nothing when nothing was pinned", () => {
    expect(picked(collection(["a", "b", "c", "d"]), null)).toBeNull();
  });
});

describe("settleColumn (T-1008)", () => {
  // Unmounted after each case, so the labels' one observer stops with it.
  let unmount: (() => void) | undefined;

  /**
   * happy-dom lays nothing out, so the rows' places are stubbed: `a` holds a
   * byline that cannot keep its two labels on its line, and is 4px taller
   * once they go up onto a line of their own, as Beacon 1's row is at the
   * inbox's width beside a card; `b` sits under it.
   */
  function column() {
    const root = document.createElement("div");
    root.scrollTop = 0;
    const width = (element: HTMLElement, px: number) => {
      element.getBoundingClientRect = () => ({ width: px }) as DOMRect;
      return element;
    };
    const item = (px: number) => width(document.createElement("span"), px);
    const byline = width(document.createElement("div"), 300);
    byline.style.columnGap = "8px";
    const box = document.createElement("div");
    box.append(item(120), item(120));
    byline.append(item(120), box);
    const a = document.createElement("li");
    a.dataset.returnId = "a";
    a.append(byline);
    const b = document.createElement("li");
    b.dataset.returnId = "b";
    const heightOfA = () => (box.hasAttribute("data-above") ? 95 : 91);
    a.getBoundingClientRect = () =>
      ({ top: -root.scrollTop, height: heightOfA() }) as DOMRect;
    b.getBoundingClientRect = () =>
      ({ top: heightOfA() - root.scrollTop }) as DOMRect;
    root.append(a, b);
    document.body.append(root);
    unmount = renderHook(() =>
      useAboveLine({ current: byline }, { current: box }),
    ).unmount;
    return { root, byline, box, b };
  }

  const pinnedB = (): { current: Pinned | null } => ({
    current: { id: "b", top: 50, after: null, before: null },
  });

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("settles the labels above before it keeps the row where it was", () => {
    const { root, box, b } = column();
    const pinned = pinnedB();
    settleColumn(root, pinned);
    expect(b.getBoundingClientRect().top).toBe(50);
    expect(box.hasAttribute("data-above")).toBe(true);
    expect(pinned.current).toBeNull();
  });

  it("keeps the row where it was when the labels' observer calls back after", () => {
    const { root, byline, b } = column();
    settleColumn(root, pinnedB());
    const observer = FakeResizeObserver.instances.at(-1) as FakeResizeObserver;
    observer.fireFor([byline]);
    expect(b.getBoundingClientRect().top).toBe(50);
  });

  it("does nothing without a column", () => {
    const { root, box } = column();
    expect(() => settleColumn(null, pinnedB())).not.toThrow();
    expect(box.hasAttribute("data-above")).toBe(false);
    expect(root.scrollTop).toBe(0);
  });
});
