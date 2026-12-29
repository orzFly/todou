import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { beforeAll, describe, expect, it } from "vitest";
import { type TodouLook, todouLook } from "./todou-look.ts";

/**
 * Safari on an iPhone paints its status bar and its toolbar with the colour of
 * what is pinned at that edge of the page. It takes the part's
 * `background-color`. A part that is drawn by a gradient alone has several
 * colours and gives none, and one with a `backdrop-filter` is not even asked.
 * For both Safari takes the page's own ground, so Luna Desk had a pale strip
 * over its blue header, and two bright ones round a page that a dialog had
 * darkened (T-1169, seen on iOS 26.4; the rule is WebKit's
 * `LocalFrameView::fixedContainerEdges`).
 *
 * While a dialog or a sheet is open, orz lays strips along both edges for
 * Safari to read, which draw nothing (UI-728). It reads what they are to be off
 * the page: the header with the scrim over it, or the title bar of a surface
 * that reaches the edge (UI-745). A gradient it cannot read, and takes what the
 * skin says in `--orz-bar-edge-*`, or else the plain `background-color`, so
 * each of these has to have one that goes with what is seen of it.
 *
 * iOS gets a colour under the header and no grey on a scrim, by a condition
 * that only WebKit there meets. No other browser shows what any of this is for,
 * which makes it look like something to tidy away; and none of them is to
 * change for it: the header's colour is a line along its edge on a screen at
 * 125%. By WebKit's source the strips are found before a scrim's filter is, and
 * the grey could come back on iOS; that has not been looked at there.
 *
 * What it cannot see: the bars themselves, which `scripts/safari-bars.mjs` works
 * out, and a skin's part other than these that is pinned to an edge.
 */
const SKINS = join(process.cwd(), "src/skins");
const skins = readdirSync(SKINS);

/** The skin's sheets in the order its `skin.css` has them. */
const skinSheet = (skin: string) =>
  [
    ...readFileSync(join(SKINS, skin, "skin.css"), "utf8").matchAll(
      /@import "(.+?)";/g,
    ),
  ]
    .map(([, file]) => readFileSync(join(SKINS, skin, file), "utf8"))
    .join("\n");

const SCRIMS = [
  "orz-dialog-overlay",
  "orz-sheet-overlay orz-sheet-overlay--overlay-dim",
  "orz-modal-page-scrim",
];

const SURFACES = [
  "orz-dialog-content",
  ...["left", "right", "top", "bottom"].map(
    (side) => `orz-sheet-content orz-sheet-content--side-${side}`,
  ),
];

const IOS = "(-webkit-touch-callout: none)";

/** The sheet without what a browser that is iOS's, or is not, leaves out. */
const readBy = (css: string, ios: boolean) => {
  const root = postcss.parse(css);
  root.walkAtRules("supports", (node) => {
    if (node.params === (ios ? `not ${IOS}` : IOS)) node.remove();
  });
  return root;
};

/** What has a backdrop filter, by its selector. */
const filtered = (root: postcss.Root) => {
  const found: string[] = [];
  root.walkDecls(/^(?:-webkit-)?backdrop-filter$/, ({ value, parent }) => {
    if (value !== "none") found.push((parent as postcss.Rule).selector);
  });
  return found;
};

describe.each(skins)("what Safari's bars are painted with in %s", (skin) => {
  const css = skinSheet(skin);
  const [ios, others] = [readBy(css, true), readBy(css, false)];
  const looks = new Map<postcss.Root, TodouLook>();
  beforeAll(async () => {
    for (const root of [ios, others]) {
      looks.set(
        root,
        await todouLook({ orz: ["@orz/ui/css/all.css"], extra: `${root}` }),
      );
    }
  });
  const groundOf = (root: postcss.Root, tag: string, name: string) => {
    const part = document.createElement(tag);
    part.className = name;
    const look = looks.get(root) as TodouLook;
    return look.on(part, { touch: true, width: 390 })["background-color"];
  };
  /** `todouLook` takes a variable that holds a gradient for a colour. */
  const pictures = new Set(
    [...css.matchAll(/(--[\w-]+):\s*[\w-]*gradient\(/g)].map(
      ([, name]) => `var(${name})`,
    ),
  );
  const COLOUR = /^(?!transparent|none|inherit|initial)./;

  it("the header has a colour under its gradient on iOS", () => {
    const ground = groundOf(ios, "header", "orz-masthead");
    expect(ground).toMatch(COLOUR);
    expect([...pictures]).not.toContain(ground);
  });

  it("and nowhere else: there it is a line along the header's edge", () => {
    const said = { picture: false, colour: false };
    others.walkRules(".orz-masthead", (rule) => {
      rule.walkDecls(/^background/, ({ prop, value }) => {
        if (prop === "background-color") said.colour = true;
        else if (pictures.has(value) || value.includes("gradient(")) {
          said.picture = true;
        }
      });
    });
    expect(said.picture && said.colour).toBe(false);
  });

  it("a scrim has a colour, which is all that darkens the page on iOS", () => {
    for (const scrim of SCRIMS) {
      expect(groundOf(ios, "div", scrim), scrim).toMatch(COLOUR);
    }
  });

  it("a dialog and a sheet have a colour, for the edge they reach", () => {
    for (const surface of SURFACES) {
      const ground = groundOf(ios, "div", surface);
      expect(ground, surface).toMatch(COLOUR);
      expect([...pictures], surface).not.toContain(ground);
    }
  });

  /**
   * What orz cannot read, a gradient, the skin says, and what it says is what
   * is seen beside the bar: the header under the scrim, a window's title bar,
   * and either end of the pane of places.
   */
  it("what stands along an edge in a gradient has its colour said", () => {
    const drawn = (tag: string, name: string, ...more: string[]) => {
      const part = document.createElement(tag);
      part.className = name;
      for (const each of more) {
        const child = document.createElement("div");
        child.className = each;
        part.append(child);
      }
      return part;
    };
    const look = (root: postcss.Root, part: Element) =>
      (looks.get(root) as TodouLook).on(part, { touch: true, width: 390 });
    // Not on iOS, where the header has a colour under its gradient.
    const isPicture = (part: Element) => {
      const { "background-image": image, "background-color": colour } = look(
        others,
        part,
      );
      return /gradient\(/.test(image ?? "") || pictures.has(colour ?? "");
    };
    const said = (part: Element, edge: string) =>
      look(ios, part)[`--orz-bar-edge-${edge}`];

    const header = isPicture(drawn("header", "orz-masthead"));
    for (const scrim of SCRIMS) {
      const top = said(drawn("div", scrim), "top");
      expect(top !== undefined, scrim).toBe(header);
    }
    const title = isPicture(drawn("h2", "orz-sheet-title"));
    for (const surface of SURFACES) {
      const top = said(drawn("div", surface), "top");
      expect(top !== undefined, surface).toBe(title);
    }
    const places =
      "todou-home-sidebar-places todou-home-sidebar-places--host-sheet";
    const sheet = drawn("div", SURFACES[1], places);
    if (!isPicture(sheet.children[0])) return;
    const plain = drawn("div", SURFACES[1]);
    expect(said(sheet, "top")).toMatch(COLOUR);
    expect(said(sheet, "top")).not.toBe(said(plain, "top"));
    expect(said(sheet, "bottom")).toMatch(COLOUR);
  });

  it("nothing has a backdrop filter on iOS", () => {
    expect(filtered(ios)).toEqual([]);
  });
});
