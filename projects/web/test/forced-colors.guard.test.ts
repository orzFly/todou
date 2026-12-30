import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { beforeAll, describe, expect, it } from "vitest";
import { LUNA_LOOKS } from "../src/skins/luna-desk/looks.ts";
import { sheetFiles } from "./look-css.ts";
import { type TodouLook, todouLook } from "./todou-look.ts";

/**
 * In Windows' high contrast mode a page has neither grounds nor shadows, and
 * they are all that a groove and a block of ours are drawn with: the options
 * of a question were words in a row (T-1085). orz gives its own parts a border
 * there. Ours take an outline, which moves nothing.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/css`.
 *
 * What it cannot see: a part drawn with neither of the two shadows, and
 * whether the outline is the one that is drawn.
 */
const DRAWN = /(?:^|\s)shadow-(?:groove|raised)(?=\s|$)/;
const EDGED = /(?:^|\s)forced-colors:(?:not-focus-visible:)?outline(?=\s|$)/;

/** Each has to match something: a cleared one is deleted from here. */
const EXEMPT: Record<string, string> = {
  ".todou-search-results": "each card in it is orz's, with a border of its own",
  ".todou-page-skeleton-column": "orz's placeholders in it have borders",
  ".todou-page-skeleton-section": "orz's placeholders in it have borders",
  ".todou-board-loading .orz-skeleton": "orz's placeholder, with a border",
  ".todou-block-comment-trigger": "orz's badge, with a border",
  ".todou-field-value--kind-status":
    "a button's border, where it can be pressed",
};

const drawn = [...sheetFiles(process.cwd())].flatMap(([sheet, css]) => {
  const found: { sheet: string; selector: string; edged: boolean }[] = [];
  postcss.parse(css).walkAtRules("apply", (node) => {
    if (!DRAWN.test(node.params) || node.parent?.type !== "rule") return;
    const { selector } = node.parent as postcss.Rule;
    found.push({
      sheet,
      selector: selector.replace(/\s+/g, " "),
      edged: EDGED.test(node.params),
    });
  });
  return found;
});

describe("what todou draws keeps its edges without colours (T-1085)", () => {
  it("reads the sheets", () => {
    expect(drawn.length).toBeGreaterThan(10);
  });

  it("outlines every groove and block", () => {
    expect(
      drawn
        .filter(({ selector, edged }) => !edged && !(selector in EXEMPT))
        .map(({ sheet, selector }) => `${sheet} ${selector}`),
    ).toEqual([]);
  });

  it("has no exemption left that is none", () => {
    const bare = new Set(
      drawn.filter(({ edged }) => !edged).map(({ selector }) => selector),
    );
    expect(Object.keys(EXEMPT).filter((s) => !bare.has(s))).toEqual([]);
  });
});

const SKINS = join(process.cwd(), "src/skins");

/** The skin's sheets in the order its `skin.css` has them. */
const skinSheet = (skin: string) =>
  [
    ...readFileSync(join(SKINS, skin, "skin.css"), "utf8").matchAll(
      /@import "(.+?)";/g,
    ),
  ]
    .map(([, file]) => readFileSync(join(SKINS, skin, file), "utf8"))
    .join("\n");

const skins = readdirSync(SKINS);
const looks = new Map<string, TodouLook>();
beforeAll(async () => {
  const orz = ["@orz/ui/css/all.css"];
  looks.set("the default look", await todouLook({ orz }));
  for (const skin of skins) {
    // Of a look that the skin turns off a page has only what lays it out, and
    // no ground of orz's stands in for one that the skin forgot (T-1277).
    const kept = orzSheets
      .filter(
        ({ file, path }) =>
          file.endsWith(".base.css") ||
          (existsSync(path.replace(/\.css$/, ".base.css")) &&
            !LUNA_LOOKS.some((of) => file === `${of}.css`)),
      )
      .map(({ kit, file }) => `@orz/${kit}/css/${file}`);
    looks.set(skin, await todouLook({ orz: kept, extra: skinSheet(skin) }));
  }
});

/**
 * Nor has it gradients, and a bar whose ground is one alone has none there:
 * the rows that scroll under it showed through between its words (T-1208). So
 * whatever is pinned over the page needs a colour under its picture, in every
 * look.
 *
 * What it cannot see: a system that keeps a gradient or drops a colour, a part
 * that orz pins and is not written here, and whether the ground is as large as
 * what is on it.
 */
