import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isIos } from "../src/lib/ios.ts";
import { BROWSERS, type Browser, pretend } from "./browsers.ts";

const INDEX = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

/** Whether the script in `index.html` takes this browser for one of iOS's. */
function iosToTheShell(): boolean {
  const page = new DOMParser().parseFromString(INDEX, "text/html");
  const script = [...page.querySelectorAll("script:not([src])")].find((one) =>
    one.textContent?.includes("maximum-scale"),
  );
  new Function("document", script?.textContent ?? "throw 0")(page);
  const viewport = page.querySelector("meta[name=viewport]");
  return viewport?.getAttribute("content")?.includes("maximum-scale") ?? false;
}

describe("isIos", () => {
  it.each(Object.keys(BROWSERS) as Browser[])(
    "knows %s, as index.html does",
    (name) => {
      pretend(name);
      expect(isIos()).toBe(BROWSERS[name].ios);
      expect(iosToTheShell()).toBe(BROWSERS[name].ios);
    },
  );
});
