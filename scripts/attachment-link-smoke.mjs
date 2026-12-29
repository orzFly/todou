#!/usr/bin/env node
/**
 * A file named in a text (T-1214): words in the link's blue, a ground that
 * comes up under them once they are pointed at, and at their end a download,
 * where a press on them opens the file.
 *
 *   words-alone   At rest it is drawn as the reference beside it is: no
 *                 ground, edge or line, the same blue, as heavy as the text.
 *   comes-up      Pointed at, its ground is as high and of the colour as the
 *                 one under a reference, the download stands at its end, and
 *                 neither moves a word or makes anything scroll.
 *   lined         Where the system draws in its own colours, and no ground, a
 *                 line comes up round both in its place.
 *   opens         A press on the words opens the file, and saves nothing.
 *   saved-by-name One no viewer draws has no icon: a press on its words saves
 *                 it. Its ground is that of the others, and a line where the
 *                 system draws in its own colours.
 *   saves         A press on the icon saves the file from its `/download`
 *                 address, a page that would run as much as a text, and opens
 *                 nothing.
 *   keys          Tab goes from the words to the icon, which shows then, has a
 *                 ring and says what it saves; Enter saves it.
 *   in-a-row      In the timeline, where nothing comes after a name, the same:
 *                 the download is after one that a press opens and no other,
 *                 comes up on one ground with it, moves nothing, and makes its
 *                 row no higher.
 *   copied        A sentence dragged over, copied and pasted is the sentence.
 *   by-finger     The icon is in the line from the start, 24px wide, on the
 *                 line of the name's end at every width of a phone, and a tap
 *                 on it saves the file, as one on a name without an icon does.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/attachment-link-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes. Two browsers, one
 * after the other: whether a pointer can hover is the whole browser's to say.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const NAME = "attachment-link-smoke";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const LUNA = { theme: "luna-desk", mode: "light" };
const PLACES = {
  desk: { width: 1280, height: 900 },
  dark: { width: 1280, height: 900, theme: { mode: "dark" } },
  luna: { width: 1280, height: 900, theme: LUNA },
  phone: { width: 390, height: 844, mobile: true, touch: true },
  "luna-phone": {
    width: 390,
    height: 844,
    mobile: true,
    touch: true,
    theme: LUNA,
  },
};
/** A pointer's kind is a switch of the browser's. */
const pointer = (type, hover) =>
  `--blink-settings=primaryPointerType=${type},availablePointerTypes=${type},primaryHoverType=${hover},availableHoverTypes=${hover}`;
const MOUSE = pointer(4, 2);
const FINGER = pointer(2, 1);

/** The one sentence without a reference, so that all of it is copied. */
const SENTENCE =
  "Read guide.md, then the raw logs; the page itself is demo.html.";
/** Two more names of files that a press opens, for a phone to break lines at. */
const NAMED = ["what was written of it afterwards", "a page of its own"];
/** How long the ground takes to come up, and some. */
const SHOWN_MS = 500;

/** What every case asks the page with. */
function install() {
  const paragraph = (words) =>
    [...document.querySelectorAll(".orz-markdown p")].find((p) =>
      p.textContent.startsWith(words),
    );
  const link = (name) =>
    [...document.querySelectorAll(".orz-markdown .orz-attachment-link")].find(
      (a) => a.textContent === name,
    );
  const icon = (name) =>
    link(name)
      .closest(".orz-link-chip-group")
      ?.querySelector(".orz-link-chip-action") ?? null;
  const box = (el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  };
  /** Where every word of the page stands. */
  const words = () => {
    const found = [];
    const texts = document.createTreeWalker(
      document.querySelector("main"),
      NodeFilter.SHOW_TEXT,
    );
    const range = document.createRange();
    while (texts.nextNode()) {
      range.selectNodeContents(texts.currentNode);
      for (const { x, y } of range.getClientRects()) found.push([x, y]);
    }
    return found;
  };
  const wide = () => document.scrollingElement.scrollWidth;
  window.smoke = { paragraph, link, icon, box, words, wide };
}

