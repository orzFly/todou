import { afterEach, expect, it, vi } from "vitest";
import { pinnedAnchor } from "../src/lib/pinned-anchor.ts";

afterEach(() => vi.unstubAllGlobals());

/** The ⋯ 55px down, as Safari says it with the page gone from 1500 to 149. */
const measured = (isPhone: boolean, pageTop: number) => {
  vi.stubGlobal("CSS", {
    supports: (property: string, value: string) =>
      isPhone && property === "-webkit-touch-callout" && value === "none",
  });
  vi.stubGlobal("visualViewport", { pageTop });
  vi.stubGlobal("scrollY", 149);
  const more = document.createElement("button");
  more.getBoundingClientRect = () =>
    new DOMRect(600, 55 + pageTop - 149, 32, 32);
  return pinnedAnchor({ current: more }).getBoundingClientRect();
};

it("is where the pinned thing stands, however late Safari is (T-1297)", () => {
  expect(measured(true, 1500).toJSON()).toMatchObject({
    x: 600,
    y: 55,
    width: 32,
    height: 32,
  });
  expect(measured(true, 149).y).toBe(55);
});

it("takes any other browser at its word", () => {
  expect(measured(false, 1500).y).toBe(1406);
});
