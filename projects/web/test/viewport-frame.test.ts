import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useViewportTop, viewportTop } from "../src/lib/viewport-frame.ts";
import { FakeResizeObserver } from "./fake-resize-observer.ts";

/**
 * happy-dom lays nothing out, so the header's height is stubbed per element
 * and its observer fired by hand. Where the frame then lands on screen is the
 * browser smoke's (`viewport-frame` in `scripts/browser-layout-smoke.mjs`).
 */
function headerOf(height: number): HTMLElement {
  const header = document.createElement("header");
  header.getBoundingClientRect = () => ({ height }) as DOMRect;
  return header;
}

const frameTop = (viewport: HTMLElement) =>
  viewport.style.getPropertyValue("--viewport-top");

beforeEach(() => {
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => vi.unstubAllGlobals());

describe("viewportTop", () => {
  it("is the header's own top, its height further down", () => {
    expect(viewportTop(81)).toBe(
      "calc(81px + var(--vv-top, 0px) - var(--header-hide, 0px))",
    );
  });
});

describe("useViewportTop", () => {
  it("starts the frame at the header's foot as it mounts", () => {
    const viewport = document.createElement("div");
    const header = headerOf(81);
    renderHook(() =>
      useViewportTop({ current: viewport }, { current: header }, true),
    );
    expect(frameTop(viewport)).toBe(viewportTop(81));
  });

  it("follows the header when it grows a row", () => {
    const viewport = document.createElement("div");
    const header = headerOf(45);
    renderHook(() =>
      useViewportTop({ current: viewport }, { current: header }, true),
    );
    header.getBoundingClientRect = () => ({ height: 81 }) as DOMRect;
    for (const observer of FakeResizeObserver.instances) {
      if (observer.observed.includes(header)) observer.fire();
    }
    expect(frameTop(viewport)).toBe(viewportTop(81));
  });

  it("stops writing once unmounted", () => {
    const viewport = document.createElement("div");
    const header = headerOf(45);
    const hook = renderHook(() =>
      useViewportTop({ current: viewport }, { current: header }, true),
    );
    hook.unmount();
    header.getBoundingClientRect = () => ({ height: 81 }) as DOMRect;
    for (const observer of FakeResizeObserver.instances) observer.fire();
    expect(frameTop(viewport)).toBe(viewportTop(45));
  });

  it("takes up the elements a page coming back from a chromeless one mounts", () => {
    const viewport = { current: null as HTMLElement | null };
    const header = { current: null as HTMLElement | null };
    const hook = renderHook(
      ({ framed }) => useViewportTop(viewport, header, framed),
      { initialProps: { framed: false } },
    );
    viewport.current = document.createElement("div");
    header.current = headerOf(57);
    hook.rerender({ framed: true });
    expect(frameTop(viewport.current)).toBe(viewportTop(57));
  });
});
