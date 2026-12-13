import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * todou writes three rules on the window frame orz draws as the `::before` of
 * `Pane purpose="viewport"` (T-974): its own view transition group, a
 * transition of `top` while the header settles, and its right side held
 * still while a menu or a dialog locks the page. Each rests on how orz draws
 * that pseudo-element today, fixed to the window from `--viewport-top` and
 * `--viewport-gap`, and an upgrade that draws it otherwise would leave them
 * styling something else without a word. This reads both files as text, so
 * `vitest related` never lists it.
 *
 * What it cannot see: whether the rules still do what they are for, which
 * the browser smokes measure (`viewport-frame` in browser-layout-smoke,
 * page-scrollbar-smoke, frame-over-groups in collection-layout-smoke).
 */
const installed = createRequire(import.meta.url);
const PANE = readFileSync(installed.resolve("@orz/ui/components/pane"), "utf8");
const STYLES = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

const FRAME = '[data-slot="pane"][data-purpose="viewport"]::before';
/** How orz places the frame, which the three rules are written against. */
const PLACED = [
  "before:fixed",
  "before:top-(--viewport-top,0px)",
  "before:right-(--viewport-gap)",
];

/** The class lists pane.js gives the `viewport` purpose, one per table. */
function viewportLooks(pane: string): string[][] {
  return [...pane.matchAll(/^\s*viewport:\s*"([^"]*)"/gm)].map((m) =>
    (m[1] ?? "").split(/\s+/),
  );
}

function placedAsWritten(pane: string): boolean {
  return viewportLooks(pane).some((look) =>
    PLACED.every((name) => look.includes(name)),
  );
}

/** Every innermost block's declarations, by its selector, comments gone. */
function blocks(css: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (m[1] ?? "").trim().replace(/\s+/g, " ");
    const body = (m[2] ?? "").trim().replace(/\s+/g, " ");
    found.set(selector, [...(found.get(selector) ?? []), body]);
  }
  return found;
}

function declares(css: string, selector: string, declaration: string) {
  return (blocks(css).get(selector) ?? []).some((body) =>
    body.includes(declaration),
  );
}

const named = (css: string) =>
  declares(css, FRAME, "view-transition-name: todou-frame");
const settles = (css: string) =>
  declares(css, `html[data-header-settling] ${FRAME}`, "top 150ms ease-out");
const heldWhileLocked = (css: string) =>
  declares(
    css,
    `html body[data-scroll-locked] ${FRAME}`,
    "right: calc(var(--viewport-gap) + var(--page-scrollbar-width, 0px))",
  );

describe("orz draws the window frame as todou's rules expect", () => {
  it("places the viewport's ::before fixed, from --viewport-top and --viewport-gap", () => {
    expect(viewportLooks(PANE).length).toBeGreaterThan(0);
    expect(placedAsWritten(PANE)).toBe(true);
  });

  it("notices a frame placed otherwise", () => {
    for (const name of PLACED) {
      const damaged = PANE.replaceAll(name, "before:absolute");
      expect(placedAsWritten(damaged), name).toBe(false);
    }
  });
});

describe("styles.css writes its three rules on the frame", () => {
  it("names the frame's own view transition group", () => {
    expect(named(STYLES)).toBe(true);
  });

  it("moves the frame's top with the header as it settles", () => {
    expect(settles(STYLES)).toBe(true);
  });

  it("holds the frame's right side while the page is locked", () => {
    expect(heldWhileLocked(STYLES)).toBe(true);
  });

  it("notices each rule gone", () => {
    expect(named(STYLES.replace("todou-frame;", "none;"))).toBe(false);
    expect(settles(STYLES.replaceAll("top 150ms ease-out", ""))).toBe(false);
    expect(
      heldWhileLocked(
        STYLES.replace(
          "right: calc(var(--viewport-gap) + var(--page-scrollbar-width, 0px));",
          "",
        ),
      ),
    ).toBe(false);
  });
});
