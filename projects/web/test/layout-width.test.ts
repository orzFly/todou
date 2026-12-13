import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readLayoutWidth,
  subscribeLayoutWidth,
} from "../src/lib/layout-width.ts";
import { FakeResizeObserver } from "./fake-resize-observer.ts";

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

/**
 * happy-dom lays nothing out: the root's box is stubbed, and the frame's
 * sides are an inline padding, as orz's `px-(--viewport-gap)` computes to.
 */
function frame(): HTMLElement {
  const viewport = document.createElement("div");
  viewport.dataset.slot = "pane";
  viewport.dataset.purpose = "viewport";
  viewport.style.padding = "0 8px";
  document.body.append(viewport);
  return viewport;
}

const root = document.documentElement;

beforeEach(() => {
  root.getBoundingClientRect = () => ({ width: 1400 }) as DOMRect;
});

afterEach(() => {
  for (const viewport of document.querySelectorAll("[data-purpose]")) {
    viewport.remove();
  }
  document.body.removeAttribute("data-scroll-locked");
  root.style.removeProperty("--page-scrollbar-width");
  // The prototype's own again.
  Reflect.deleteProperty(root, "getBoundingClientRect");
  happyDom.happyDOM.setViewport({ width: 1024 });
  vi.unstubAllGlobals();
});

describe("readLayoutWidth", () => {
  it("is the root's width where no frame is drawn", () => {
    expect(readLayoutWidth()).toBe(1400);
  });

  it("leaves out the frame's sides (T-974)", () => {
    frame();
    expect(readLayoutWidth()).toBe(1384);
  });

  it("leaves them out while a dialog holds the page still", () => {
    document.body.setAttribute("data-scroll-locked", "1");
    root.style.setProperty("--page-scrollbar-width", "15px");
    happyDom.happyDOM.setViewport({ width: 1415 });
    expect(readLayoutWidth()).toBe(1400);
    frame();
    expect(readLayoutWidth()).toBe(1384);
  });
});

describe("subscribeLayoutWidth", () => {
  it("hears the frame's own box, which a style's narrower sides change alone", () => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const viewport = frame();
    const onChange = vi.fn();
    const unsubscribe = subscribeLayoutWidth(onChange);
    for (const observer of FakeResizeObserver.instances) {
      if (observer.observed.includes(viewport)) observer.fire();
    }
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