const mouse = (page, type, { x, y }, more = {}) =>
  page.send("Input.dispatchMouseEvent", { type, x, y, ...more });
const press = async (page, at) => {
  const left = { button: "left", clickCount: 1 };
  await mouse(page, "mouseMoved", at);
  await sleep(SHOWN_MS);
  await mouse(page, "mousePressed", at, { ...left, buttons: 1 });
  await mouse(page, "mouseReleased", at, left);
};
const middle = ({ x, y, width, height }) => ({
  x: x + width / 2,
  y: y + height / 2,
});
const key = async (page, name, more = {}) => {
  const what = { key: name, code: name, ...more };
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...what });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...what });
};
const TAB = { windowsVirtualKeyCode: 9 };
const ENTER = { windowsVirtualKeyCode: 13, text: "\r" };
const boxOf = (page, what, name) =>
  evaluate(page, (w, n) => window.smoke.box(window.smoke[w](n)), what, name);
/** What was saved since the page opened, and whether a file is open. */
async function came(page) {
  await sleep(700);
  const open = await evaluate(
    page,
    () => document.querySelector("[role=dialog]") !== null,
  );
  return { open, saved: [...page.saved] };
}

async function wordsAlone(page) {
  const saw = await evaluate(page, () => {
    const seen = (el) => {
      const style = getComputedStyle(el);
      return {
        ground: style.backgroundColor,
        edge: style.borderTopWidth,
        line: style.textDecorationLine,
        blue: style.color,
        weight: style.fontWeight,
        shadow: /rgba?\((?!0, 0, 0, 0\))|oklab|oklch|color\(/.test(
          style.boxShadow.replaceAll(
            /color\([^)]*\/ 0\)|okl\w+\([^)]*\/ 0\)/g,
            "",
          ),
        ),
      };
    };
    const file = window.smoke.link("guide.md");
    const action = window.smoke.icon("guide.md");
    return {
      file: seen(file),
      reference: seen(document.querySelector("a[data-ref-chip]")),
      text: getComputedStyle(window.smoke.paragraph("Read")).fontWeight,
      icon: getComputedStyle(action).opacity,
    };
  });
  const { file, reference } = saw;
  return {
    ok:
      file.ground === "rgba(0, 0, 0, 0)" &&
      file.edge === "0px" &&
      file.line === "none" &&
      !file.shadow &&
      file.blue === reference.blue &&
      file.weight === saw.text &&
      saw.icon === "0",
    saw,
  };
}

async function comesUp(page) {
  const before = await evaluate(page, () => ({
    words: window.smoke.words(),
    wide: window.smoke.wide(),
  }));
  await mouse(
    page,
    "mouseMoved",
    middle(await boxOf(page, "link", "guide.md")),
  );
  await sleep(SHOWN_MS);
  const file = await evaluate(
    page,
    (was) => {
      const { link, icon, box, words, wide } = window.smoke;
      const ground = link("guide.md").parentElement.querySelector(
        ".orz-link-chip-ground[data-end]",
      );
      const now = words();
      const style = getComputedStyle(ground);
      const reach = Math.max(
        0,
        ...[...style.boxShadow.matchAll(/([\d.]+)px(?=,|$)/g)]
          .slice(0, 1)
          .map(([, px]) => Number(px)),
      );
      return {
        moved: Math.max(
          now.length === was.words.length ? 0 : 999,
          ...now.map(([x, y], i) =>
            Math.max(
              Math.abs(x - was.words[i]?.[0]),
              Math.abs(y - was.words[i]?.[1]),
            ),
          ),
        ),
        wider: wide() - was.wide,
        high: box(ground).height + 2 * reach,
        colour: style.backgroundColor,
        shown: style.opacity,
        icon: getComputedStyle(icon("guide.md")).opacity,
        gap:
          box(icon("guide.md")).x -
          (box(link("guide.md")).x + box(link("guide.md")).width),
      };
    },
    before,
  );
  await mouse(
    page,
    "mouseMoved",
    middle(
      await evaluate(page, () =>
        window.smoke.box(document.querySelector("a[data-ref-chip]")),
      ),
    ),
  );
  await sleep(SHOWN_MS);
  const reference = await evaluate(page, () => {
    const chip = document.querySelector("a[data-ref-chip]");
    return {
      high: window.smoke.box(chip).height,
      colour: getComputedStyle(chip).backgroundColor,
    };
  });
  return {
    ok:
      file.moved < 0.02 &&
      file.wider === 0 &&
      file.shown === "1" &&
      file.icon === "1" &&
      Math.abs(file.gap) < 6 &&
      Math.abs(file.high - reference.high) < 1.5 &&
      file.colour === reference.colour,
    saw: { ...file, reference },
  };
}