const PANE = "orz-pane orz-pane--edge-none";
/** Each pinned box by the name it is found under, with the part that is its ground. */
const PINNED: Record<string, { html: string; ground: string }> = {
  "components/shell.tsx": {
    html: `<header class="orz-masthead"></header>`,
    ground: ".orz-masthead",
  },
  "components/layout/app-pane.tsx": {
    html: `<div class="orz-pane-group"><div class="${PANE} orz-pane--variant-sidebar"></div></div>`,
    ground: ".orz-pane",
  },
  "todou-issue-list-bar": {
    html: `<div class="todou-issue-list"><div class="todou-issue-list-bar"></div></div>`,
    ground: ".todou-issue-list-bar",
  },
  "todou-issue-list-head": {
    html: `<div class="todou-issue-list-head"><div class="todou-issue-list-head-ground"></div></div>`,
    ground: ".todou-issue-list-head-ground",
  },
  "todou-search-bar": {
    html: `<div class="todou-search-bar"></div>`,
    ground: ".todou-search-bar",
  },
  "components/issue/issue-return-row.tsx": {
    html: `<div class="todou-sticky-cap"><div class="todou-issue-return-row" data-state="shown"></div></div>`,
    ground: ".todou-issue-return-row",
  },
  "todou-timeline-run-ground": {
    html: `<div class="todou-timeline-run"><div class="todou-timeline-run-ground"></div></div>`,
    ground: ".todou-timeline-run-ground",
  },
  "todou-issue-dock": {
    html: `<div class="${PANE} todou-issue-dock"></div>`,
    ground: ".todou-issue-dock",
  },
  "todou-issue-dock beside a list": {
    html: `<div class="todou-page"><div class="todou-app-pane"></div><div class="${PANE} todou-issue-dock"></div></div>`,
    ground: ".todou-issue-dock",
  },
  "todou-spec-toolbar": {
    html: `<div class="${PANE} orz-pane--variant-toolbar todou-spec-toolbar"></div>`,
    ground: ".todou-spec-toolbar",
  },
  "todou-spec-file-head": {
    html: `<div class="orz-card todou-spec-file"><div class="orz-card-header todou-spec-file-head"></div></div>`,
    ground: ".todou-spec-file-head",
  },
  "todou-spec-composer": {
    html: `<div class="todou-spec-composer"></div>`,
    ground: ".todou-spec-composer",
  },
  "todou-activity-calendar-corner": {
    html: `<span class="todou-activity-calendar-corner"></span>`,
    ground: ".todou-activity-calendar-corner",
  },
  "todou-activity-calendar-label": {
    html: `<span class="todou-activity-calendar-label todou-activity-calendar-label--kind-weekday"></span>`,
    ground: ".todou-activity-calendar-label",
  },
  "orz's selection action": {
    html: `<div class="orz-selection-action"></div>`,
    ground: ".orz-selection-action",
  },
  "the point of orz's selection action": {
    html: `<div class="orz-selection-action"><span class="orz-selection-action-point"></span></div>`,
    ground: ".orz-selection-action-point::before",
  },
  "orz's sheet": {
    html: `<div class="orz-sheet-content"></div>`,
    ground: ".orz-sheet-content",
  },
  "orz's dialog": {
    html: `<div class="orz-dialog-content"></div>`,
    ground: ".orz-dialog-content",
  },
};

/** What a skin pins of itself, and draws no ground for in the default look. */
const PINNED_BY_A_SKIN: typeof PINNED = {
  ".orz-dialog-title:not([data-in-bar])": {
    html: `<div class="orz-dialog-content"><h2 class="orz-dialog-title"></h2></div>`,
    ground: ".orz-dialog-title",
  },
  ":is(.orz-popover-content, .orz-dropdown-menu-sub-content)[data-short] .orz-dropdown-menu-filter-box":
    {
      html: `<div class="orz-popover-content" data-short=""><div class="orz-dropdown-menu-filter-box"></div></div>`,
      ground: ".orz-dropdown-menu-filter-box",
    },
  ".todou-page-main nav:has(> .orz-tree)::before": {
    html: `<main class="todou-page-main"><nav><div class="orz-tree"></div></nav></main>`,
    ground: "nav::before",
  },
};

