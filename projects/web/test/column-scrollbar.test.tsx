import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import { render, waitFor } from "@testing-library/react";
import { OverlayScrollbars } from "overlayscrollbars";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useColumnScrollbar } from "../src/lib/column-scrollbar.ts";

/**
 * happy-dom performs no layout, so where the bar stands and when it shows were
 * read in a browser. What survives here is who draws it.
 */
function Column(where: { atWindow?: boolean; onBoard?: boolean }) {
  const { slot, viewport, className } = useColumnScrollbar(true, where);
  return (
    <div ref={slot}>
      <div ref={viewport} className={className} data-testid="scroller" />
    </div>
  );
}

const media = (matches: (query: string) => boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

async function expectNative(scroller: HTMLElement) {
  // Longer than the idle callback orz's bar would be made in.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(scroller.className).not.toContain("scrollbar-width");
  expect(OverlayScrollbars(scroller)).toBeUndefined();
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.skin;
});

describe("the scrollbar of the sidebar and of the collection (T-1112)", () => {
  it("is orz's, drawn beside what scrolls and gone at rest", async () => {
    media((query) => query === POINTER_FINE);
    const { getByTestId } = render(<Column />);
    const scroller = getByTestId("scroller");
    // From the first render: the bar itself comes an idle callback later.
    expect(scroller.className).toBe("[scrollbar-width:none]");
    await waitFor(() => expect(OverlayScrollbars(scroller)).toBeDefined());
    const { scrollbars, overflow } =
      OverlayScrollbars(scroller)?.options() ?? {};
    expect(scrollbars).toMatchObject({
      theme: "os-theme-orz os-theme-column",
      autoHide: "leave",
      autoHideSuspend: false,
    });
    expect(overflow).toEqual({ x: "hidden", y: "scroll" });
    expect(
      scroller.parentElement?.querySelectorAll(":scope > .os-scrollbar"),
    ).toHaveLength(2);
  });

  it("moves with the column's edge, without being made anew", async () => {
    media((query) => query === POINTER_FINE);
    const { getByTestId, rerender } = render(<Column atWindow />);
    const scroller = getByTestId("scroller");
    await waitFor(() => expect(OverlayScrollbars(scroller)).toBeDefined());
    const bar = OverlayScrollbars(scroller);
    expect(bar?.options().scrollbars.theme).toContain("os-theme-window-edge");
    rerender(<Column />);
    expect(OverlayScrollbars(scroller)).toBe(bar);
    expect(bar?.options().scrollbars.theme).toContain("os-theme-column");
  });

  it.each([
    { name: "a column of the shell", where: {} },
    { name: "one at the window's edge", where: { atWindow: true } },
    // Drawn, it took the finger that landed on it, and the column under it
    // neither scrolled nor let the board swipe (T-1239).
    { name: "one of a board's", where: { onBoard: true } },
  ])("is the system's own under a finger: $name", async ({ where }) => {
    media((query) => query !== POINTER_FINE);
    const { getByTestId } = render(<Column {...where} />);
    await expectNative(getByTestId("scroller"));
  });

  it("is orz's in its own place on a board, in every look", async () => {
    media((query) => query === POINTER_FINE);
    document.documentElement.dataset.skin = "luna-desk";
    const { getByTestId } = render(<Column onBoard />);
    const scroller = getByTestId("scroller");
    expect(scroller.className).toBe("[scrollbar-width:none]");
    await waitFor(() => expect(OverlayScrollbars(scroller)).toBeDefined());
    const { scrollbars, overflow } =
      OverlayScrollbars(scroller)?.options() ?? {};
    expect(scrollbars).toMatchObject({
      theme: "os-theme-orz",
      autoHideSuspend: true,
    });
    expect(overflow).toEqual({ x: "hidden", y: "scroll" });
  });

  it("is the browser's own in a look that draws those", async () => {
    media((query) => query === POINTER_FINE);
    document.documentElement.dataset.skin = "luna-desk";
    const { getByTestId } = render(<Column />);
    await expectNative(getByTestId("scroller"));
  });
});

it("is asked of this hook alone, so none is drawn under a finger", () => {
  const src = join(import.meta.dirname, "../src");
  const callers = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) =>
      /useOverlayScrollbars|OverlayScrollbars\(/.test(
        readFileSync(join(src, file), "utf8"),
      ),
    );
  expect(callers).toEqual(["lib/column-scrollbar.ts"]);
});