async function lined(page) {
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "forced-colors", value: "active" }],
  });
  const line = (selector) => {
    const style = getComputedStyle(document.querySelector(selector));
    return style.outlineStyle === "none"
      ? 0
      : Number.parseFloat(style.outlineWidth);
  };
  const saw = {};
  for (const [what, at, drawn] of [
    ["file", ".orz-attachment-link", ".orz-link-chip-ground[data-end]"],
    ["reference", "a[data-ref-chip]", "a[data-ref-chip]"],
  ]) {
    const box = await evaluate(
      page,
      (s) => window.smoke.box(document.querySelector(s)),
      at,
    );
    await mouse(page, "mouseMoved", middle(box));
    await sleep(SHOWN_MS);
    saw[what] = await evaluate(page, line, drawn);
  }
  return { ok: saw.file >= 1 && saw.reference >= 1, saw };
}

async function opens(page) {
  await press(page, middle(await boxOf(page, "link", "guide.md")));
  const saw = await came(page);
  return { ok: saw.open && saw.saved.length === 0, saw };
}

async function savedByName(page) {
  const name = "the raw logs";
  const before = await evaluate(page, () => window.smoke.words());
  const at = middle(await boxOf(page, "link", name));
  const ground = (selector, n) => {
    const el =
      selector === null
        ? window.smoke.link(n)
        : document.querySelector(selector);
    const style = getComputedStyle(el);
    // The one that reaches past the words, and not the halo under it.
    const past = [...style.boxShadow.matchAll(/([\d.]+)px(?=,|$)/g)][0]?.[1];
    return {
      high: window.smoke.box(el).height + 2 * Number(past ?? 0),
      colour: style.backgroundColor,
      line:
        style.outlineStyle === "none"
          ? 0
          : Number.parseFloat(style.outlineWidth),
    };
  };
  const pointedAt = async (selector, n) => {
    const box = selector
      ? await evaluate(
          page,
          (s) => window.smoke.box(document.querySelector(s)),
          selector,
        )
      : await boxOf(page, "link", n);
    await mouse(page, "mouseMoved", middle(box));
    await sleep(SHOWN_MS);
    return await evaluate(page, ground, selector, n);
  };
  const file = await pointedAt(null, name);
  const moved = await evaluate(
    page,
    (was) =>
      Math.max(
        ...window.smoke
          .words()
          .map(([x, y], i) =>
            Math.max(Math.abs(x - was[i]?.[0]), Math.abs(y - was[i]?.[1])),
          ),
      ),
    before,
  );
  const reference = await pointedAt("a[data-ref-chip]", null);
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "forced-colors", value: "active" }],
  });
  const { line } = await pointedAt(null, name);
  await page.send("Emulation.setEmulatedMedia", { features: [] });
  const icon = await evaluate(page, (n) => window.smoke.icon(n) !== null, name);
  await press(page, at);
  const after = await came(page);
  return {
    ok:
      !icon &&
      moved < 0.02 &&
      file.colour === reference.colour &&
      Math.abs(file.high - reference.high) < 1.5 &&
      line >= 1 &&
      !after.open &&
      after.saved.length === 1 &&
      after.saved[0].endsWith("/download/logs.tar.gz"),
    saw: { icon, moved, file, reference, line, ...after },
  };
}

