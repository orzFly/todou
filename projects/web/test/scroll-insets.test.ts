import {
  blockFor,
  holdRevealed,
  isHoldingTarget,
  landAtBottom,
  restingScrollY,
  usableViewport,
  useScrollInsets,
} from "@orz/ui/hooks/scroll-insets";
import { fireEvent, render } from "@testing-library/react";
import { createElement, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellHeaderContext, useShellHeader } from "../src/lib/shell-header.ts";
import { currentIndex } from "../src/lib/spec-change-nav.ts";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";
import { DOCUMENT_HEADER } from "./render.tsx";

// The overlays measured on a 1280×800 screen: shell header 57, floating title
// bar 40, comment composer 93 collapsed — 129, 167 and 385 as a draft grows.
const USABLE = { top: 97, height: 610 };

const CASES: [
  label: string,
  block: { top: number; height: number },
  mode: "auto" | "start" | undefined,
  block_: ScrollLogicalPosition,
  resting: number,
][] = [
  // Centre of the block (1000 + 40) onto centre of the strip (97 + 305).
  [
    "a block shorter than the strip",
    { top: 1000, height: 80 },
    "auto",
    "center",
    638,
  ],
  // Exactly as tall as the strip still centres — `<=`, so the one block that
  // fills the strip perfectly is not thrown to the other branch.
  [
    "a block exactly as tall as the strip",
    { top: 1000, height: 610 },
    "auto",
    "center",
    903,
  ],
  // Top of the block onto top of the strip: 1000 − 97.
  [
    "a block taller than the strip",
    { top: 1000, height: 611 },
    "auto",
    "start",
    903,
  ],
  [
    "a tall block under an explicit start",
    { top: 1000, height: 80 },
    "start",
    "start",
    903,
  ],
  ["no mode given at all", { top: 1000, height: 80 }, undefined, "center", 638],
];

describe("reveal geometry (T-299)", () => {
  for (const [label, block, mode, expectedBlock, resting] of CASES) {
    it(`lands ${label}`, () => {
      expect(blockFor(block, USABLE, mode)).toBe(expectedBlock);
      expect(restingScrollY(block, USABLE, mode)).toBe(resting);
    });
  }

  it.each([0, -120])(
    "tops-aligns rather than centring when the overlays leave %d px",
    (height) => {
      const usable = { top: 97, height };
      const block = { top: 1000, height: 80 };
      expect(blockFor(block, usable)).toBe("start");
      expect(restingScrollY(block, usable)).toBe(903);
    },
  );
});

describe("the landing and the counter agree (T-299)", () => {
  // One taller than the strip, so both branches of the mode are in play.
  const BLOCKS = [
    { top: 200, height: 90 },
    { top: 600, height: 1400 },
    { top: 2400, height: 120 },
    { top: 3000, height: 300 },
  ];

  it("names the stop it just landed on", () => {
    const positions = BLOCKS.map((b) => restingScrollY(b, USABLE));
    // Ascending, or ↑↓ would step in the wrong direction: the top-aligned
    // tall block rests above where the next block can come to rest.
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    for (const [i, pivot] of positions.entries()) {
      expect(currentIndex({ positions, pivot })).toBe(i + 1);
    }
  });
});

describe("usableViewport (T-299)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("scroll-padding-top");
    document.documentElement.style.removeProperty("scroll-padding-bottom");
  });

  it("reads the strip back off <html>", () => {
    document.documentElement.style.scrollPaddingTop = "97px";
    document.documentElement.style.scrollPaddingBottom = "129px";
    expect(usableViewport()).toEqual({
      top: 97,
      height: window.innerHeight - 226,
    });
  });

  it("treats an unset scroll-padding as no overlay", () => {
    expect(usableViewport()).toEqual({
      top: 0,
      height: window.innerHeight,
    });
  });
});

/**
 * happy-dom answers 0 from every `getBoundingClientRect()`, so heights only
 * reach the hook when the element carries one. `data-h` puts each test's
 * numbers in the markup instead of in a lookup table beside it, and `data-foot`
 * stands it at the window's foot, which is where the hook ends short of it.
 */
function stubHeights() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const { h, foot } = (this as HTMLElement).dataset ?? {};
      const height = Number(h ?? 0);
      const top = foot === undefined ? 0 : window.innerHeight - height;
      return {
        height,
        width: 0,
        top,
        left: 0,
        bottom: top + height,
      } as DOMRect;
    },
  );
}

const underShell = (composer: "mounted" | "absent") =>
  createElement(
    ShellHeaderContext.Provider,
    { value: DOCUMENT_HEADER },
    createElement(Harness, { composer }),
  );

// As issue-detail.tsx and spec-view.tsx declare theirs: the shell's header
// first, from context, then the page's own overlays.
function Harness({ composer }: { composer: "mounted" | "absent" }) {
  const header = useShellHeader();
  const bar = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  useScrollInsets({ top: [header, bar], bottom: [composerRef] });
  return createElement(
    "div",
    null,
    createElement("div", { ref: bar, "data-h": "40" }),
    composer === "mounted"
      ? createElement(
          "div",
          { ref: composerRef, "data-h": "93", "data-foot": "" },
          createElement("textarea", { "aria-label": "draft" }),
          createElement("div", null, "quoted line"),
        )
      : null,
    createElement("button", { type: "button" }, "elsewhere"),
  );
}

const insets = () => ({
  top: document.documentElement.style.scrollPaddingTop,
  bottom: document.documentElement.style.scrollPaddingBottom,
});

