import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  keepStartInSight,
  raiseKeyboard,
} from "../src/lib/on-screen-keyboard.ts";
import { stubPointer } from "./pointer.ts";

const fields = () => [...document.querySelectorAll("input")];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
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

describe("keepStartInSight (T-1286)", () => {
  /** An editor with the focus, whose start is `top` from the window's. */
  function editorAt(top: number) {
    const editor = document.body.appendChild(
      document.createElement("textarea"),
    );
    editor.getBoundingClientRect = () => new DOMRect(0, top, 300, 900);
    const scrolled = vi.fn();
    editor.scrollIntoView = scrolled;
    editor.focus();
    return scrolled;
  }
  const keyboardComes = () =>
    window.dispatchEvent(new Event(VIEWPORT_CHROME_EVENT));

  it("brings back a start that Safari scrolled out of sight", () => {
    stubPointer("coarse");
    const scrolled = editorAt(-260);
    keepStartInSight();
    expect(scrolled).not.toHaveBeenCalled();
    keyboardComes();
    expect(scrolled).toHaveBeenCalledExactlyOnceWith({
      block: "start",
      behavior: "instant",
    });
  });

  it("leaves the page where the start is seen, and to a mouse", () => {
    stubPointer("coarse");
    const seen = editorAt(200);
    keepStartInSight();
    keyboardComes();
    expect(seen).not.toHaveBeenCalled();

    stubPointer("fine");
    const pointed = editorAt(-260);
    keepStartInSight();
    keyboardComes();
    expect(pointed).not.toHaveBeenCalled();
  });

  it.each([
    ["a touch", () => document.dispatchEvent(new Event("pointerdown"))],
    ["a key", () => document.dispatchEvent(new Event("keydown"))],
    ["the time a keyboard takes", () => vi.advanceTimersByTime(1000)],
  ])("lets go of the page after %s", (_, act) => {
    stubPointer("coarse");
    const scrolled = editorAt(-260);
    keepStartInSight();
    act();
    keyboardComes();
    expect(scrolled).not.toHaveBeenCalled();
  });
});