async function inARow(page) {
  const saw = {};
  const row = (name) =>
    evaluate(
      page,
      (n) => {
        const { box, words } = window.smoke;
        const link = [
          ...document.querySelectorAll(".todou-attachment-link"),
        ].find((a) => a.textContent === n);
        const pair = link.closest(".todou-attachment-pair");
        const save = pair?.querySelector(".todou-attachment-save");
        const ground = getComputedStyle(pair ?? link);
        return {
          words: words(),
          high: box(link.closest("li")).height,
          link: box(link),
          from: box(link.querySelector("svg")).x,
          ground: ground.backgroundColor,
          save: save && {
            ...box(save),
            shown: Number(getComputedStyle(save).opacity),
          },
        };
      },
      name,
    );
  const clear = "rgba(0, 0, 0, 0)";
  const { touch } = PLACES[page.place];
  for (const [name, opens] of [
    ["guide.md", true],
    ["logs.tar.gz", false],
  ]) {
    const { words, ...before } = await row(name);
    if (!touch) await mouse(page, "mouseMoved", middle(before.link));
    await sleep(SHOWN_MS);
    const { words: after, ...pointed } = await row(name);
    const moved = Math.max(
      ...after.map(([x, y], i) =>
        Math.max(Math.abs(x - words[i]?.[0]), Math.abs(y - words[i]?.[1])),
      ),
    );
    const drawn = opens
      ? touch
        ? before.save?.shown === 1 && before.save.width >= 24
        : before.save?.shown === 0 && pointed.save?.shown > 0
      : !before.save;
    saw[name] = { before, pointed, moved, drawn };
    saw[name].ok =
      drawn &&
      moved < 0.02 &&
      (touch || (before.ground === clear && pointed.ground !== clear));
  }
  saw.level =
    Math.abs(saw["guide.md"].before.high - saw["logs.tar.gz"].before.high) <
      0.1 &&
    Math.abs(saw["guide.md"].before.from - saw["logs.tar.gz"].before.from) <
      0.1;
  const at = saw["guide.md"].before.save;
  if (at) await press(page, middle(at));
  const saved = await came(page);
  page.saved.length = 0;
  await press(page, middle(saw["guide.md"].before.link));
  const opened = await came(page);
  return {
    ok:
      saw["guide.md"].ok &&
      saw["logs.tar.gz"].ok &&
      saw.level &&
      !saved.open &&
      saved.saved.length === 1 &&
      opened.open &&
      opened.saved.length === 0,
    saw: { ...saw, saved, opened },
  };
}

async function saves(page) {
  const saw = [];
  for (const name of ["guide.md", "demo.html"]) {
    await mouse(page, "mouseMoved", middle(await boxOf(page, "link", name)));
    await sleep(SHOWN_MS);
    await press(page, middle(await boxOf(page, "icon", name)));
    saw.push(await came(page));
    page.saved.length = 0;
  }
  return {
    ok: saw.every(
      ({ open, saved }, i) =>
        !open &&
        saved.length === 1 &&
        saved[0].endsWith(["/download/guide.md", "/download/demo.html"][i]),
    ),
    saw,
  };
}

async function keys(page) {
  await evaluate(page, () => window.smoke.link("guide.md").focus());
  await key(page, "Tab", TAB);
  await sleep(SHOWN_MS);
  const at = await evaluate(page, () => {
    const style = getComputedStyle(document.activeElement);
    return {
      icon: document.activeElement === window.smoke.icon("guide.md"),
      shown: style.opacity,
      ring: style.outlineStyle,
    };
  });
  const { nodes } = await page.send("Accessibility.getFullAXTree");
  // The page as a whole is said to have the focus as well.
  const named = nodes.findLast(({ properties = [] }) =>
    properties.some((p) => p.name === "focused" && p.value.value === true),
  );
  const said = named && `${named.role.value} ${named.name.value}`;
  await key(page, "Enter", ENTER);
  const after = await came(page);
  return {
    ok:
      at.icon &&
      at.shown === "1" &&
      at.ring !== "none" &&
      said === "link Download guide.md" &&
      after.saved.length === 1 &&
      !after.open,
    saw: { ...at, said, ...after },
  };
}

