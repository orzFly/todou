import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { closeOpeningScreen } from "../src/lib/opening-screen.ts";
import { opening, openingMarkup } from "../vite/opening.ts";
import { BARS, BODY, EYES, MOVES, SHEET, still, TICK } from "../vite/runner.ts";

const read = (file: string) =>
  readFileSync(resolve(process.cwd(), file), "utf8");
const INDEX = read("index.html");

const transform = (html: string, path = "/index.html") =>
  (
    opening().transformIndexHtml as (
      html: string,
      ctx: { path: string },
    ) => string
  )(html, { path });

const parse = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

describe("opening screen", () => {
  it("stands beside #root, with its styles in it", () => {
    const page = parse(transform(INDEX));
    const all = page.querySelectorAll(".opening");
    expect(all).toHaveLength(1);
    expect(all[0]?.previousElementSibling?.id).toBe("root");
    expect(all[0]?.getAttribute("aria-hidden")).toBe("true");
    const styles = [...page.body.querySelectorAll("style")];
    expect(styles.length).toBeGreaterThan(0);
    expect(styles.every((style) => all[0]?.contains(style))).toBe(true);
  });

  it("goes once there is something in #root, and not with an empty commit", async () => {
    document.body.innerHTML =
      '<div id="root"></div><div class="opening"></div>';
    const root = document.getElementById("root") as HTMLElement;
    const there = () => document.querySelector(".opening") !== null;
    closeOpeningScreen(root);
    root.append(document.createComment(""));
    await Promise.resolve();
    expect(there()).toBe(true);
    root.append(document.createElement("main"));
    await vi.waitFor(() => expect(there()).toBe(false));
    // A page that opens with nothing has none to take away.
    closeOpeningScreen(root);
  });

  it("refuses a page with no place for it, and leaves other pages alone", () => {
    expect(() => transform('<div id="root"></div>')).toThrow("placeholder");
    expect(transform("<p></p>", "/test/fixture.html")).toBe("<p></p>");
  });

  it("holds the comments the server finds it by", () => {
    const html = transform(INDEX);
    for (const part of ["opening", "opening-runner"]) {
      expect(html.split(`<!-- ${part} -->`), part).toHaveLength(2);
      expect(html.split(`<!-- /${part} -->`), part).toHaveLength(2);
    }
  });

  it("asks for nothing: it is wanted when the connection is slow", () => {
    expect(openingMarkup()).not.toMatch(/\b(?:src|href)="[^#]|url\((?!#)/);
  });

  // What a `use` draws is a tree of its own: `.opening .b` finds nothing in it,
  // and the sheet and the body come out black.
  it("draws what is used by selectors that see no further than it", () => {
    const html = openingMarkup();
    const used = /<defs>([\s\S]*?)<\/defs>/.exec(html)?.[1] ?? "";
    const classes = [...used.matchAll(/class="(\w+)"/g)].map(
      ([, name]) => name,
    );
    expect(new Set(classes)).toEqual(
      new Set(["a", "b", "c", "d", "k", "list"]),
    );
    for (const name of new Set(classes)) {
      expect(html, name).toMatch(new RegExp(`[},>]\\.${name}[,{]`));
      expect(html, name).not.toMatch(new RegExp(`[\\w)] \\.${name}[,{]`));
    }
  });

  it("points at parts it has, each name used once", () => {
    const html = openingMarkup();
    const ids = [...html.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    const wanted = [...html.matchAll(/href="#([^"]*)"|url\(#([^)]*)\)/g)].map(
      ([, use, url]) => use ?? url,
    );
    expect(wanted.length).toBeGreaterThan(100);
    expect([...new Set(wanted)].filter((id) => !ids.includes(id))).toEqual([]);
  });
});

describe("the runner", () => {
  const drawing = read("src/assets/potato-runner.svg");

  it("is the drawing that was chosen while it stands still", () => {
    const drawn = [...drawing.matchAll(/ d="([^"]*)"/g)].map(([, d]) => d);
    expect(drawn).toEqual([SHEET, TICK, BARS, still.limbs, BODY, EYES]);
    expect(still).toMatchObject({ body: "", look: "" });
    expect(drawing.split(still.sheet)).toHaveLength(4);
  });

  it("has the drawing's colours on a light ground", () => {
    const html = openingMarkup();
    const [light] = /\.opening\{--a:[^}]*\}/.exec(html) ?? [""];
    const mine = [...light.matchAll(/#\w{6}/g)].map(([hex]) => hex);
    const its = [...drawing.matchAll(/#\w{6}/g)].map(([hex]) => hex);
    expect(new Set(mine)).toEqual(new Set(its));
  });

  it.each(Object.entries(MOVES))(
    "%s: what is on the sheet is the same at both ends of the loop",
    (_, move) => {
      expect(move.at(0).rows).toBe(still.rows);
      expect(move.at(move.frames - 1).rows).toBe(still.rows);
      // And something happens to it between them.
      const rows = Array.from(
        { length: move.frames },
        (_, i) => move.at(i).rows,
      );
      expect(new Set(rows).size).toBeGreaterThan(1);
    },
  );

  it.each(Object.entries(MOVES))(
    "%s: one more frame would be the first again",
    (_, move) => {
      const numbers = (frame: number) => {
        const { sheet, limbs, body } = move.at(frame);
        return `${sheet} ${limbs} ${body}`.match(/-?[\d.]+/g)?.map(Number);
      };
      const first = numbers(0) ?? [];
      const next = numbers(move.frames) ?? [];
      expect(next).toHaveLength(first.length);
      expect(
        Math.max(...first.map((value, i) => Math.abs(value - (next[i] ?? 0)))),
      ).toBeLessThan(0.15);
    },
  );
});
