import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { beforeAll, describe, expect, it } from "vitest";
import { type TodouLook, todouLook } from "./todou-look.ts";

/**
 * Safari on an iPhone paints its status bar and its toolbar with the colour of
 * what is pinned at that edge of the page: the header, and a dialog's scrim
 * over it. It takes the part's `background-color`. A part that is drawn by a
 * gradient alone has several colours and gives none, and one with a
 * `backdrop-filter` is not even asked. For both Safari takes the page's own
 * ground, so Luna Desk had a pale strip over its blue header, and two bright
 * ones round a page that a dialog had darkened (T-1169, seen on iOS 26.4; the
 * rule is WebKit's `LocalFrameView::fixedContainerEdges`).
 *
 * So iOS gets a colour under the header and no grey on a scrim, by a condition
 * that only WebKit there meets. No other browser shows what either is for,
 * which makes both look like ones to tidy away; and none of them is to change
 * for it: the colour is a line along the header's edge on a screen at 125%.
 *
 * What it cannot see: the bars themselves, a skin's part other than the header
 * that is pinned to an edge, and orz's half of it, in which a scrim keeps the
 * colour that was there before it.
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

  it("nothing has a backdrop filter on iOS", () => {
    expect(filtered(ios)).toEqual([]);
  });
});
