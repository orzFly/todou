import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldFollowBottom } from "../src/api/timeline.ts";
import {
  type CardPlace,
  parseCardPlace,
  placeCard,
  sampleCardPlace,
} from "../src/lib/card-place.ts";

/**
 * Where a card's reader stands, and putting them back there (T-1005).
 *
 * happy-dom lays nothing out: every box here is the one the test hands the
 * element, in viewport coordinates.
 */

const VIEWPORT = 800;
/** The shell's header, as `scroll-padding-top`. */
const HEADER = 56;

const boxes = new Map<Element, { top: number; height: number }>();

function rect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 0,
    bottom: top + height,
    width: 0,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** A list whose children stand at the given tops and heights. */
function list(
  listTop: number,
  children: { unit?: string; top: number; height: number }[],
): HTMLElement {
  const element = document.createElement("div");
  for (const child of children) {
    const el = document.createElement("div");
    if (child.unit !== undefined) el.setAttribute("data-unit", child.unit);
    element.append(el);
    boxes.set(el, child);
  }
  const last = children.at(-1);
  boxes.set(element, {
    top: listTop,
    height: last === undefined ? 0 : last.top + last.height - listTop,
  });
  document.body.append(element);
  return element;
}

beforeEach(() => {
  document.documentElement.style.scrollPaddingTop = `${HEADER}px`;
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(VIEWPORT);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const box = boxes.get(this);
      return box === undefined ? rect(0, 0) : rect(box.top, box.height);
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  boxes.clear();
  document.body.replaceChildren();
  document.documentElement.style.removeProperty("scroll-padding-top");
});

describe("a place read back from a history entry", () => {
  it("is taken as it was written, in each of its shapes", () => {
    const places: CardPlace[] = [
      { card: "alpha/12", end: false, unit: "comment-3", offset: -16, y: 640 },
      { card: "alpha/12", end: true, unit: "event-9", offset: 20, y: 1557 },
      { card: "alpha-2/1", end: false, y: 0 },
      { card: "a/7", end: true, y: 12 },
    ];
    for (const place of places) expect(parseCardPlace(place)).toEqual(place);
  });

  it("is refused whole when any part of it is off", () => {
    const good = {
      card: "alpha/12",
      end: false,
      unit: "comment-3",
      offset: -16,
      y: 640,
    };
    for (const bad of [
      { ...good, card: "alpha/1/x" },
      { ...good, unit: "comment-1x" },
      { ...good, offset: Number.NaN },
      { ...good, y: -1 },
      { card: "alpha/12", end: false, unit: "comment-3", y: 640 },
      "alpha/12",
      null,
    ]) {
      expect(parseCardPlace(bad)).toBeNull();
    }
  });
});

describe("where the reader stands", () => {
  it("is the first unit showing below the header", () => {
    const element = list(-600, [
      // Behind its placeholder, in the strip but with no height to stand on.
      { unit: "comment-1", top: 60, height: 0 },
      { unit: "comment-2", top: -600, height: 640 },
      { unit: "comment-3", top: 40, height: 300 },
      { unit: "comment-4", top: 340, height: 300 },
    ]);
    expect(sampleCardPlace(element, "alpha/12")).toMatchObject({
      card: "alpha/12",
      unit: "comment-3",
      offset: -16,
    });
  });

  it("names no unit while the timeline is still below the screen", () => {
    const element = list(900, [{ unit: "comment-1", top: 900, height: 300 }]);
    const place = sampleCardPlace(element, "alpha/12");
    expect(place.unit).toBeUndefined();
    expect(place.offset).toBeUndefined();
  });

  it("passes over what is not a unit", () => {
    const element = list(100, [
      // A fold block between the two halves of a long timeline.
      { top: 100, height: 60 },
      { unit: "comment-30", top: 160, height: 300 },
    ]);
    expect(sampleCardPlace(element, "alpha/12").unit).toBe("comment-30");
  });

  it("is at the end exactly when the timeline follows it", () => {
    for (const bottom of [VIEWPORT - 20, VIEWPORT + 1, VIEWPORT + 2, 2000]) {
      const element = list(bottom - 300, [
        { unit: "comment-1", top: bottom - 300, height: 300 },
      ]);
      expect(sampleCardPlace(element, "alpha/12").end).toBe(
        shouldFollowBottom(bottom, VIEWPORT),
      );
      element.remove();
    }
  });

  it("records the window's scroll position in whole pixels", () => {
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640.4);
    const element = list(900, [{ unit: "comment-1", top: 900, height: 300 }]);
    expect(sampleCardPlace(element, "alpha/12").y).toBe(640);
  });
});

describe("putting the reader back", () => {
  function scrolls() {
    return {
      scrollTo: vi.spyOn(window, "scrollTo").mockImplementation(() => {}),
      scrollBy: vi.spyOn(window, "scrollBy").mockImplementation(() => {}),
    };
  }

  it("goes to the end of the document for a place at the end", () => {
    const { scrollTo } = scrolls();
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
      3000,
    );
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      VIEWPORT,
    );
    const element = list(0, [{ unit: "comment-1", top: 0, height: 300 }]);
    placeCard(element, {
      card: "alpha/12",
      end: true,
      unit: "comment-1",
      offset: 0,
      y: 10,
    });
    expect(scrollTo).toHaveBeenCalledWith(0, 3000 - VIEWPORT);
  });

  it("brings the unit back to where it stood below the header", () => {
    const { scrollBy, scrollTo } = scrolls();
    const element = list(0, [{ unit: "comment-3", top: 300, height: 300 }]);
    placeCard(element, {
      card: "alpha/12",
      end: false,
      unit: "comment-3",
      offset: 20,
      y: 10,
    });
    expect(scrollBy).toHaveBeenCalledWith(0, 300 - (HEADER + 20));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("does not move for less than a pixel", () => {
    const { scrollBy, scrollTo } = scrolls();
    const element = list(0, [
      { unit: "comment-3", top: HEADER + 20.5, height: 300 },
    ]);
    placeCard(element, {
      card: "alpha/12",
      end: false,
      unit: "comment-3",
      offset: 20,
      y: 10,
    });
    expect(scrollBy).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("falls back on the window's position when the unit is gone", () => {
    const { scrollBy, scrollTo } = scrolls();
    const element = list(0, [{ unit: "comment-4", top: 300, height: 300 }]);
    placeCard(element, {
      card: "alpha/12",
      end: false,
      unit: "comment-3",
      offset: 20,
      y: 640,
    });
    expect(scrollTo).toHaveBeenCalledWith(0, 640);
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