/** One browser has one clipboard: the cases that copy wait for one another. */
let clipboard = Promise.resolve();
function copied(page) {
  const mine = clipboard.then(() => copyOnce(page));
  clipboard = mine.catch(() => {});
  return mine;
}
async function copyOnce(page) {
  const ends = await evaluate(page, () => {
    const p = window.smoke.paragraph("Read");
    const range = document.createRange();
    range.selectNodeContents(p);
    const sink = document.createElement("textarea");
    sink.id = "sink";
    sink.style = "position: fixed; bottom: 0; right: 0; width: 90px";
    document.body.append(sink);
    const first = range.getClientRects()[0];
    const end = [...range.getClientRects()].at(-1);
    return {
      from: { x: first.left + 1, y: first.top + first.height / 2 },
      to: { x: end.right + 30, y: end.top + end.height / 2 },
    };
  });
  await mouse(page, "mouseMoved", ends.from);
  await mouse(page, "mousePressed", ends.from, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  for (let i = 1; i <= 12; i++) {
    await mouse(
      page,
      "mouseMoved",
      {
        x: ends.from.x + ((ends.to.x - ends.from.x) * i) / 12,
        y: ends.from.y + ((ends.to.y - ends.from.y) * i) / 12,
      },
      { button: "left", buttons: 1 },
    );
    await sleep(20);
  }
  await mouse(page, "mouseReleased", ends.to, {
    button: "left",
    clickCount: 1,
  });
  const selected = await evaluate(page, () => getSelection().toString());
  const chord = (letter) =>
    key(page, letter, {
      code: `Key${letter.toUpperCase()}`,
      modifiers: 2,
      windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
    });
  await chord("c");
  await sleep(150);
  await evaluate(page, () => document.getElementById("sink").focus());
  await chord("v");
  await sleep(150);
  const pasted = await evaluate(
    page,
    () => document.getElementById("sink").value,
  );
  return { ok: pasted.trim() === SENTENCE, saw: { pasted, selected } };
}

async function byFinger(page) {
  const seen = [];
  for (let width = 300; width <= 430; width += 4) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(60);
    seen.push(
      ...(await evaluate(
        page,
        (named) =>
          ["guide.md", "demo.html", ...named].flatMap((name) => {
            const { link, icon, box, wide } = window.smoke;
            const at = box(icon(name));
            const end = [...link(name).getClientRects()].at(-1);
            const shown = getComputedStyle(icon(name)).opacity === "1";
            const beside =
              Math.abs(at.y + at.height / 2 - (end.top + end.height / 2)) < 6 &&
              at.x >= end.right - 6 &&
              at.x < end.right + 8;
            return shown && beside && at.width >= 24 && wide() <= innerWidth
              ? []
              : [{ width: innerWidth, name, shown, beside, at, wide: wide() }];
          }),
        NAMED,
      )),
    );
  }
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(200);
  const tapped = [];
  for (const [what, name] of [
    ["icon", "guide.md"],
    ["link", "the raw logs"],
  ]) {
    const { x, y } = middle(await boxOf(page, what, name));
    await page.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await page.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    tapped.push(await came(page));
    page.saved.length = 0;
  }
  const alone = await evaluate(
    page,
    () => window.smoke.icon("the raw logs") === null,
  );
  return {
    ok:
      seen.length === 0 &&
      alone &&
      tapped.every(({ open, saved }) => saved.length === 1 && !open),
    saw: { wrong: seen.slice(0, 3), of: seen.length, alone, tapped },
  };
}

/**
 * `[check, places, faults]`; a fault is a stylesheet that breaks it, or an edit
 * of one of the app's modules.
 */