/** Pinned, and nothing to read is on a ground of its own. */
const GROUNDLESS: Record<string, string> = {
  "components/timeline/new-messages.tsx": "no height, and a button in it",
  "components/issue/heading-control.tsx": "a button and nothing else",
  "todou-composer-opener-layer": "a button and nothing else",
  "todou-issue-return-row-edge": "no height, and a line in it",
  "todou-page-corner": "no height, and a line in it",
  "pages/spec-view.tsx": "the files in a column of their own, and a line",
  "pages/issue-detail.tsx": "the details in a column of their own",
  "todou-settings-layout-sidebar": "in a column of its own",
  "pages/profile-settings.tsx": "a preview in a column of its own",
  "components/spec/passages.tsx": "nothing to see, a stop for the keyboard",
  ".orz-dialog-content > .orz-dialog-close": "a button on the title's ground",
};

/** Every tag that is pinned: its first class of ours, or the file it is in. */
const pinnedTags = (): string[] => {
  const src = join(process.cwd(), "src");
  const found = new Set<string>();
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    for (const [, words] of readFileSync(join(src, file), "utf8")
      .replace(/^\s*(?:\/\/|\*|\/\*|\{\/\*).*$/gm, "")
      .matchAll(/"((?:[^"\n]*[\s:])?(?:sticky|fixed)\s[^"\n]*)"/g)) {
      found.add(/\btodou-[\w-]+/.exec(words)?.[0] ?? file);
    }
  }
  return [...found].sort();
};

describe("what is pinned has a ground without pictures (T-1208)", () => {
  /** Variables that hold a gradient, which `todouLook` takes for a colour. */
  const pictures = new Set(
    skins.flatMap((skin) =>
      [...skinSheet(skin).matchAll(/(--[\w-]+):\s*[\w-]*gradient\(/g)].map(
        ([, name]) => name,
      ),
    ),
  );
  const groundOf = (
    look: string,
    { html, ground }: (typeof PINNED)[string],
  ) => {
    const page = document.createElement("div");
    page.innerHTML = html;
    const [, selector, pseudo] = /^(.*?)(::[\w-]+)?$/.exec(ground) ?? [];
    const part = page.querySelector(selector);
    if (part === null) throw new Error(`${ground} is not in ${html}`);
    return (looks.get(look) as TodouLook).on(
      part,
      { forcedColors: true, container: 1280 },
      pseudo,
    )["background-color"];
  };
  const bare = (look: string, boxes: typeof PINNED) =>
    Object.entries(boxes)
      .map(([name, box]) => [name, groundOf(look, box)])
      .filter(
        ([, ground = "transparent"]) =>
          /^(?:transparent|none|inherit|initial)$/.test(ground) ||
          pictures.has(/^var\((--[\w-]+)/.exec(ground)?.[1] ?? ""),
      )
      .map(([name]) => name);

  it("under every part in the default look", () => {
    expect(bare("the default look", PINNED)).toEqual([]);
  });

  it.each(skins)("under every part in %s", (skin) => {
    expect(bare(skin, { ...PINNED, ...PINNED_BY_A_SKIN })).toEqual([]);
  });

  it("asks about every tag that is pinned", () => {
    const tags = pinnedTags();
    expect(tags.length).toBeGreaterThan(15);
    expect(
      tags.filter((tag) => !(tag in PINNED) && !(tag in GROUNDLESS)),
    ).toEqual([]);
  });

  it.each(skins)("asks about all that %s pins", (skin) => {
    const pins: string[] = [];
    postcss.parse(skinSheet(skin)).walkDecls("position", (node) => {
      if (!/^(?:sticky|fixed)$/.test(node.value)) return;
      const { selector } = node.parent as postcss.Rule;
      pins.push(selector.replace(/\s+/g, " "));
    });
    expect(
      pins.filter((pin) => !(pin in PINNED_BY_A_SKIN) && !(pin in GROUNDLESS)),
    ).toEqual([]);
  });
});

/** Each word that is painted, by the class it is painted with. */
const PAINTED: Record<string, string> = {
  "todou-search-highlight": `<mark class="todou-search-highlight"></mark>`,
  "spec-mark-comment": `<div class="orz-markdown"><mark class="spec-mark-comment"></mark></div>`,
  "spec-mark-draft": `<div class="orz-markdown"><mark class="spec-mark-draft"></mark></div>`,
  "a link in one": `<div class="orz-markdown"><mark class="spec-mark-comment"><a href="#" class="orz-link"></a></mark></div>`,
  "code in one": `<div class="orz-markdown"><mark class="spec-mark-draft"><code class="orz-inline-code"></code></mark></div>`,
  "orz's own": `<mark class="orz-matched-text-mark"></mark>`,
};

/**
 * A `<mark>` is in the system's two colours for one there, and keeps only how
 * thin its own ground was: at 15% that was black words on black (T-1211). So
 * each says both colours itself, and what is in it with colours of its own does
 * not leave them.
 *
 * What it cannot see: words that a script paints by a highlight, a
 * `<mark>` in what a reader wrote, and what else can be in one.
 */
describe("what is painted is in the system's two colours for it (T-1211)", () => {
  it.each(["the default look", ...skins])("in %s", (name) => {
    const look = looks.get(name) as TodouLook;
    const inks = Object.entries(PAINTED).map(([of, html]) => {
      const page = document.createElement("div");
      page.innerHTML = html;
      const inner = [...page.querySelectorAll("*")].at(-1) as Element;
      const said = look.on(inner, { forcedColors: true, container: 1280 });
      return [of, said["background-color"], said.color].map((word) =>
        word?.replace(
          /^mark(text)?$/i,
          (_, text) => `Mark${text ? "Text" : ""}`,
        ),
      );
    });
    expect(inks).toEqual(
      Object.keys(PAINTED).map((of) => [of, "Mark", "MarkText"]),
    );
  });

  it("asks about every `<mark>` there is", () => {
    const src = join(process.cwd(), "src");
    const read = (file: string) => readFileSync(join(src, file), "utf8");
    const drawn = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) => [...read(file).matchAll(/^\s*<mark\b([^>]*)>/gm)])
      .map(([, said]) => said.trim());
    expect(drawn.length).toBeGreaterThan(1);
    // `MARK_CLASS` is the first of the list above.
    expect(new Set(drawn)).toEqual(new Set(["className={MARK_CLASS}"]));
    const spans = read("lib/rehype-decorations.ts");
    const kinds = [...spans.matchAll(/^ {2}(\w+): "mark",$/gm)].map(
      ([, kind]) =>
        new RegExp(`^ {2}${kind}: "([\\w-]+)",$`, "m").exec(spans)?.[1] ?? kind,
    );
    expect(kinds.length).toBeGreaterThan(1);
    expect(kinds.filter((kind) => !(kind in PAINTED))).toEqual([]);
  });
});

