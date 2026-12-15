import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  goesAbove,
  placeAboveLines,
  useAboveLine,
} from "../src/components/issue/above-line.ts";
import { FakeResizeObserver } from "./fake-resize-observer.ts";

describe("goesAbove (T-990)", () => {
  const at = (widths: number[], movable = true) =>
    goesAbove({ widths, gap: 8, width: 300, movable });

  it("calls a line within a pixel of the byline's width a miss", () => {
    // 100 + 8 + 100 + 8 + 83 = 299: the width less the pixel.
    expect(at([100, 100, 83])).toBe(false);
    expect(at([100, 100, 83.01])).toBe(true);
  });

  it("never moves a box with nothing in it but the label icon", () => {
    expect(at([500, 500], false)).toBe(false);
    expect(at([10], false)).toBe(false);
  });

  it("decides nothing for a byline that is not drawn", () => {
    expect(goesAbove({ widths: [10], gap: 8, width: 0, movable: true })).toBe(
      null,
    );
  });

  it("puts no gap beside a lone item", () => {
    expect(at([299])).toBe(false);
    expect(at([299.01])).toBe(true);
  });
});

/**
 * happy-dom lays nothing out: every item's width is stubbed on the instance,
 * and the observer is one the test fires by hand.
 */
type Line = { byline: HTMLElement; box: HTMLElement; items: HTMLElement[] };

const log: string[] = [];

function item(width: number, name: string, attrs: string[] = []) {
  const element = document.createElement("span");
  element.textContent = name;
  for (const attr of attrs) element.setAttribute(attr, "");
  element.getBoundingClientRect = () => {
    log.push(`read ${name}`);
    return { width } as DOMRect;
  };
  return element;
}

/** A byline 300px wide with 8px gaps: the ref and status, the box, the far group. */
function line(
  name: string,
  boxItems: HTMLElement[],
  { width = 300, outside = [item(60, `${name} ref`)] } = {},
): Line {
  const byline = document.createElement("div");
  byline.style.columnGap = "8px";
  byline.getBoundingClientRect = () => {
    log.push(`read ${name}`);
    return { width } as DOMRect;
  };
  const box = document.createElement("div");
  box.append(...boxItems);
  const toggle = box.toggleAttribute.bind(box);
  box.toggleAttribute = (attr: string, force?: boolean) => {
    log.push(`write ${name}`);
    return toggle(attr, force);
  };
  const [first, ...rest] = outside;
  byline.append(...(first ? [first] : []), box, ...rest);
  document.body.append(byline);
  return { byline, box, items: [...outside, ...boxItems] };
}

const register = (target: Line) =>
  renderHook(() =>
    useAboveLine({ current: target.byline }, { current: target.box }),
  );

const observer = () =>
  FakeResizeObserver.instances.at(-1) as FakeResizeObserver;
const above = (target: Line) => target.box.hasAttribute("data-above");