describe("useScrollInsets (T-299)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const header of document.querySelectorAll("header")) header.remove();
  });

  it("sums the shell header, the page's own overlays and a breathing gap", () => {
    const header = document.createElement("header");
    header.dataset.h = "57";
    document.body.append(header);
    stubHeights();

    const view = render(underShell("mounted"));
    expect(insets()).toEqual({ top: "105px", bottom: "93px" });

    view.unmount();
    expect(insets()).toEqual({ top: "", bottom: "" });
  });

  it("keeps reveals clear of an on-screen keyboard (T-585)", () => {
    stubHeights();
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(714);
    // The keyboard is up and the page has been panned 100px down the layout
    // viewport: the top 100 and the bottom 237 are both out of sight.
    const vv = new EventTarget();
    Object.defineProperties(vv, {
      offsetTop: { value: 100 },
      height: { value: 377 },
      scale: { value: 1 },
    });
    vi.stubGlobal("visualViewport", vv);
    render(underShell("mounted"));
    expect(insets()).toEqual({ top: "148px", bottom: "330px" });
  });

  it("counts a ref pointing at nothing as no overlay", () => {
    stubHeights();
    // A trashed card renders no composer at all, and a fallback height would
    // reserve a strip for an overlay that is not there.
    render(underShell("absent"));
    expect(insets()).toEqual({ top: "48px", bottom: "0px" });
  });

  it("drops an overlay's inset while focus is inside it (T-519)", () => {
    stubHeights();
    const view = render(underShell("mounted"));
    expect(insets()).toEqual({ top: "48px", bottom: "93px" });

    // The caret lives inside the sticky composer, so it always sits in the
    // composer's own inset: Chrome's caret reveal scrolled on every keystroke.
    view.getByLabelText("draft").focus();
    expect(insets()).toEqual({ top: "48px", bottom: "0px" });

    view.getByText("elsewhere").focus();
    expect(insets()).toEqual({ top: "48px", bottom: "93px" });
  });

  it("drops an overlay's inset while a mouse press that began inside it lasts", () => {
    stubHeights();
    const view = render(underShell("mounted"));
    view.getByLabelText("draft").focus();
    const quote = view.getByText("quoted line");

    // Every engine's drag-select autoscroll honours scroll-padding, and a
    // press on the composer's own text takes focus out of it: the pointer sat
    // in the composer's inset and the page scrolled to its end.
    fireEvent.pointerDown(quote, { pointerType: "mouse" });
    view.getByText("elsewhere").focus();
    expect(insets().bottom).toBe("0px");

    fireEvent.pointerUp(quote, { pointerType: "mouse" });
    expect(insets().bottom).toBe("93px");

    // A press outside every overlay leaves them all counted: a drag from the
    // page down onto the composer is what the inset is there to scroll. To
    // their edges and no further: what a jump keeps clear past the title bar
    // is text that may be selected.
    const outside = view.getByText("elsewhere");
    fireEvent.pointerDown(outside, { pointerType: "mouse" });
    expect(insets()).toEqual({ top: "40px", bottom: "93px" });
    fireEvent.pointerUp(outside, { pointerType: "mouse" });
    expect(insets()).toEqual({ top: "48px", bottom: "93px" });

    // Dragging a selection starts a drag and drop instead, and Chromium and
    // Firefox end the press with a pointercancel.
    fireEvent.pointerDown(quote, { pointerType: "mouse" });
    expect(insets().bottom).toBe("0px");
    fireEvent.pointerCancel(quote, { pointerType: "mouse" });
    expect(insets().bottom).toBe("93px");

    // Leaving the window mid-press sends its pointerup somewhere else.
    fireEvent.pointerDown(quote, { pointerType: "mouse" });
    expect(insets().bottom).toBe("0px");
    fireEvent.blur(window);
    expect(insets().bottom).toBe("93px");

    // iOS drags a selection handle with one touch pointerdown and never ends
    // it: a finger would leave the inset at 0 until the next press.
    fireEvent.pointerDown(quote, { pointerType: "touch" });
    expect(insets().bottom).toBe("93px");

    // A right-click's menu may keep the pointerup from the page.
    fireEvent.pointerDown(quote, { pointerType: "mouse", button: 2 });
    expect(insets().bottom).toBe("93px");
  });
});

describe("one hold per page (T-527)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
    document.body.replaceChildren();
  });

  function target(id: string) {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
    return el;
  }

  it("retires the older landing when a newer one is held", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const reveals: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      reveals.push(this.id);
    });
    const bottoms = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const releaseAnchor = holdRevealed(target("anchor"), document.body);
    expect(isHoldingTarget()).toBe(true);
    const releaseEnd = landAtBottom();
    // The end is not a target an arriving item would be yanked off.
    expect(isHoldingTarget()).toBe(false);
    resizePage();
    expect(reveals).toEqual([]);
    expect(bottoms).toHaveBeenCalledTimes(2);
    // The stale release must not drop the newer hold on its way out.
    releaseAnchor();
    resizePage();
    expect(bottoms).toHaveBeenCalledTimes(3);
    releaseEnd();
    resizePage();
    expect(bottoms).toHaveBeenCalledTimes(3);
  });

  it("lets go of a target that has left the document", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const reveal = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const el = target("gone");
    holdRevealed(el, document.body);
    el.remove();
    resizePage();
    expect(reveal).not.toHaveBeenCalled();
    expect(isHoldingTarget()).toBe(false);
  });
});
