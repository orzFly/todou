import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useCommentPlace,
  type Whereabouts,
} from "../src/lib/use-comment-place.ts";

/**
 * Where the page goes while a comment is written, and after (T-1236). Nothing
 * is laid out here: the window is what `strip` says of it, and the passage
 * goes by as the page is scrolled. What a real one does with it is in
 * `scripts/keyboard-smoke.mjs`.
 */

/** What the bars, the box and a keyboard leave of the window. */
let strip = { top: 100, height: 700 };
vi.mock("@orz/ui/hooks/scroll-insets", async (original) => ({
  ...(await original<typeof import("@orz/ui/hooks/scroll-insets")>()),
  usableViewport: () => strip,
}));

/** An iPhone's Safari, whose keyboard is some time coming. */
let phone = false;
vi.mock("@orz/ui/lib/platform", async (original) => ({
  ...(await original<typeof import("@orz/ui/lib/platform")>()),
  isTouchWebKit: () => phone,
}));

let y = 0;
/** Whatever scrolls the page, the browser then says so. */
const scrollTo = (to: number) => {
  y = to;
  document.dispatchEvent(new Event("scroll"));
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  phone = false;
  strip = { top: 100, height: 700 };
  y = 1000;
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
  vi.stubGlobal("scrollBy", ({ top }: ScrollToOptions) =>
    scrollTo(y + (top ?? 0)),
  );
  vi.stubGlobal("scrollTo", ({ top }: ScrollToOptions) => scrollTo(top ?? 0));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lines `from` to `to` of the page. */
const passage =
  (from: number, to: number): Whereabouts =>
  () => ({ top: from - y, bottom: to - y });

let keep: (where: Whereabouts) => void;
function Page({ open }: { open: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  keep = useCommentPlace(open, host);
  return (
    <>
      <p>text</p>
      {open && (
        <div ref={host}>
          <textarea aria-label="box" />
        </div>
      )}
    </>
  );
}

function setup(where: Whereabouts | null, opened = false) {
  const view = render(<Page open={opened} />);
  const text = view.getByText("text");
  /** The box, over so much of the window. */
  const open = (height: number) => {
    act(() => {
      if (where !== null) keep(where);
      strip = { ...strip, height };
      view.rerender(<Page open />);
    });
  };
  /** And a keyboard under it, which is told of twice as it comes. */
  const keyboard = (height: number) => {
    strip = { ...strip, height };
    act(() => {
      window.dispatchEvent(new Event(VIEWPORT_CHROME_EVENT));
      vi.advanceTimersByTime(170);
      window.dispatchEvent(new Event(VIEWPORT_CHROME_EVENT));
      vi.advanceTimersByTime(300);
    });
  };
  const close = () => {
    strip = { ...strip, height: 700 };
    act(() => view.rerender(<Page open={false} />));
  };
  const box = () => view.getByLabelText("box");
  return { open, keyboard, close, box, text };
}

describe("the page's place while a comment is written", () => {
  it("brings the words out from under the box and the keyboard, and puts the page back", () => {
    const { open, keyboard, close } = setup(passage(1600, 1650));
    open(500);
    expect(y).toBe(1058);
    keyboard(200);
    expect(y).toBe(1358);
    close();
    expect(y).toBe(1000);
  });

  it("moves the page once, when an iPhone's keyboard stands still", () => {
    phone = true;
    const { open, keyboard } = setup(passage(1600, 1650));
    const moved = vi.fn();
    document.addEventListener("scroll", moved);
    open(500);
    vi.advanceTimersByTime(100);
    expect(moved).not.toHaveBeenCalled();
    keyboard(200);
    document.removeEventListener("scroll", moved);
    expect(moved).toHaveBeenCalledOnce();
    expect(y).toBe(1358);
  });

  it("brings them out of an iPhone's box where no keyboard comes", () => {
    phone = true;
    const { open } = setup(passage(1600, 1650));
    open(500);
    vi.advanceTimersByTime(300);
    expect(y).toBe(1058);
  });

  it("leaves the page alone once the box is closed before the keyboard is up", () => {
    phone = true;
    const { open, close } = setup(passage(1600, 1650));
    open(500);
    close();
    vi.advanceTimersByTime(1000);
    expect(y).toBe(1000);
  });

  it("does not move the page for words that are not covered", () => {
    const { open, keyboard, close } = setup(passage(1150, 1200));
    open(500);
    keyboard(200);
    expect(y).toBe(1000);
    close();
    expect(y).toBe(1000);
  });

  it("keeps to what was in sight of a passage longer than the window", () => {
    // All of it is no way up from here, and no way down either.
    const { open } = setup(passage(200, 1300));
    open(500);
    expect(y).toBe(1000);
  });

  it("goes no further than what was in sight of a passage at the window's foot", () => {
    const { open } = setup(passage(1700, 2600));
    open(500);
    expect(y).toBe(1208);
  });

  it("shows the first of the words where they no longer fit", () => {
    const { open } = setup(passage(1200, 1700));
    open(300);
    expect(y).toBe(1100);
  });

  it("does nothing where nothing is left over the box", () => {
    const { open, keyboard, close } = setup(passage(1600, 1650));
    open(500);
    keyboard(-20);
    expect(y).toBe(1058);
    close();
    expect(y).toBe(1000);
  });

  it("puts the page back wherever a browser has scrolled it", () => {
    const { open, close } = setup(null);
    open(500);
    act(() => scrollTo(1480));
    close();
    expect(y).toBe(1000);
  });

  it.each([
    ["a wheel", (at: Element) => at.dispatchEvent(new WheelEvent("wheel"))],
    ["a finger", (at: Element) => at.dispatchEvent(new Event("touchmove"))],
    [
      "a key",
      (at: Element) =>
        at.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" })),
    ],
  ])("leaves the page to a reader who scrolls it with %s", (_, by) => {
    const { open, keyboard, close, text } = setup(passage(1600, 1650));
    open(500);
    by(text);
    act(() => scrollTo(1300));
    keyboard(200);
    expect(y).toBe(1300);
    close();
    expect(y).toBe(1300);
  });

  it("takes no key in the box for a scroll", () => {
    const { open, close, box } = setup(passage(1600, 1650));
    open(500);
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    act(() => scrollTo(1080));
    close();
    expect(y).toBe(1000);
  });

  it("takes a scroll long after the reader's last for the browser's", () => {
    const { open, close, text } = setup(passage(1600, 1650));
    open(500);
    text.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(700);
    act(() => scrollTo(1080));
    close();
    expect(y).toBe(1000);
  });

  it("puts back no page that was drawn with the box open", () => {
    const { close } = setup(null, true);
    act(() => scrollTo(1700));
    close();
    expect(y).toBe(1700);
  });
});