beforeEach(() => {
  FakeResizeObserver.instances = [];
  log.length = 0;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("useAboveLine (T-990)", () => {
  it("sends the box up when the line cannot hold it, and back when it can", () => {
    const tight = line("tight", [item(120, "label"), item(120, "label")]);
    const roomy = line("roomy", [item(40, "label")]);
    register(tight);
    register(roomy);
    observer().fireFor([tight.byline, roomy.byline]);
    expect(above(tight)).toBe(true);
    expect(above(roomy)).toBe(false);

    tight.box.lastElementChild?.remove();
    observer().fireFor([tight.byline]);
    expect(above(tight)).toBe(false);
  });

  it("reads every byline in a callback before it moves any box", () => {
    const lines = ["a", "b", "c"].map((name) =>
      line(name, [item(200, `${name} label`), item(200, `${name} label`)]),
    );
    for (const target of lines) register(target);
    log.length = 0;
    observer().fireFor(lines.map((target) => target.byline));
    const firstWrite = log.findIndex((entry) => entry.startsWith("write"));
    const lastRead = log.findLastIndex((entry) => entry.startsWith("read"));
    expect(firstWrite).toBeGreaterThan(-1);
    expect(lastRead).toBeLessThan(firstWrite);
    expect(lines.every(above)).toBe(true);
  });

  it("never sends up the label icon alone, and sends up a lone block badge", () => {
    const icon = line("icon", [item(400, "icon", ["data-label-picker"])]);
    const badge = line("badge", [item(400, "blocked")]);
    register(icon);
    register(badge);
    observer().fireFor([icon.byline, badge.byline]);
    expect(above(icon)).toBe(false);
    expect(above(badge)).toBe(true);
  });

  it("leaves the box where it is while the byline is not drawn", () => {
    const hidden = line("hidden", [item(400, "label")], { width: 0 });
    hidden.box.setAttribute("data-above", "");
    register(hidden);
    observer().fireFor([hidden.byline]);
    expect(above(hidden)).toBe(true);
    expect(log.some((entry) => entry === "write hidden")).toBe(false);
  });

  it("counts what a status menu's pull-back gives the line, and no auto margin", () => {
    // 129 + 8 + 100 + 8 + 63 = 308 as drawn; the status hangs 9px out into
    // the row's padding, so the line pays 299 and holds.
    const status = item(129, "status");
    status.style.marginLeft = "-9px";
    const far = item(63, "far");
    far.style.marginLeft = "40px";
    const held = line("held", [item(100, "label")], {
      outside: [status, far],
    });
    register(held);
    observer().fireFor([held.byline]);
    expect(above(held)).toBe(false);
  });

  it("registers again after every render, and leaves on unmount", () => {
    const target = line("row", [item(40, "label")]);
    const view = register(target);
    const observed = () =>
      FakeResizeObserver.instances.flatMap((each) => each.observed);
    expect(observed()).toEqual([target.byline]);
    view.rerender();
    expect(observed()).toEqual([target.byline, target.byline]);
    view.unmount();
    expect(
      FakeResizeObserver.instances.flatMap((each) => each.unobserved),
    ).toEqual([target.byline, target.byline]);
    expect(observer().disconnected).toBe(true);
  });

  it("measures every byline again once a web font has loaded", () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, "fonts", {
      value: fonts,
      configurable: true,
    });
    try {
      const a = line("a", [item(40, "label")]);
      const b = line("b", [item(40, "label")]);
      const views = [register(a), register(b)];
      const watching = observer();
      watching.observed.length = 0;
      fonts.dispatchEvent(new Event("loadingdone"));
      expect(watching.observed).toEqual([a.byline, b.byline]);
      for (const view of views) view.unmount();
      // Gone with the last row, so a font loaded later measures nothing.
      watching.observed.length = 0;
      fonts.dispatchEvent(new Event("loadingdone"));
      expect(watching.observed).toEqual([]);
    } finally {
      Reflect.deleteProperty(document, "fonts");
    }
  });

  it("does nothing where there is no ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const target = line("bare", [item(400, "label")]);
    const view = register(target);
    view.rerender();
    view.unmount();
    expect(above(target)).toBe(false);
  });
});

describe("placeAboveLines (T-1008)", () => {
  /** A collection's column holding `lines`, which `line()` hung on the body. */
  function column(...lines: Line[]): HTMLElement {
    const root = document.createElement("div");
    root.append(...lines.map((target) => target.byline));
    document.body.append(root);
    return root;
  }

  const tightLine = (name: string) =>
    line(name, [item(120, `${name} label`), item(120, `${name} label`)]);

  it("decides each byline in the column without waiting for the observer", () => {
    const tight = tightLine("tight");
    const roomy = line("roomy", [item(40, "roomy label")]);
    register(tight);
    register(roomy);
    const root = column(tight, roomy);
    placeAboveLines(root);
    expect(above(tight)).toBe(true);
    expect(above(roomy)).toBe(false);
  });

  it("leaves a byline outside the column alone", () => {
    const inside = tightLine("inside");
    const outside = tightLine("outside");
    register(inside);
    register(outside);
    const root = column(inside);
    log.length = 0;
    placeAboveLines(root);
    expect(above(inside)).toBe(true);
    expect(above(outside)).toBe(false);
    expect(log.filter((entry) => entry.includes("outside"))).toEqual([]);
  });

  it("reads every byline before it moves any box", () => {
    const lines = ["a", "b", "c"].map(tightLine);
    for (const target of lines) register(target);
    const root = column(...lines);
    log.length = 0;
    placeAboveLines(root);
    const firstWrite = log.findIndex((entry) => entry.startsWith("write"));
    const lastRead = log.findLastIndex((entry) => entry.startsWith("read"));
    expect(firstWrite).toBeGreaterThan(-1);
    expect(lastRead).toBeLessThan(firstWrite);
    expect(lines.every(above)).toBe(true);
  });

  it("leaves the box where it is while the byline is not drawn", () => {
    const hidden = line("hidden", [item(400, "hidden label")], { width: 0 });
    hidden.box.setAttribute("data-above", "");
    register(hidden);
    const root = column(hidden);
    placeAboveLines(root);
    expect(above(hidden)).toBe(true);
    expect(log.some((entry) => entry === "write hidden")).toBe(false);
  });

  it("gives the same answer the observer gives when it calls back after", () => {
    const tight = tightLine("tight");
    const roomy = line("roomy", [item(40, "roomy label")]);
    register(tight);
    register(roomy);
    placeAboveLines(column(tight, roomy));
    observer().fireFor([tight.byline, roomy.byline]);
    expect(above(tight)).toBe(true);
    expect(above(roomy)).toBe(false);
  });
});
