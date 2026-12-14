import { afterEach, describe, expect, it, vi } from "vitest";
import { currentMarks } from "./current-marks.ts";
import { happyDom, renderIssuePage } from "./issue-page.tsx";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("the page for a card that is not there (T-800)", () => {
  it("names the card by its ref and offers the project's issues first", async () => {
    const view = renderIssuePage(1280, { missing: true });
    const title = await view.findByText(
      "T-7 does not exist, or you do not have access to it",
    );
    expect(title).toBeTruthy();
    const links = view
      .getAllByRole("link")
      .filter((a) => /^(Issues|All projects)$/.test(a.textContent ?? ""));
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Issues", "/projects/p"],
      ["All projects", "/projects"],
    ]);
    expect(links.map(currentMarks)).toEqual([
      ["Issues", null, null],
      ["All projects", null, null],
    ]);
  });
});