const CHECKS = [
  [
    "words-alone",
    wordsAlone,
    ["desk", "dark", "luna"],
    {
      "a-box": ".orz-attachment-link { background: #fff !important }",
      "another-ink": ".orz-attachment-link { color: #333 !important }",
      "the-icon-stays": ".orz-link-chip-action { opacity: 1 !important }",
    },
  ],
  [
    "comes-up",
    comesUp,
    ["desk", "dark", "luna"],
    {
      "in-the-line":
        ".orz-link-chip-group:hover .orz-link-chip-action { position: static !important }",
      "a-ground-of-its-own":
        ".orz-link-chip-ground { background: rgb(0 0 0 / 8%) !important }",
      "a-taller-one":
        ".orz-link-chip-ground { --orz-link-chip-reach: 4px !important }",
    },
  ],
  [
    "lined",
    lined,
    ["desk", "luna"],
    {
      "none-round-a-file": ".orz-link-chip-ground { outline: none !important }",
      "none-round-a-reference": "a[data-ref-chip] { outline: none !important }",
    },
  ],
  [
    "opens",
    opens,
    ["desk"],
    {
      "no-press-taken":
        ".orz-attachment-link { pointer-events: none !important }",
    },
  ],
  [
    "saved-by-name",
    savedByName,
    ["desk", "dark", "luna"],
    {
      "an-icon-of-its-own": {
        module: "src/components/shared/markdown-view.tsx",
        from: 'displayOf(file, "viewer") !== null',
        to: "true",
      },
      "a-ground-of-its-own":
        ".orz-attachment-link { --orz-color-tone-2: rgb(0 0 0 / 8%) !important }",
      "a-taller-one":
        ".orz-attachment-link { --orz-link-chip-reach: 4px !important }",
      "no-line": ".orz-attachment-link { outline: none !important }",
    },
  ],
  [
    "in-a-row",
    inARow,
    ["desk", "dark", "luna", "phone"],
    {
      "none-at-all": ".todou-attachment-save { display: none !important }",
      "a-higher-row":
        ".todou-attachment-save svg { height: 2em !important; width: 2em !important }",
      "after-every-name": {
        module: "src/components/issue/attachment-list.tsx",
        from: "if (!opens) return link;",
        to: "",
      },
    },
  ],
  [
    "saves",
    saves,
    ["desk", "luna"],
    {
      "no-press-taken":
        ".orz-link-chip-action { pointer-events: none !important }",
    },
  ],
  [
    "keys",
    keys,
    ["desk", "luna"],
    {
      "out-of-reach": ".orz-link-chip-action { visibility: hidden !important }",
      "no-ring": ".orz-link-chip-action { outline: none !important }",
    },
  ],
  [
    "copied",
    copied,
    ["desk", "luna"],
    {
      "a-block-in-the-line": ".orz-link-chip-end { display: block !important }",
    },
  ],
  [
    "by-finger",
    byFinger,
    ["phone", "luna-phone"],
    {
      "waits-for-a-pointer": ".orz-link-chip-action { opacity: 0 !important }",
      "lets-go-of-the-name":
        ".orz-link-chip-group { white-space: normal !important } .orz-link-chip-end::before { content: none !important }",
    },
  ],
];
const CASES = CHECKS.flatMap(([name, run, places, faults]) =>
  places.map((on) => ({ name: `${name}-${on}`, run, on, faults })),
);

