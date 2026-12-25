import { USERCONTENT_SANDBOX } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { frameSandbox, stagedUrls } from "../src/lib/usercontent.ts";

const WIDE = USERCONTENT_SANDBOX.join(" ");

/** T-873 design 4.10: the frame's sandbox follows the address it loads. */
describe("frameSandbox", () => {
  it("widens todou's own attachment /view on a deployment with the site", () => {
    expect(WIDE).toBe(
      "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads",
    );
    for (const src of [
      "/api/projects/demo/attachments/7/view/a.html",
      "/api/projects/demo/attachments/7/view",
      "/api/projects/12/attachments/7/view/a.html",
    ]) {
      expect(frameSandbox(src, true), src).toBe(WIDE);
    }
  });

  it("keeps the origin opaque without the site, forms and downloads allowed", () => {
    expect(
      frameSandbox("/api/projects/demo/attachments/7/view/a.html", false),
    ).toBe("allow-scripts allow-forms allow-downloads");
  });

  it.each([
    "/api/projects/demo/attachments/7/download/a.html",
    "https://evil.test/api/projects/demo/attachments/7/view",
    "//evil.test/api/projects/demo/attachments/7/view",
    "/api/projects/demo/attachments/7/view?x=1",
    "data:text/html,<p>hi</p>",
    "",
  ])("keeps %j opaque even with the site", (src) => {
    expect(frameSandbox(src, true)).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });

  // Both are on todou's own origin; whose content it is differs.
  it("tells a staged file's object URL from a mail part's", () => {
    const url = "blob:http://localhost/0b6b1f0e-5b1e-4f7a-9a51-2a3c9e0d2f11";
    for (const site of [true, false]) {
      expect(frameSandbox(url, site)).toBe("");
      stagedUrls.add(url);
      expect(frameSandbox(url, site)).toBe(
        "allow-scripts allow-forms allow-downloads",
      );
      stagedUrls.delete(url);
      expect(frameSandbox(url, site)).toBe("");
    }
  });
});
