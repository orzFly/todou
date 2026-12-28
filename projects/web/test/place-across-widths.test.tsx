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
/** Under the last paragraph of a unit, at any width. */
const FOOT = 40;
/** The letters of each paragraph, unit by unit. */
const UNITS = [[400], [900, 300], [60], [1200, 200, 700], [500], [350]];

let width = 400;
let scrolled = 0;
let onResize: (() => void) | null = null;

const linesOf = (letters: number) => Math.ceil((letters * 8) / width);
const heightOf = (el: Element): number =>
  el.localName === "p"
    ? linesOf(Number(el.getAttribute("data-letters"))) * LINE
    : [...el.children].reduce(
        (sum, child) => sum + heightOf(child),
        el.localName === "article" ? FOOT : 0,
      );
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
            <p key={p} data-letters={letters} data-p={`${u + 1}.${p + 1}`}>
              Some of it is <b>said louder</b> than the rest.
            </p>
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
    // 1 is 160px high with 40 under it, and 2.1 360: the line is 200 into it.
    scrolled = 400;
    const place = readingPlace(list);
    expect(place?.map(({ el }) => el.localName)).toEqual(["article", "p"]);
    expect(place?.at(-1)).toMatchObject({ over: 200 / 360 });
    expect(wayBack(place ?? [])).toBe(0);
    // From any unit it finds the same one.
    for (const near of list.querySelectorAll("article")) {
      expect(readingPlace(list, near)).toEqual(place);
    }
  });

  it("is as far from the next unit where the line is under the last words of one", async () => {
    const { container } = render(<Timeline />);
    await touch();
    // 12px over the unit that comes next.
    const next = container.querySelector('[data-unit="5"]') as Element;
    await scroll(topOf(next) - 12);
    for (const to of [800, 330, 400]) {
      await resize(to);
      expect([to, topOf(next)]).toEqual([to, 12]);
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
    await touch();
    await scroll(120);
    const [at] = reads();
    await resize(400);
    expect(reads()[0]).toBe(at);
  });

  it("is taken back where the browser scrolls by itself after the change", async () => {
    render(<Timeline />);
    await touch();
    await scroll(1000);
    await resize(800);
    await resize(400);
    expect(scrolled).toBe(1000);
    // As Safari did on an iPhone Duo: 0.4 s later, no width and no finger.
    await scroll(503);
    expect(scrolled).toBe(1000);
    await resize(800);
    const [at] = reads();
    await resize(400);
    expect([at, scrolled]).toEqual(["4.1", 1000]);
  });

  it("is theirs again once the window has settled, whatever they scroll with", async () => {
    render(<Timeline />);
    await touch();
    await scroll(1000);
    await resize(800);
    const now = performance.now();
    const clock = vi.spyOn(performance, "now");
    clock.mockReturnValue(now + 900);
    // The height changes too, which starts the wait over.
    window.dispatchEvent(new Event("resize"));
    clock.mockReturnValue(now + 1500);
    const held = scrolled;
    await scroll(120);
    expect(scrolled).toBe(held);
    clock.mockReturnValue(now + 2500);
    // A window's own scrollbar tells the page of nothing but the scroll.
    await scroll(120);
    expect(scrolled).toBe(120);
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