/**
 * What orz draws a line or a ground of the system's own for in high contrast,
 * where it is on, open, chosen or under the arrow keys: the class and the
 * state, and what a page has of it.
 */
const STATES: Record<string, string> = {
  "orz-attachment-list-row": `<div class="orz-attachment-list-row" data-selected=""></div>`,
  "orz-button": `<button class="orz-button orz-button--variant-ghost orz-toolbar-button" data-state="on"></button>`,
  "orz-button--variant-ghost": `<button class="orz-button orz-button--variant-ghost" aria-pressed="true"></button>`,
  "orz-button--variant-outline": `<button class="orz-button orz-button--variant-outline" aria-pressed="true"></button>`,
  "orz-button--variant-secondary": `<button class="orz-button orz-button--variant-secondary" aria-pressed="true"></button>`,
  "orz-dropdown-menu-checkbox-item": `<div class="orz-dropdown-menu-checkbox-item" data-highlighted=""></div>`,
  "orz-dropdown-menu-item": `<div class="orz-dropdown-menu-item" data-highlighted=""></div>`,
  "orz-dropdown-menu-radio-item": `<div class="orz-dropdown-menu-radio-item" data-highlighted=""></div>`,
  "orz-dropdown-menu-sub-trigger": `<div class="orz-dropdown-menu-sub-trigger" data-state="open"></div>`,
  "orz-filter-menu-row": `<div class="orz-filter-menu-row" data-highlighted=""></div>`,
  "orz-link-card": `<a class="orz-link-card" aria-current="true"></a>`,
  "orz-list-item": `<div class="orz-list-item orz-list-item--variant-listbox todou-issue-row" data-current=""></div>`,
  "orz-list-item, ticked": `<div class="orz-list-item orz-list-item--variant-listbox todou-issue-row" data-selected=""></div>`,
  "orz-list-item, lit": `<div class="orz-list-item orz-list-item--variant-listbox" data-highlighted=""></div>`,
  "orz-nav-list-link": `<a class="orz-nav-list-link" data-current=""></a>`,
  "orz-query-box-option": `<div class="orz-query-box-option" aria-selected="true"></div>`,
  "orz-segmented-control-item": `<button class="orz-segmented-control-item" aria-pressed="true"></button>`,
  "orz-staged-token": `<span class="orz-staged-token" data-selected=""></span>`,
  "orz-staged-token-space": `<span class="orz-staged-token-space" data-selected=""></span>`,
  "orz-tab-nav-link": `<a class="orz-tab-nav-link" data-current=""></a>`,
  "orz-tab-nav-overflow-trigger": `<button class="orz-tab-nav-overflow-trigger" data-current=""></button>`,
  "orz-table-row": `<tr class="orz-table-row" aria-current="true"></tr>`,
  "orz-table-row, ticked": `<tr class="orz-table-row" data-state="selected"></tr>`,
  "orz-tabs-overflow-trigger": `<button class="orz-tabs-overflow-trigger" data-current=""></button>`,
  "orz-tabs-trigger": `<button class="orz-tabs-trigger" data-current=""></button>`,
  "orz-theme-editor-mode-option": `<button class="orz-theme-editor-mode-option" aria-checked="true"></button>`,
  "orz-toggle": `<button class="orz-toggle" aria-pressed="true"></button>`,
  "orz-tree-row": `<div class="orz-tree-row" data-current=""></div>`,
};
/** An attribute that says so, as orz's selectors have it. */
const ORZ_STATE =
  /\[(?:data-current|data-selected|data-highlighted|aria-(?:current|pressed|selected|checked)|data-state="(?:on|selected)")/;

/** The sheets of orz's looks by part, over all of its packages. */
const ORZ = join(process.cwd(), "node_modules/@orz");
const orzSheets = readdirSync(ORZ).flatMap((kit) => {
  const from = join(ORZ, kit, "dist/css");
  return existsSync(from)
    ? readdirSync(from).map((file) => ({ kit, file, path: join(from, file) }))
    : [];
});

/**
 * orz's own looks say all that in high contrast, and those that Luna Desk draws
 * itself are not on the page: which file was open, where the arrow keys were
 * and what was pressed had no mark at all, each of them being a ground
 * (T-1212).
 *
 * What it cannot see: a state of todou's own parts, how well a line is seen
 * beside the others, and whether what it takes for drawn is.
 */
describe("what has a state shows it without a ground (T-1212)", () => {
  /** Whether a line or a ground of the system's own is drawn for the state. */
  const drawn = (look: TodouLook, element: Element) => {
    const media = { forcedColors: true, container: 1280 };
    const part = look.on(element, media);
    const before = look.on(element, media, "::before");
    return (
      !/^(?:none|dotted)$/.test(part["outline-style"] ?? "none") ||
      [part, before].some((of) =>
        /^highlight$/i.test(of["background-color"] ?? ""),
      )
    );
  };

  it("in Luna Desk, which draws these parts itself", async () => {
    const parts = orzSheets
      .filter(({ file }) => LUNA_LOOKS.some((of) => file === `${of}.base.css`))
      .map(({ kit, file }) => `@orz/${kit}/css/${file}`);
    const look = await todouLook({
      orz: parts,
      extra: skinSheet("luna-desk"),
    });
    const bare = Object.entries(STATES).filter(([, html]) => {
      const page = document.createElement("div");
      page.innerHTML = html.startsWith("<tr")
        ? `<table><tbody>${html}</tbody></table>`
        : html;
      return !drawn(look, [...page.querySelectorAll("*")].at(-1) as Element);
    });
    expect(bare.map(([name]) => name)).toEqual([]);
  });

  it("asks about every state that orz draws something for there", () => {
    const states = new Set<string>();
    for (const { file, path } of orzSheets) {
      if (!LUNA_LOOKS.some((of) => file === `${of}.css`)) continue;
      postcss.parse(readFileSync(path, "utf8")).walkAtRules("media", (at) => {
        if (!/forced-colors:\s*active/.test(at.params)) return;
        at.walkRules((rule) => {
          for (const [, classes, attributes] of rule.selector.matchAll(
            /((?:\.orz-[\w-]+)|:is\([^()]*\))((?:\[[^\]]*\])+)/g,
          )) {
            if (!ORZ_STATE.test(attributes)) continue;
            for (const [, name] of classes.matchAll(/\.(orz-[\w-]+)/g)) {
              states.add(name);
            }
          }
        });
      });
    }
    expect(states.size).toBeGreaterThan(15);
    expect([...states].filter((of) => !(of in STATES)).sort()).toEqual([]);
  });
});