async function seed(stack) {
  let cookie = "";
  const send = async (method, path, body) => {
    const form = body instanceof FormData;
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        ...(form ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      body: form || body === undefined ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  await send("POST", "/auth/login");
  await send("POST", "/projects", {
    slug: "files",
    name: "Files",
    description: "",
  });
  await send("PUT", "/projects/files/references/format", { prefix: "FIL" });
  const card = async (title, body) =>
    (await send("POST", "/projects/files/issues", { title, body })).number;
  const other = await card("A card to name", "Named elsewhere.");
  const number = await card("Files in words", "Soon.");
  const upload = async (name, type, words) => {
    const form = new FormData();
    form.append("file", new File([words], name, { type }));
    form.append("issue_number", String(number));
    return (await send("POST", "/projects/files/attachments", form)).url;
  };
  const guide = await upload("guide.md", "text/markdown", "# Guide\n");
  const logs = await upload("logs.tar.gz", "application/gzip", "x");
  const page = await upload("demo.html", "text/html", "<h1>Demo</h1>");
  await send("PATCH", `/projects/files/issues/${number}`, {
    body: `Read [guide.md](${guide}), then [the raw logs](${logs}); the page itself is [demo.html](${page}).\n\nIt waits for FIL-${other}, which a second line of words follows.\n\nThen come [${NAMED[0]}](${guide}), all of it, and [${NAMED[1]}](${page}).`,
  });
  return { cookie, path: `/projects/files/issues/${number}` };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  const { theme, touch, ...viewport } = PLACES[test.on];
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 2, ...viewport },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        `(${install})()`,
        theme &&
          `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme: "default", mode: "light", ...theme } }))})`,
        fault &&
          !fault.module &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    page.place = test.on;
    page.saved = [];
    page.on("Page.downloadWillBegin", ({ url }) => page.saved.push(url));
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await browser.send("Browser.setDownloadBehavior", {
      behavior: "deny",
      browserContextId: context.browserContextId,
    });
    // A copy for each page: whether it was found is written on it.
    const edits = fault?.module ? [{ ...fault }] : [];
    if (edits.length > 0) await rewriteModules(page, edits);
    try {
      await page.navigate(`${stack.webUrl}${fixture.path}`);
      const drawn = (skin) =>
        document.querySelector("a[data-ref-chip]") !== null &&
        window.smoke.link("demo.html") !== undefined &&
        !document.querySelector('main [data-loading], [class*="skeleton"]') &&
        (document.documentElement.dataset.skin ?? null) === skin &&
        document.fonts.status === "loaded"
          ? document.scrollingElement.scrollHeight
          : null;
      let last = null;
      let still = 0;
      for (const end = Date.now() + 25_000; still < 5; await sleep(80)) {
        const now = await evaluate(page, drawn, theme?.theme ?? null).catch(
          () => null,
        );
        still = now !== null && now === last ? still + 1 : 0;
        last = now;
        if (Date.now() > end) throw new Error("the page was never drawn");
      }
      if (edits.some(({ applied }) => !applied))
        throw new Error("the fault was not injected");
      return await test.run(page);
    } finally {
      if (picture !== undefined) {
        const { data } = await page.send("Page.captureScreenshot", {
          format: "png",
        });
        writeFileSync(picture, Buffer.from(data, "base64"));
      }
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/${NAME}.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: `${NAME}-`,
      keep: args.keep,
    });
    const fixture = await seed(stack);
    for (const kind of [MOUSE, FINGER]) {
      const runs = tests
        .filter(({ on }) => (PLACES[on].touch ? FINGER : MOUSE) === kind)
        .flatMap((test) => [
          { test, name: test.name, wanted: true },
          ...Object.entries(test.faults).map(([fault, css]) => ({
            test,
            fault: css,
            name: `${test.name} / ${fault}`,
            wanted: false,
          })),
        ]);
      if (runs.length === 0) continue;
      const browser = await startBrowser({
        dir: stack.dir,
        chromium: stack.chromium,
        registerChild: stack.registerChild,
        args: [kind],
      });
      try {
        // The first page alone: Vite transforms the client for it.
        const [first] = runs;
        await once(browser, stack, fixture, first.test, first.fault).catch(
          () => {},
        );
        const turn = async () => {
          for (let run = runs.shift(); run; run = runs.shift()) {
            const picture = args.keep
              ? resolve(
                  stack.dir,
                  `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`,
                )
              : undefined;
            // One case that never gets where it measures costs the others
            // nothing.
            const { ok, saw } = await once(
              browser,
              stack,
              fixture,
              run.test,
              run.fault,
              picture,
            ).catch((error) => ({ ok: null, saw: String(error) }));
            if (ok === null) exitCode = 2;
            else if (ok !== run.wanted) exitCode ||= 1;
            console.log(
              `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok === null ? "not measured" : ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
            );
          }
        };
        await Promise.all([1, 2, 3].map(turn));
      } finally {
        await browser.close();
      }
    }
  } catch (error) {
    exitCode = 2;
    console.error(`${NAME}: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`${NAME}: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
