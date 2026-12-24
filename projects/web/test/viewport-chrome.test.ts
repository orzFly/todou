import {
  headerHidden,
  useAutoHideHeader,
  useVisualViewportInsets,
  visualViewportInsets,
} from "@orz/ui/hooks/viewport-chrome";
import { cleanup, render } from "@testing-library/react";
import { createElement, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = document.documentElement;

/** A visual viewport the tests can move, the way a keyboard or a pan does. */
function stubVisualViewport(state: {
  offsetTop: number;
  height: number;
  scale?: number;
}) {
  const vv = new EventTarget();
  Object.defineProperties(vv, {
    offsetTop: { get: () => state.offsetTop },
    height: { get: () => state.height },
    scale: { get: () => state.scale ?? 1 },
  });
  vi.stubGlobal("visualViewport", vv);
  return (next: Partial<typeof state>) => {
    Object.assign(state, next);
    vv.dispatchEvent(new Event("resize"));
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  root.removeAttribute("style");
  root.removeAttribute("data-header-settling");
});

describe("visual viewport insets (T-585)", () => {
  beforeEach(() => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(714);
  });

  it("reads a keyboard as the layout viewport's covered bottom", () => {
    stubVisualViewport({ offsetTop: 0, height: 377 });
    expect(visualViewportInsets()).toEqual({ top: 0, bottom: 337 });
  });

  it("splits a panned keyboard page between the two edges", () => {
    stubVisualViewport({ offsetTop: 300, height: 377 });
    expect(visualViewportInsets()).toEqual({ top: 300, bottom: 37 });
  });

  it("leaves the edges where they are under a pinch zoom", () => {
    stubVisualViewport({ offsetTop: 120, height: 357, scale: 2 });
    expect(visualViewportInsets()).toEqual({ top: 0, bottom: 0 });
  });

  // orz writes them on the elements marked to read them alone (UI-521):
  // the card's composer and the phone's Comment button carry the mark.
  it("publishes both edges on a marked element and follows the keyboard", () => {
    const marked = document.createElement("div");
    marked.setAttribute("data-vv-follow", "");
    document.body.append(marked);
    const move = stubVisualViewport({ offsetTop: 0, height: 714 });
    const view = render(
      createElement(() => {
        useVisualViewportInsets();
        return null;
      }),
    );
    expect(marked.style.getPropertyValue("--orz-vv-bottom")).toBe("");

    move({ height: 377 });
    expect(marked.style.getPropertyValue("--orz-vv-bottom")).toBe("337px");
    move({ offsetTop: 300 });
    expect(marked.style.getPropertyValue("--orz-vv-top")).toBe("300px");
    expect(marked.style.getPropertyValue("--orz-vv-bottom")).toBe("37px");

    view.unmount();
    expect(marked.style.getPropertyValue("--orz-vv-top")).toBe("");
    expect(marked.style.getPropertyValue("--orz-vv-bottom")).toBe("");
  });

  it("leaves an unmarked element without the keyboard's edge", () => {
    const unmarked = document.createElement("div");
    document.body.append(unmarked);
    const move = stubVisualViewport({ offsetTop: 0, height: 714 });
    render(
      createElement(() => {
        useVisualViewportInsets();
        return null;
      }),
    );
    move({ height: 377 });
    expect(unmarked.style.getPropertyValue("--orz-vv-bottom")).toBe("");
    expect(root.style.getPropertyValue("--orz-vv-bottom")).toBe("");
  });
});

describe("auto-hiding header (T-585)", () => {
  const HEADER = 93;
  let y = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    y = 2000;
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(714);
    vi.spyOn(root, "scrollHeight", "get").mockReturnValue(5000);
    const header = document.createElement("header");
    Object.defineProperty(header, "offsetHeight", { value: HEADER });
    document.body.append(header);
  });

  // As AppShell does: its own header's ref, which @orz/ui takes rather than
  // looking for the page's first <header>.
  function Probe({ enabled, page }: { enabled: boolean; page?: string }) {
    const header = useRef(document.querySelector("header"));
    useAutoHideHeader(header, enabled, page);
    return null;
  }
  function mount(enabled = true) {
    return render(createElement(Probe, { enabled }));
  }
  const hidden = headerHidden;
  const scrollTo = (next: number) => {
    y = next;
    window.dispatchEvent(new Event("scroll"));
  };
  const touch = (type: "touchstart" | "touchend") =>
    window.dispatchEvent(new Event(type));

  it("slides away with the reader's scroll and back as they turn round", () => {
    mount();
    touch("touchstart");
    scrollTo(2030);
    expect(hidden()).toBe(30);
    scrollTo(2200);
    // Never further than its own height.
    expect(hidden()).toBe(HEADER);
    scrollTo(2180);
    expect(hidden()).toBe(HEADER - 20);
  });

  it("stays put while the page places itself", () => {
    mount();
    // A landing or an anchor jump with no input behind it.
    scrollTo(3500);
    expect(hidden()).toBe(0);
  });

  it("settles fully out once the finger lifts, never under it", () => {
    mount();
    touch("touchstart");
    scrollTo(2060);
    vi.advanceTimersByTime(500);
    // A pause is not a release.
    expect(hidden()).toBe(60);

    touch("touchend");
    vi.advanceTimersByTime(200);
    expect(hidden()).toBe(HEADER);
    expect(root.hasAttribute("data-header-settling")).toBe(true);
  });

  it("settles back in from less than half way", () => {
    mount();
    touch("touchstart");
    scrollTo(2030);
    touch("touchend");
    vi.advanceTimersByTime(200);
    expect(hidden()).toBe(0);
  });

  it("cannot stay hidden over the top of the page", () => {
    y = 0;
    mount();
    touch("touchstart");
    scrollTo(60);
    expect(hidden()).toBe(60);
    // More than half out, but what it would cover is the page's own start.
    touch("touchend");
    vi.advanceTimersByTime(200);
    expect(hidden()).toBe(0);
  });

  it("ignores the bounce past either end", () => {
    mount();
    touch("touchstart");
    scrollTo(5000 - 714 + 40);
    expect(hidden()).toBe(0);
  });

  it("does nothing where it is not enabled, and cleans up on the way out", () => {
    const off = mount(false);
    touch("touchstart");
    scrollTo(2100);
    expect(hidden()).toBe(0);
    off.unmount();

    const on = mount();
    touch("touchstart");
    scrollTo(2150);
    expect(hidden()).not.toBe(0);
    on.unmount();
    expect(hidden()).toBe(0);
  });

  it("comes back in view on the next page (T-594)", () => {
    const view = render(createElement(Probe, { enabled: true, page: "/a" }));
    touch("touchstart");
    scrollTo(2150);
    expect(hidden()).toBe(HEADER);
    view.rerender(createElement(Probe, { enabled: true, page: "/b" }));
    expect(hidden()).toBe(0);
    // And still follows the reader there.
    touch("touchstart");
    scrollTo(2180);
    expect(hidden()).toBe(30);
  });
});
