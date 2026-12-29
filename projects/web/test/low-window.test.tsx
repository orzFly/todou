import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLowWindow, usePageInsets } from "../src/lib/low-window.ts";

/** What a keyboard leaves of a phone held sideways, and of one held upright. */
const SIDEWAYS = 126;
const UPRIGHT = 377;

let leave: (height: number, width?: number) => void;

function stubScreen(width: number, height: number) {
  vi.stubGlobal("screen", { width, height });
}

beforeEach(() => {
  vi.useFakeTimers();
  stubScreen(402, 874);
  const vv = new EventTarget();
  let left = 402;
  let wide = 874;
  Object.defineProperties(vv, {
    width: { get: () => wide },
    offsetTop: { get: () => 0 },
    height: { get: () => left },
    scale: { get: () => 1 },
  });
  vi.stubGlobal("visualViewport", vv);
  leave = (height, width = height > 200 ? 402 : 874) => {
    left = height;
    wide = width;
    act(() => {
      vv.dispatchEvent(new Event("resize"));
    });
  };
  vi.spyOn(window, "innerHeight", "get").mockImplementation(() => left);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return new DOMRect(0, 0, 700, Number(this.dataset.tall ?? 0));
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A page with a header and a box pinned over it, as a card's is; `upright`, as a spec's. */
function Page({
  chromeless = false,
  upright = false,
}: {
  chromeless?: boolean;
  upright?: boolean;
}) {
  const shell = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  useLowWindow(shell, chromeless);
  usePageInsets({
    top: [header],
    bottom: [{ ref: dock, gap: 20 }],
  });
  return (
    <div ref={shell} data-testid="shell">
      <header ref={header} data-makes-room="" data-tall="52">
        <input aria-label="search" />
      </header>
      <textarea aria-label="description" />
      <input type="checkbox" aria-label="tick" />
      <div
        ref={dock}
        data-testid="dock"
        data-makes-room={upright ? "upright" : ""}
        data-tall="60"
      >
        <textarea aria-label="comment" />
        <button type="button">Send</button>
      </div>
      {createPortal(<input aria-label="dialog" />, document.body)}
    </div>
  );
}

const typeIn = (name: string) =>
  act(() => {
    screen.getByLabelText(name).focus();
  });
const low = () => screen.getByTestId("shell").hasAttribute("data-low-window");
const away = () => screen.getByTestId("shell").hasAttribute("data-bars-away");
const typedIn = () =>
  [...document.querySelectorAll("[data-typed-in]")].map((el) =>
    el.tagName === "HEADER" ? "header" : (el as HTMLElement).dataset.testid,
  );
const insets = () => {
  const { scrollPaddingTop, scrollPaddingBottom } =
    document.documentElement.style;
  return [scrollPaddingTop, scrollPaddingBottom].map(Number.parseFloat);
};

describe("a window left low by the keyboard (T-1232)", () => {
  it("has all that is pinned let go while the page is typed in", () => {
    render(<Page />);
    typeIn("description");
    expect(low()).toBe(false);
    expect(insets()).toEqual([60, 80]);

    leave(SIDEWAYS);
    expect(low()).toBe(true);
    expect(typedIn()).toEqual([]);
    // Nothing lies over the page, and nothing is to be kept clear of.
    expect(insets()).toEqual([8, 0]);
    const left = () =>
      screen.getByTestId("shell").style.getPropertyValue("--low-window");
    expect(left()).toBe("126px");
    const says = () =>
      screen.getByTestId("shell").getAttribute("data-low-window");
    leave(115);
    expect(left()).toBe("115px");
    expect(says()).toBe("");
    // With Safari's own bars out: the buttons go beside the line.
    leave(50);
    expect(left()).toBe("50px");
    expect(says()).toBe("line");
    leave(115);
    expect(says()).toBe("");

    leave(402);
    expect(low()).toBe(false);
    expect(left()).toBe("");
    expect(insets()).toEqual([60, 80]);
  });

  it("does not go by a height that cannot be, as an iPhone is folded (T-1235)", () => {
    render(<Page />);
    typeIn("comment");
    leave(-73);
    expect(low()).toBe(false);
    leave(SIDEWAYS);
    expect(low()).toBe(true);
    leave(-132);
    expect(
      screen.getByTestId("shell").style.getPropertyValue("--low-window"),
    ).toBe("126px");
    leave(UPRIGHT);
    expect(low()).toBe(false);
  });

  it("keeps the one that is typed in", () => {
    render(<Page />);
    typeIn("comment");
    leave(SIDEWAYS);
    expect(typedIn()).toEqual(["dock"]);
    typeIn("search");
    expect(typedIn()).toEqual(["header"]);
    typeIn("description");
    expect(typedIn()).toEqual([]);
  });

  it("leaves an upright phone, a tablet and a desk as they are", () => {
    render(<Page />);
    typeIn("comment");
    leave(UPRIGHT);
    expect(low()).toBe(false);
    stubScreen(744, 1133);
    leave(SIDEWAYS);
    expect(low()).toBe(false);
    stubScreen(1920, 1080);
    leave(SIDEWAYS);
    expect(low()).toBe(false);
  });

  it("has the bars away upright for a box that asks for it, and no other (T-1236)", () => {
    render(<Page upright />);
    typeIn("comment");
    leave(UPRIGHT);
    expect(away()).toBe(true);
    // The box itself is as it is with room for it.
    expect(low()).toBe(false);
    expect(
      screen.getByTestId("shell").style.getPropertyValue("--low-window"),
    ).toBe("");
    expect(typedIn()).toEqual(["dock"]);
    // The card's own fields, and the header's, have room under the bars.
    typeIn("search");
    expect(away()).toBe(false);
    expect(typedIn()).toEqual([]);
    typeIn("comment");
    leave(SIDEWAYS);
    expect([away(), low()]).toEqual([true, true]);
    leave(UPRIGHT);
    act(() => (document.activeElement as HTMLElement).blur());
    expect(away()).toBe(true);
    act(() => vi.advanceTimersByTime(500));
    expect(away()).toBe(false);
    typeIn("comment");
    expect(away()).toBe(true);
    // No keyboard, or one of keys.
    leave(714);
    expect(away()).toBe(false);
    // Turned on its side, before the keyboard is up.
    leave(402, 874);
    expect(away()).toBe(false);
    stubScreen(744, 1133);
    leave(UPRIGHT);
    expect(away()).toBe(false);
  });

  it("asks for a caret in the page itself", () => {
    render(<Page />);
    leave(SIDEWAYS);
    expect(low()).toBe(false);
    typeIn("tick");
    expect(low()).toBe(false);
    typeIn("dialog");
    expect(low()).toBe(false);
  });

  it("does not bring the bars in over a keyboard on its way down", () => {
    render(<Page />);
    typeIn("comment");
    leave(SIDEWAYS);
    act(() => screen.getByLabelText("comment").blur());
    act(() => vi.advanceTimersByTime(420));
    expect(low()).toBe(true);
    expect(typedIn()).toEqual(["dock"]);
    leave(402);
    expect(low()).toBe(false);
    expect(typedIn()).toEqual([]);
  });

  it("brings them back though no keyboard goes", () => {
    render(<Page />);
    typeIn("comment");
    leave(SIDEWAYS);
    act(() => screen.getByText("Send").focus());
    act(() => vi.advanceTimersByTime(600));
    expect(low()).toBe(false);
  });

  it("takes all of it off as the shell goes", () => {
    const view = render(<Page />);
    typeIn("comment");
    leave(SIDEWAYS);
    view.rerender(<Page chromeless />);
    expect(low()).toBe(false);
    expect(typedIn()).toEqual([]);
  });
});
