import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openInSight, raiseKeyboard } from "../src/lib/on-screen-keyboard.ts";
import { stubPointer } from "./pointer.ts";

const fields = () => [...document.querySelectorAll("input")];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
});

describe("raiseKeyboard (T-1286)", () => {
  it("has the focus at once, by the name of the field to come", () => {
    stubPointer("coarse");
    raiseKeyboard("Title");
    expect(document.activeElement).toBe(fields()[0]);
    expect(fields()[0]?.getAttribute("aria-label")).toBe("Title");
  });

  it("is gone once the page's own field has the focus", () => {
    stubPointer("coarse");
    raiseKeyboard("Title");
    const title = document.body.appendChild(document.createElement("input"));
    title.focus();
    vi.advanceTimersByTime(0);
    expect(fields()).toEqual([title]);
    // Nor does its own wait take the focus out of there.
    vi.advanceTimersByTime(60_000);
    expect(document.activeElement).toBe(title);
  });

  it("lets the keyboard down where no field comes", () => {
    stubPointer("coarse");
    raiseKeyboard("Title");
    vi.advanceTimersByTime(4000);
    expect(document.activeElement).toBe(fields()[0]);
    vi.advanceTimersByTime(2000);
    expect(fields()).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it("does nothing with a mouse", () => {
    stubPointer("fine");
    raiseKeyboard("Title");
    expect(fields()).toEqual([]);
  });
});

describe("openInSight (T-1286)", () => {
  /** What a keyboard leaves of the window. */
  const LEFT = 376;
  function keyboard(height: number) {
    vi.stubGlobal("visualViewport", { height, offsetTop: 0, scale: 1 });
    // What `usePageInsets` writes on a page for it.
    document.documentElement.style.scrollPaddingBottom = `${window.innerHeight - height}px`;
    window.dispatchEvent(new Event(VIEWPORT_CHROME_EVENT));
  }

  /** Opens a field whose start is `top` from the window's. */
  function open(top: number, kind: "coarse" | "fine" = "coarse") {
    stubPointer(kind);
    let at = top;
    const field = document.createElement("textarea");
    field.getBoundingClientRect = () => new DOMRect(0, at, 300, 330);
    let y = 1000;
    vi.stubGlobal("scrollY", y);
    const scrolled = vi.fn(({ top: to = y }: ScrollToOptions) => {
      const by = to - y;
      y = to;
      at -= by;
      vi.stubGlobal("scrollY", y);
      return by;
    });
    vi.stubGlobal("scrollTo", scrolled);
    const focused = vi.spyOn(field, "focus");
    openInSight(() => {
      document.body.append(field);
      field.focus();
    });
    const by = () => scrolled.mock.results.map(({ value }) => value);
    return { field, focused, by, goTo: (next: number) => (at = next) };
  }

  it.each([
    ["under what is pinned at the top", -20],
    ["where a keyboard comes", 618],
  ])("brings a first line that is %s to where it is seen", (_, top) => {
    const { by } = open(top);
    expect(by()).toEqual([top]);
    keyboard(LEFT);
    expect(by()).toEqual([top]);
  });

  it("leaves the page where the first line is seen", () => {
    const { by } = open(200);
    keyboard(LEFT);
    expect(by()).toEqual([]);
  });

  it("looks again once the keyboard is up, which may leave less", () => {
    const { by } = open(200);
    keyboard(115);
    expect(by()).toEqual([200]);
  });

  it("tells Safari to leave the page alone, at the first focus and at the last", async () => {
    const { field, focused } = open(200);
    const still = { preventScroll: true };
    // The field's own, and before it is through, the first that 26 hears of.
    expect(focused.mock.calls).toEqual([[], [still]]);
    await Promise.resolve();
    expect(focused.mock.calls).toEqual([[], [still], [still]]);
    expect(document.activeElement).toBe(field);
  });

  it("only opens the field with a mouse", async () => {
    const { by, focused } = open(618, "fine");
    await Promise.resolve();
    keyboard(LEFT);
    expect(focused.mock.calls).toEqual([[]]);
    expect(by()).toEqual([]);
  });

  it.each(["pointerdown", "wheel", "keydown", "beforeinput", "focusout"])(
    "leaves the page to the reader from the first %s",
    (type) => {
      const { by, goTo } = open(200);
      document.dispatchEvent(new Event(type));
      goTo(618);
      keyboard(LEFT);
      expect(by()).toEqual([]);
    },
  );

  it("lets go of a field that is off the page", () => {
    const { field, by, goTo } = open(200);
    goTo(618);
    field.remove();
    keyboard(LEFT);
    expect(by()).toEqual([]);
  });
});
