import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAboveLine } from "../src/components/issue/above-line.ts";
import {
  type Pinned,
  pinTarget,
  rowToKeep,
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

describe("rowToKeep (T-1150)", () => {
  /**
   * A column 600px high from 100px down, its toolbar 40px and a group's head
   * 30px pinned over its top, and rows 100px high, the first of them at
   * `first`: happy-dom lays nothing out, so every box is stubbed.
   */
  function column(first: number, { hidden = false } = {}) {
    const root = document.createElement("div");
    const box = (element: HTMLElement, top: number, height: number) => {
      element.getBoundingClientRect = () =>
        (hidden
          ? { top: 0, bottom: 0 }
          : { top, bottom: top + height }) as DOMRect;
    };
    box(root, 100, 600);
    const layer = (className: string, top: number, height: number) => {
      const element = document.createElement("div");
      element.className = className;
      box(element, top, height);
      root.append(element);
    };
    layer("todou-issue-list-bar", 100, 40);
    layer("todou-issue-list-head", 140, 30);
    for (let n = 1; n <= 20; n++) {
      const row = document.createElement("li");
      row.dataset.returnId = String(n);
      box(row, first + (n - 1) * 100, 100);
      const link = document.createElement("a");
      link.href = `/projects/alpha/issues/${n}`;
      row.append(link);
      root.append(row);
      // The next group's head, on its way up with its rows.
      if (n === 10) layer("todou-issue-list-head", first + 1000, 30);
    }
    document.body.append(root);
    const open = (n: number) =>
      root
        .querySelector(`a[href="/projects/alpha/issues/${n}"]`)
        ?.setAttribute("aria-current", "page");
    return { root, open };
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  const LIST = "/projects/alpha";

  it("keeps the row of the card opening", () => {
    const { root } = column(0);
    expect(rowToKeep(root, "/projects/alpha/issues/4", null)).toEqual({
      id: "4",
      top: 300,
      after: "5",
      before: { id: "3", top: 200 },
    });
  });

  it("keeps the row of the card closing, before the one kept last", () => {
    const { root, open } = column(0);
    open(5);
    expect(rowToKeep(root, LIST, "3")).toMatchObject({ id: "5", top: 400 });
  });

  it("keeps the row of the card closing where only part of it shows", () => {
    const { root, open } = column(90);
    open(1);
    expect(rowToKeep(root, LIST, null)).toMatchObject({ id: "1", top: 90 });
  });

  it("keeps the row kept last where the closing card's is out of sight", () => {
    const { root, open } = column(0);
    open(15);
    expect(rowToKeep(root, LIST, "4")).toMatchObject({ id: "4", top: 300 });
  });

  it("keeps the first row below what is pinned where neither is in sight", () => {
    const { root, open } = column(-540);
    open(1);
    // The seventh is at 60 to 160, behind the toolbar and the group's head;
    // the eighth, at 160, is behind the head by 10px.
    expect(rowToKeep(root, LIST, "2")).toMatchObject({ id: "9", top: 260 });
  });

  it("keeps the first row in sight for a card the list does not hold", () => {
    const { root } = column(0);
    expect(rowToKeep(root, "/projects/alpha/issues/99", null)).toMatchObject({
      id: "3",
      top: 200,
    });
  });

  it("keeps nothing in a column that is not drawn", () => {
    const { root, open } = column(0, { hidden: true });
    open(4);
    expect(rowToKeep(root, LIST, "4")).toBeNull();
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
