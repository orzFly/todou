import { useScrollInsets } from "@orz/ui/hooks/scroll-insets";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PinnedEdge } from "../src/components/shared/pinned-edge.tsx";
import { useClearOfEdge, usePinnedEdges } from "../src/lib/use-pinned-edges.ts";

/**
 * How much of each fade is drawn as a list goes by (T-1200): a bar 40 high,
 * and two groups of 200 under it, 12 apart, whose heads of 30 pin below the
 * bar. What it looks like is `scripts/pinned-edge-smoke.mjs`'s to check.
 */
const BAR = 40;
const HEAD = 30;
const GROUP = 200;
const GAP = 12;
const FIRST = BAR + GAP;
const SECOND = FIRST + GROUP + GAP;

let scrolled = 0;
let shown = true;

/** Where the layout has each of them, by its test id. */
function placeOf(id: string): [top: number, bottom: number] | null {
  const group = id.endsWith("2") ? SECOND : FIRST;
  const top = group - scrolled;
  const head = Math.min(Math.max(top, BAR), top + GROUP - HEAD);
  if (id === "root") return [-scrolled, SECOND + GROUP - scrolled];
  if (id === "bar") return [0, BAR];
  if (id === "bar-edge") return [BAR, BAR + 20];
  if (id.startsWith("group")) return [top, top + GROUP];
  if (id.startsWith("head")) return [head, head + HEAD];
  if (id.startsWith("edge")) return [head + HEAD, head + HEAD + 20];
  if (id.startsWith("rows")) return [top + HEAD, top + GROUP];
  return null;
}
const idOf = (el: Element): string =>
  el.getAttribute("data-testid") ??
  (el.hasAttribute("data-pinned-edge")
    ? (el.parentElement?.dataset.testid ?? "")
        .replace("bar", "bar-edge")
        .replace("head", "edge")
    : "");

beforeEach(() => {
  scrolled = 0;
  shown = true;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    run(0);
    return 1;
  });
  vi.stubGlobal("ResizeObserver", undefined);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const [top, bottom] = (shown && placeOf(idOf(this))) || [0, 0];
      return new DOMRect(0, top, 100, bottom - top);
    },
  );
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (
    this: Element,
  ) {
    const drawn = shown && placeOf(idOf(this)) !== null;
    return (drawn
      ? [this.getBoundingClientRect()]
      : []) as unknown as DOMRectList;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function List() {
  const root = useRef<HTMLDivElement>(null);
  usePinnedEdges(root);
  return (
    <div data-testid="root" ref={root}>
      <div data-testid="bar">
        <PinnedEdge />
      </div>
      {[1, 2].map((n) => (
        <section key={n} data-testid={`group${n}`}>
          <div data-testid={`head${n}`}>
            <PinnedEdge />
          </div>
          {/* Without a box of its own, as the diff of a file is. */}
          <div>
            <div data-testid={`rows${n}`} />
          </div>
        </section>
      ))}
    </div>
  );
}

function draw() {
  const { container } = render(<List />);
  const edges = [
    ...container.querySelectorAll<HTMLElement>("[data-pinned-edge]"),
  ];
  /** How strong each of them is, and how far down one that is cut short is. */
  const at = (y: number) => {
    scrolled = y;
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    return edges.map(({ style }) => {
      const cut = /- (\d+)px/.exec(style.clipPath);
      return cut ? `${style.opacity}, ${cut[1]}px` : style.opacity;
    });
  };
  return { at };
}

describe("usePinnedEdges", () => {
  it("draws nothing until something has gone under", () => {
    const { at } = draw();
    expect(at(0)).toEqual(["0", "0", "0"]);
    // The first head has come up to the bar, and is not to fade there.
    expect(at(GAP)).toEqual(["0", "0", "0"]);
  });

  it("comes with what goes under the head, and is whole after its length", () => {
    const { at } = draw();
    expect(at(GAP + 5)).toEqual(["0", "0.25", "0"]);
    expect(at(GAP + 20)).toEqual(["0", "1", "0"]);
    expect(at(GAP + 90)).toEqual(["0", "1", "0"]);
    expect(at(GAP)).toEqual(["0", "0", "0"]);
  });

  it("ends where the group does", () => {
    const { at } = draw();
    const last = GAP + GROUP - HEAD;
    expect(at(last - 12)).toEqual(["0", "1, 12px", "0"]);
    expect(at(last)).toEqual(["0", "0, 0px", "0"]);
  });

  it("is the bar's while one head leaves and the next one comes", () => {
    const { at } = draw();
    const last = GAP + GROUP - HEAD;
    expect(at(last + 5)[0]).toBe("0.25");
    expect(at(last + 21)[0]).toBe("1");
    // 10 below the bar, and then at it, whole.
    expect(at(last + HEAD + GAP - 10)[0]).toBe("0.5");
    expect(at(last + HEAD + GAP)).toEqual(["0", "0, 0px", "0"]);
    expect(at(last + HEAD + GAP + 5)[2]).toBe("0.25");
  });

  it("leaves a list that is not drawn as it was", () => {
    const { at } = draw();
    expect(at(GAP + 40)).toEqual(["0", "1", "0"]);
    shown = false;
    expect(at(0)).toEqual(["0", "1", "0"]);
  });
});

describe("useClearOfEdge", () => {
  function Bar() {
    const bar = useRef<HTMLDivElement>(null);
    const edge = useRef<HTMLDivElement>(null);
    useScrollInsets({ top: [useClearOfEdge(bar, edge)] });
    return (
      <>
        <div data-testid="bar" ref={bar}>
          <input />
          <PinnedEdge edgeRef={edge} />
        </div>
        <button type="button">A row</button>
      </>
    );
  }
  const room = () => document.documentElement.style.scrollPaddingTop;

  it("keeps the fade clear, but not while its bar is in use", () => {
    const { getByRole } = render(<Bar />);
    const box = getByRole("textbox");
    const row = getByRole("button");
    // 20 of the fade, and the 8 orz leaves over whatever lands.
    expect(room()).toBe("28px");

    act(() => box.focus());
    expect(room()).toBe("8px");
    act(() => row.focus());
    expect(room()).toBe("28px");

    const press = (type: string, target: Element) =>
      act(() => {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true }));
      });
    press("pointerdown", box);
    act(() => row.blur());
    expect(room()).toBe("8px");
    press("pointerup", row);
    expect(room()).toBe("28px");
    press("pointerdown", row);
    expect(room()).toBe("28px");
  });
});
