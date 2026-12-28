import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readingPlace,
  usePlaceAcrossWidths,
  wayBack,
} from "../src/components/timeline/use-place-across-widths.ts";

/**
 * happy-dom lays nothing out, so a page stands in for it here: units of
 * paragraphs, each as many lines high as its letters need at a width, on a
 * window that scrolls. `scripts/finger-smoke.mjs` folds a real one.
 */
const LINE = 20;
/** The letters of each paragraph, unit by unit. */
const UNITS = [[400], [900, 300], [60], [1200, 200, 700], [500], [350]];

let width = 400;
let scrolled = 0;
let onResize: (() => void) | null = null;

const linesOf = (letters: number) => Math.ceil((letters * 8) / width);
const heightOf = (el: Element): number =>
  el.localName === "p"
    ? linesOf(Number(el.getAttribute("data-letters"))) * LINE
    : [...el.children].reduce((sum, child) => sum + heightOf(child), 0);
const topOf = (el: Element): number => {
  let top = 0;
  for (let at: Element | null = el; at?.parentElement; at = at.parentElement) {
    if (at.matches("[data-list]")) break;
    for (let e = at.previousElementSibling; e; e = e.previousElementSibling) {
      if (!e.hasAttribute("data-run-head")) top += heightOf(e);
    }
  }
  return top - scrolled;
};

const box = (el: Element) =>
  el.hasAttribute("data-run-head")
    ? new DOMRect(0, topOf(el), width, 5000)
    : new DOMRect(0, topOf(el), width, heightOf(el));

let atEnd = false;
function Timeline({ drawn = true }: { drawn?: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  usePlaceAcrossWidths(list, drawn, () => atEnd);
  if (!drawn) return null;
  return (
    <div ref={list} data-list="">
      <div data-run-head="" />
      {UNITS.map((unit, u) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: they never change
        <article key={u} data-unit={u + 1}>
          {unit.map((letters, p) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: they never change
            <p key={p} data-letters={letters} data-p={`${u + 1}.${p + 1}`} />
          ))}
        </article>
      ))}
    </div>
  );
}

/** The paragraph at the top of the window, and how far through it that is. */
function reads(): [string, number] {
  for (const p of document.querySelectorAll("p")) {
    const { top, height, bottom } = p.getBoundingClientRect();
    if (bottom > 0) {
      return [p.getAttribute("data-p") ?? "", Math.max(0, -top / height)];
    }
  }
  return ["", 0];
}

const frame = () => act(() => new Promise((done) => setTimeout(done, 30)));
const scroll = async (to: number) => {
  scrolled = to;
  window.dispatchEvent(new Event("scroll"));
  await frame();
};
const touch = async () => {
  window.dispatchEvent(new Event("touchstart"));
  await frame();
};
const resize = async (to: number) => {
  width = to;
  onResize?.();
  // The scroll the way back causes is heard a frame later.
  window.dispatchEvent(new Event("scroll"));
  await frame();
};

beforeEach(() => {
  width = 400;
  scrolled = 0;
  atEnd = false;
  onResize = null;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return box(this);
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        onResize = heard;
      }
      observe() {}
      disconnect() {
        onResize = null;
      }
    },
  );
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrolled);
  vi.spyOn(window, "scrollBy").mockImplementation(((_: number, by: number) => {
    scrolled += by;
  }) as typeof window.scrollBy);
  vi.spyOn(window, "scrollTo").mockImplementation(((_: number, to: number) => {
    scrolled = to;
  }) as typeof window.scrollTo);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the reader's place in a timeline that gets another width (T-1243)", () => {
  it("is a paragraph, and how much of it is over the line", async () => {
    const { container } = render(<Timeline />);
    const list = container.querySelector("[data-list]") as Element;
    // 1 is 160px high, and 2.1 360: the line is 200px into it.
    scrolled = 360;
    const place = readingPlace(list);
    expect(place?.map(({ el }) => el.localName)).toEqual(["article", "p"]);
    expect(place?.at(-1)?.over).toBeCloseTo(200 / 360);
    expect(wayBack(place ?? [])).toBe(0);
    // From any unit it finds the same one.
    for (const near of list.querySelectorAll("article")) {
      expect(readingPlace(list, near)).toEqual(place);
    }
  });

  it("is nowhere while the list is under the window", () => {
    const { container } = render(<Timeline />);
    scrolled = -window.innerHeight - 1;
    const list = container.querySelector("[data-list]") as Element;
    expect(readingPlace(list)).toBeNull();
  });

  it("is kept as it gets wider and narrower, and is the very same after", async () => {
    render(<Timeline />);
    await touch();
    await scroll(1000);
    const [at, share] = reads();
    expect(at).toBe("4.1");
    for (const to of [800, 400, 640, 330, 400]) {
      await resize(to);
      const [now, through] = reads();
      expect([to, now]).toEqual([to, at]);
      expect(Math.abs(through - share)).toBeLessThan(0.05);
    }
    expect(scrolled).toBe(1000);
  });

  it("is the one they scrolled to since", async () => {
    render(<Timeline />);
    await touch();
    await scroll(1000);
    await resize(800);
    await scroll(120);
    const [at] = reads();
    await resize(400);
    expect(reads()[0]).toBe(at);
  });

  it("goes by the unit where the paragraph is drawn anew", async () => {
    const { container } = render(<Timeline />);
    await touch();
    await scroll(1000);
    const old = container.querySelector('[data-p="4.1"]') as Element;
    old.replaceWith(old.cloneNode());
    await resize(800);
    expect(reads()[0]).toMatch(/^4\./);
  });

  it("is the end where they were at the end", async () => {
    render(<Timeline />);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
      4321,
    );
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      321,
    );
    await touch();
    atEnd = true;
    await scroll(1000);
    await resize(800);
    expect(scrolled).toBe(4000);
  });

  it("is left to whoever holds the page until the reader touches it", async () => {
    render(<Timeline />);
    await scroll(1000);
    await resize(800);
    expect(scrolled).toBe(1000);
  });

  it("is kept from when the list is first drawn", async () => {
    const { rerender } = render(<Timeline drawn={false} />);
    expect(onResize).toBeNull();
    rerender(<Timeline />);
    await touch();
    await scroll(1000);
    const [at] = reads();
    await resize(800);
    expect(reads()[0]).toBe(at);
  });
});
