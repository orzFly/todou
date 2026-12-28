import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wearSheets } from "../src/lib/page-sheets.ts";
import { holdSheets, lateSheets } from "../vite/late-sheets.ts";
import { themePaintGuard } from "../vite.config.ts";

const INDEX = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const GUARD = themePaintGuard().transformIndexHtml as (
  html: string,
  ctx: object,
) => string;

/** The page as a build has it: the guard's script, and the links Vite adds. */
const BUILT = GUARD(INDEX, { path: "/index.html" }).replace(
  "  </head>",
  `    <script type="module" crossorigin src="/assets/index-a.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/react-b.js">
    <link rel="stylesheet" crossorigin href="/assets/button-c.css">
    <link rel="stylesheet" crossorigin href="/assets/index-d.css">
  </head>`,
);
const OUT = holdSheets(BUILT);
const parse = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");
const hrefs = (page: Document, selector: string) =>
  [...page.querySelectorAll(selector)].map((el) => el.getAttribute("href"));
const SHEETS = ["/assets/button-c.css", "/assets/index-d.css"];

describe("the page's stylesheets, held for the opening screen (T-1240)", () => {
  it("leaves none that keeps the browser from painting", () => {
    const page = parse(OUT);
    expect(hrefs(page, 'link[rel="stylesheet"]')).toEqual(SHEETS);
    expect(
      hrefs(page, 'link[rel="stylesheet"][media="not all"][data-sheet=""]'),
    ).toEqual(SHEETS);
  });

  it("has them where they were, in their order, at the end of the <head>", () => {
    const { head } = parse(OUT);
    const last = [...head.children].slice(-2);
    expect(last.map((el) => el.getAttribute("href"))).toEqual(SHEETS);
  });

  it("asks for each as early and as urgently as it did", () => {
    const page = parse(OUT);
    const asked = [...page.querySelectorAll('link[rel="preload"]')];
    expect(asked.map((el) => el.getAttribute("href"))).toEqual(SHEETS);
    for (const link of asked) {
      expect(link.getAttribute("as")).toBe("style");
      // Asked for in another way than it is used, it would be fetched twice.
      expect(link.hasAttribute("crossorigin")).toBe(true);
    }
  });

  it("listens for them ahead of the first", () => {
    const at = OUT.indexOf("addEventListener(on,({target})");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(OUT.indexOf("data-sheet crossorigin"));
  });

  it("leaves the guard's own words alone, which has a link in its script", () => {
    const script = (html: string) =>
      [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(([, body]) =>
        body?.includes("data-orz-skin"),
      )?.[1];
    expect(script(BUILT)).toContain('<link rel="stylesheet" data-orz-skin="');
    expect(script(OUT)).toBe(script(BUILT));
  });

  it("refuses a build that links none, and leaves dev and other pages alone", () => {
    const hook = lateSheets().transformIndexHtml as (
      html: string,
      ctx: object,
    ) => string;
    expect(() => hook(INDEX, { path: "/index.html", bundle: {} })).toThrow(
      "stylesheet",
    );
    expect(hook(BUILT, { path: "/index.html", bundle: {} })).toBe(OUT);
    expect(hook(BUILT, { path: "/index.html" })).toBe(BUILT);
    expect(hook(BUILT, { path: "/x.html", bundle: {} })).toBe(BUILT);
  });
});

describe("the app puts them on", () => {
  // While the page is still being read, as it is when the app starts.
  beforeEach(() => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = "";
  });
  const settled = () => new Promise((done) => setTimeout(done, 0));

  it("all at once, when the last is here or is known not to come", async () => {
    document.head.innerHTML = ["", "load", ""]
      .map((state) => `<link media="not all" data-sheet="${state}">`)
      .join("");
    const [first, , third] = document.head.querySelectorAll("link");
    const media = () =>
      [...document.head.querySelectorAll("link")].map((link) => link.media);
    let worn = false;
    const wearing = wearSheets().then(() => {
      worn = true;
    });
    first?.dispatchEvent(new Event("load"));
    await settled();
    expect(worn).toBe(false);
    expect(media()).toEqual(["not all", "not all", "not all"]);
    third?.dispatchEvent(new Event("error"));
    await wearing;
    expect(media()).toEqual(["all", "all", "all"]);
  });

  it("when the window has loaded, though nobody told of a sheet", async () => {
    document.head.innerHTML = `<link media="not all" data-sheet="">`;
    const link = document.head.querySelector("link");
    const wearing = wearSheets();
    await settled();
    expect(link?.media).toBe("not all");
    window.dispatchEvent(new Event("load"));
    await wearing;
    expect(link?.media).toBe("all");
    vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
    document.head.innerHTML = `<link media="not all" data-sheet="">`;
    await wearSheets();
    expect(document.head.querySelector("link")?.media).toBe("all");
  });

  it("waits for nothing where they all came, or where there are none", async () => {
    await wearSheets();
    document.head.innerHTML = `<link media="not all" data-sheet="error">`;
    await wearSheets();
    expect(document.head.querySelector("link")?.media).toBe("all");
  });
});
