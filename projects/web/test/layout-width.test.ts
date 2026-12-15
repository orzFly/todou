import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLayoutWidth } from "../src/lib/layout-width.ts";

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

/** happy-dom lays nothing out: the root's box is stubbed. */
const root = document.documentElement;

beforeEach(() => {
  root.getBoundingClientRect = () => ({ width: 1400 }) as DOMRect;
});

afterEach(() => {
  document.body.removeAttribute("data-scroll-locked");
  root.style.removeProperty("--page-scrollbar-width");
  // The prototype's own again.
  Reflect.deleteProperty(root, "getBoundingClientRect");
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("readLayoutWidth", () => {
  it("is the root's width", () => {
    expect(readLayoutWidth()).toBe(1400);
  });

  it("is the window less the gutter while a dialog holds the page still", () => {
    // Widened by the gutter it handed back.
    root.getBoundingClientRect = () => ({ width: 1415 }) as DOMRect;
    document.body.setAttribute("data-scroll-locked", "1");
    root.style.setProperty("--page-scrollbar-width", "15px");
    happyDom.happyDOM.setViewport({ width: 1415 });
    expect(readLayoutWidth()).toBe(1400);
  });
});
