#!/usr/bin/env node
/**
 * The page fading out under what is pinned over it (T-1200), which only a
 * layout can check: under the bar of a list, the inbox, the search and a
 * spec, and under the head of a group or of a file below that.
 *
 *   fades         Nothing at the top of the page. As it is scrolled, a pixel
 *                 at a time over the hand-over from one head to the next, the
 *                 fade comes little by little until it is whole, one at a
 *                 time, no longer than the part of the page it is over, and a
 *                 head that is pinned has none over it.
 *   into-the-ground  Drawn whole, what is right under the pinned box is of the
 *                 box's own colour from one side to the other, the end of an
 *                 open row that reaches out of its groove included.
 *   stays         A group's head is over its rows, and under the bar once they
 *                 go by (T-1205).
 *   stops-clear   What Shift+Tab goes back up to is not in the fade.
 *   bar-in-use    A drag over the words of a spec's bar, and typing in the
 *                 search's, leave the page where it is: the room kept clear of
 *                 the fade is over the bar itself.
 *   under-the-bar  And so does a drag over the words right under a spec's,
 *                 which the fade is drawn over: the room is for a jump, and
 *                 not for a press.
 *   covers        Where the system draws in its own colours and takes gradients
 *                 away, not a pixel of the header and the bar changes as the
 *                 page goes by under them (T-1208).
 *   marks         There too, in Luna Desk: what is pressed, open and chosen has
 *                 a mark at its edge, and the words of what is pressed can be
 *                 read (T-1212).
 *   names         And on a phone each card of a list that is grouped by status
 *                 says its own, not in a colour alone (T-1212).
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/pinned-edge-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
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

const NAME = "pinned-edge-smoke";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const SLUG = "fade";
/** The length of a fade, and how far the page goes until it is whole. */
const FADE = 20;

const PLACES = {
  desk: { width: 1440, height: 800 },
  // The window scrolls the list here, and a pane above.
  window: { width: 900, height: 800 },
  phone: { width: 390, height: 760, mobile: true },
  black: { width: 1440, height: 800, theme: { mode: "dark", amoled: true } },
  luna: { width: 1440, height: 800, theme: { theme: "luna-desk" } },
  "luna-phone": {
    width: 390,
    height: 760,
    mobile: true,
    theme: { theme: "luna-desk" },
  },
};
const PAGES = {
  list: `/projects/${SLUG}`,
  inbox: "/inbox",
  search: `/projects/${SLUG}/search?q=words`,
  spec: `/projects/${SLUG}/issues/1/spec?v=2`,
  files: `/projects/${SLUG}/issues/1/spec?v=2&compare=1&view=source`,
};

/** What every case asks the page with. */
function install() {
  const box = (at) => {
    let el = at;
    while (el && el.getClientRects().length === 0) el = el.firstElementChild;
    return el?.getBoundingClientRect();
  };
  const scroller = () =>
    [...document.querySelectorAll("[data-pane-collection]")].find(
      (el) => el.offsetParent && el.scrollHeight > el.clientHeight + 4,
    ) ?? document.scrollingElement;
  const frames = () =>
    new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  const scrollBy = async (px) => {
    scroller().scrollTop += px;
    await frames();
  };
  /**
   * Each fade there, the box it hangs from and the part of the page it is
   * over. Not those of a card open beside what scrolls.
   */
  const edges = () =>
    [...scroller().querySelectorAll("[data-pinned-edge]")]
      .filter((el) => el.parentElement.getClientRects().length > 0)
      .map((el) => {
        const style = getComputedStyle(el);
        const at = el.getBoundingClientRect();
        const pinned = el.parentElement;
        const kept = /calc\(100% - ([\d.]+)px\)/.exec(style.clipPath);
        const length = kept ? Math.min(at.height, Number(kept[1])) : at.height;
        const own = pinned.getBoundingClientRect();
        return {
          head: pinned.matches(".todou-issue-list-head, .todou-spec-file-head"),
          drawn:
            style.display === "none" || style.backgroundImage === "none"
              ? 0
              : Number(style.opacity),
          from: at.top,
          to: at.top + length,
          top: own.top,
          bottom: own.bottom,
          left: own.left,
          right: own.right,
          starts: box(pinned.nextElementSibling)?.top ?? 0,
          ends: box(pinned.parentElement.lastElementChild)?.bottom ?? 0,
        };
      });
  window.smoke = { scroller, scrollBy, frames, edges };
}

/** The hand-over from one head to the next, or the bar's fade where none is. */
async function fades(page) {
  const saw = await evaluate(
    page,
    async (FADE) => {
      const { edges, scrollBy, scroller, frames } = window.smoke;
      scroller().scrollTop = 0;
      await frames();
      const atRest = edges().filter(({ drawn }) => drawn > 0).length;
      const [bar] = edges();
      const heads = edges().filter(({ head }) => head);
      let step = 0;
      let whole = 0;
      let together = 0;
      let over = 0;
      let veiled = 0;
      let before = null;
      const look = () => {
        const now = edges();
        // One that is under its own box is not there to be seen.
        const seen = now.map((e) => (e.to - e.bottom > 5 ? e.drawn : 0));
        if (before)
          for (const [i, one] of now.entries())
            if (seen[i] > 0 && before[i].seen > 0)
              step = Math.max(step, Math.abs(one.drawn - before[i].drawn));
        whole = Math.max(whole, ...seen);
        if (seen.filter((drawn) => drawn > 0).length > 1) together++;
        for (const [i, one] of now.entries())
          if (one.head && seen[i] > 0 && one.to > one.ends + 1) over++;
        const [first, ...rest] = now;
        if (
          first.drawn > 0.05 &&
          rest.some(({ top }) => Math.abs(top - first.bottom) < 0.5)
        )
          veiled++;
        before = now.map((one, i) => ({ ...one, seen: seen[i] }));
      };
      const walk = async (px) => {
        for (let i = 0; i < px; i++) {
          await scrollBy(1);
          look();
        }
      };
      look();
      // A bar with no head under it has a way to go before it is pinned.
      await walk(heads.length > 0 ? FADE * 2 + 30 : FADE + 110);
      if (heads.length > 1) {
        // Up to where the first head's part is about to end, and through it.
        const [now] = edges().filter(({ head }) => head);
        await scrollBy(now.ends - now.bottom - FADE - 10);
        before = null;
        await walk(FADE + 90);
      }
      return {
        atRest,
        heads: heads.length,
        pinned: bar.bottom > 0,
        whole,
        step: Math.round(step * 100) / 100,
        together,
        over,
        veiled,
      };
    },
    FADE,
  );
  return {
    ok:
      saw.atRest === 0 &&
      saw.whole === 1 &&
      saw.step <= 0.12 &&
      saw.together === 0 &&
      saw.over === 0 &&
      saw.veiled === 0,
    saw,
  };
}

/** The colours of a row of points on what is drawn now, and of one of them. */
async function colours(page, points) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  return evaluate(
    page,
    async (src, points) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
      g.drawImage(image, 0, 0);
      return points.map(([x, y]) =>
        [
          ...g.getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1)
            .data,
        ].slice(0, 3),
      );
    },
    data,
    points,
  );
}
const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const middle = (all) => all.toSorted((a, b) => a - b)[all.length >> 1];

async function intoTheGround(page, { beside }) {
  if (beside) {
    // A card open beside its list: its row has a point, out of the groove.
    await evaluate(page, () => {
      document.querySelectorAll(".todou-issue-row-title")[3].click();
    });
    await sleep(1500);
  }
  const at = await evaluate(
    page,
    async (beside) => {
      const { edges, scrollBy, frames } = window.smoke;
      await scrollBy(200);
      const lowest = () =>
        edges().findLast(({ drawn, to, bottom }) => drawn > 0 && to > bottom);
      if (beside) {
        const row = document
          .querySelector(".todou-issue-row [aria-current=page]")
          .closest(".todou-issue-row")
          .getBoundingClientRect();
        await scrollBy(row.top + row.height / 2 - lowest().from - 1);
      }
      await frames();
      const { from, bottom, left, right, drawn } = lowest();
      return { from, bottom, left, right, drawn };
    },
    beside ?? false,
  );
  await sleep(200);
  const under = at.from + 0.5;
  // Past the end of the groove is the page's own ground.
  const outside = beside
    ? Array.from({ length: 7 }, (_, i) => [at.right + 1.5 + i, under])
    : [];
  const inside = Array.from({ length: 60 }, (_, i) => [
    at.left + 14 + ((at.right - at.left - 28) * i) / 59,
    under,
  ]);
  const [ground, paper, ...drawn] = await colours(page, [
    [at.left + (at.right - at.left) * 0.62, at.bottom - 4],
    [at.right + 13, under],
    ...inside,
    ...outside,
  ]);
  const each = drawn.slice(0, inside.length).map((one) => apart(one, ground));
  const off = middle(each);
  // A letter still shows through by the three in a hundred the fade has lost.
  const most = Math.max(...each);
  const out = Math.max(
    0,
    ...drawn.slice(inside.length).map((one) => apart(one, paper)),
  );
  return {
    ok: at.drawn === 1 && off <= 3 && most <= 12 && out <= 3,
    saw: { drawn: at.drawn, off, most, out, ground, paper },
  };
}

/** Where a group's head is, before its rows go by and as they do. */
async function stays(page) {
  const saw = await evaluate(page, async () => {
    const { edges, scrollBy, scroller, frames } = window.smoke;
    scroller().scrollTop = 0;
    await frames();
    const heads = () => edges().filter(({ head }) => head);
    const lower = Math.max(...heads().map((e) => e.bottom - e.starts));
    // Twice, as the header of a phone goes on the way down.
    await scrollBy(200);
    await new Promise((done) => setTimeout(done, 400));
    const { top } = heads()[0];
    await scrollBy(40);
    return {
      heads: heads().length,
      lower: Math.round(lower * 10) / 10,
      off: Math.round((heads()[0].top - top) * 10) / 10,
      gone: Math.round(heads()[0].bottom - heads()[0].starts),
    };
  });
  return {
    ok:
      saw.heads > 1 &&
      saw.lower <= 1 &&
      Math.abs(saw.off) <= 1 &&
      saw.gone > 40,
    saw,
  };
}

/** Shift+Tab from the middle of a page that is scrolled, up out of sight. */
async function stopsClear(page) {
  await evaluate(page, async () => {
    const { scrollBy } = window.smoke;
    await scrollBy(1100);
    const links = document.querySelectorAll(
      ".todou-issue-row a, .todou-search-results a, .todou-spec-document a",
    );
    [...links]
      .find((el) => el.getBoundingClientRect().top > innerHeight / 2)
      .focus({ preventScroll: true });
  });
  const key = {
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  };
  const stops = [];
  for (let i = 0; i < 24; i++) {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await sleep(60);
    const clear = await evaluate(page, () => {
      const on = document.activeElement;
      if (
        !on.closest(
          ".todou-issue-row, .todou-search-results, .todou-spec-document",
        )
      )
        return null;
      const under = window.smoke
        .edges()
        .filter(({ drawn }) => drawn > 0)
        .map(({ to }) => to);
      return Math.round(on.getBoundingClientRect().top - Math.max(0, ...under));
    });
    if (clear !== null) stops.push(clear);
  }
  const least = Math.min(...stops);
  return { ok: stops.length > 8 && least >= -1, saw: { least, stops } };
}

/**
 * The words right under the bar, dragged over with the mouse. Not the search's:
 * all of a hit there is its link.
 */
async function underTheBar(page) {
  const at = await evaluate(page, async () => {
    const { scrollBy } = window.smoke;
    await scrollBy(700);
    const bar = document.querySelector(".todou-spec-toolbar");
    // To a line whose middle is in the fade, a pixel at a time.
    for (let i = 0; i < 200; i++, await scrollBy(1)) {
      const under = bar.getBoundingClientRect().bottom;
      const words = document.createTreeWalker(
        document.querySelector(".todou-spec-document"),
        NodeFilter.SHOW_TEXT,
      );
      while (words.nextNode()) {
        // A link would be dragged itself, with nothing selected.
        if (words.currentNode.parentElement.closest("a")) continue;
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        const { x, y, width, height } = range.getBoundingClientRect();
        const middle = y + height / 2;
        if (width > 90 && middle > under + 9 && middle < under + 13)
          return { x: x + 4, y: middle, under: middle - under };
      }
    }
    return null;
  });
  if (at === null) return { ok: false, saw: "no line of words in the fade" };
  const mouse = (type, by, buttons) =>
    page.send("Input.dispatchMouseEvent", {
      type,
      x: at.x + by,
      y: at.y,
      button: "left",
      buttons,
      clickCount: 1,
    });
  const where = () => evaluate(page, () => Math.round(scrollY));
  const from = await where();
  await mouse("mousePressed", 0, 1);
  for (let i = 1; i <= 9; i++) {
    await mouse("mouseMoved", i * 9, 1);
    await sleep(60);
  }
  await sleep(300);
  const to = await where();
  const selected = await evaluate(page, () => getSelection().toString().length);
  await mouse("mouseReleased", 81, 0);
  return { ok: from === to && selected > 5, saw: { from, to, selected, at } };
}

/** The bar of a page that is scrolled: its words dragged over, or typed in. */
async function barInUse(page, { of }) {
  const at = await evaluate(
    page,
    async (typed) => {
      await window.smoke.scrollBy(700);
      const box = (what) => {
        const { x, y, width, height } = what.getBoundingClientRect();
        return { x: x + Math.min(40, width / 4), y: y + height / 2 };
      };
      if (typed) return box(document.querySelector(".todou-search-bar input"));
      const words = document.createTreeWalker(
        document.querySelector(".todou-spec-toolbar"),
        NodeFilter.SHOW_TEXT,
      );
      while (words.nextNode())
        if (/^Keep the cursor/.test(words.currentNode.data)) {
          const range = document.createRange();
          range.selectNodeContents(words.currentNode);
          return box(range);
        }
      return null;
    },
    of === "search",
  );
  const mouse = (type, by, buttons) =>
    page.send("Input.dispatchMouseEvent", {
      type,
      x: at.x + by,
      y: at.y + (by % 2),
      button: "left",
      buttons,
      clickCount: 1,
    });
  const where = () => evaluate(page, () => Math.round(scrollY));
  const from = await where();
  await mouse("mousePressed", 0, 1);
  if (of === "search") {
    await mouse("mouseReleased", 0, 0);
    await sleep(200);
    await page.send("Input.insertText", { text: "a" });
    for (const key of ["b", "c"]) {
      await page.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key,
        text: key,
      });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key });
      await sleep(80);
    }
  } else {
    for (let i = 1; i <= 9; i++) {
      await mouse("mouseMoved", i * 13, 1);
      await sleep(60);
    }
  }
  await sleep(300);
  const to = await where();
  // What it was for has been done: words are selected, or typed.
  const used = await evaluate(page, () =>
    Math.max(
      getSelection().toString().length,
      document.activeElement.value?.length ?? 0,
    ),
  );
  if (of !== "search") await mouse("mouseReleased", 120, 0);
  return {
    ok: from === 700 && to === from && used > 5,
    saw: { from, to, used },
  };
}

/** The header and the bar in the system's colours, at two places of the page. */
async function covers(page) {
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "forced-colors", value: "active" }],
  });
  const at = await evaluate(page, async () => {
    const { edges, scrollBy } = window.smoke;
    await scrollBy(300);
    // Of a spec's own bar one number does change: which edit is in the window.
    for (const count of document.querySelectorAll(".todou-spec-toolbar-count"))
      count.style.visibility = "hidden";
    const { left, right, bottom } = edges()[0];
    return { x: left, width: right - left, height: bottom - 1 };
  });
  const shot = async () => {
    await sleep(400);
    // A clip is of the page, wherever the window is on it.
    const y = await evaluate(page, () => scrollY);
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      clip: { ...at, y, scale: 1 },
      captureBeyondViewport: false,
    });
    return data;
  };
  const before = await shot();
  // Not by a row's height, which would put one title where another was.
  await evaluate(page, () => window.smoke.scrollBy(37));
  const changed = await evaluate(
    page,
    async (...shots) => {
      const [one, other] = await Promise.all(
        shots.map(async (src) => {
          const image = new Image();
          image.src = `data:image/png;base64,${src}`;
          await image.decode();
          const { width, height } = image;
          const g = new OffscreenCanvas(width, height).getContext("2d");
          g.drawImage(image, 0, 0);
          return new Uint32Array(
            g.getImageData(0, 0, width, height).data.buffer,
          );
        }),
      );
      return one.reduce((n, pixel, i) => n + Number(pixel !== other[i]), 0);
    },
    before,
    await shot(),
  );
  return { ok: changed === 0, saw: { changed, ...at } };
}

/**
 * A photograph in the system's colours, read back in the page: of each box
 * its most common colour, and the contrast that the furthest from it has.
 */
async function read(page, boxes) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  return evaluate(
    page,
    async (src, places) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
      g.drawImage(image, 0, 0);
      const light = (rgb) =>
        rgb
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      return places.map((box) => {
        const seen = new Map();
        const { data: at } = g.getImageData(
          ...box.map((v) => Math.round(v * devicePixelRatio)),
        );
        for (let i = 0; i < at.length; i += 4) {
          const colour = at.slice(i, i + 3).join();
          seen.set(colour, (seen.get(colour) ?? 0) + 1);
        }
        const all = [...seen]
          .sort((a, b) => b[1] - a[1])
          .map(([colour]) => colour);
        const lights = all.map((colour) =>
          light(colour.split(",").map(Number)),
        );
        const far = lights.map((l) => {
          const [more, less] = [l, lights[0]].sort((a, b) => b - a);
          return (more + 0.05) / (less + 0.05);
        });
        return {
          ground: all[0],
          contrast: Math.round(Math.max(...far) * 100) / 100,
        };
      });
    },
    data,
    boxes,
  );
}

const inSystemColours = async (page) => {
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "forced-colors", value: "active" }],
  });
  await sleep(300);
};

async function marks(page) {
  await inSystemColours(page);
  const at = await evaluate(page, () => {
    // Within the border that each has whatever its state is, and short of
    // what is in it.
    const edge = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return [box.x + 2, box.y + box.height / 2 - 1, 4, 2];
    };
    const pressed = document.querySelector('.orz-button[aria-pressed="true"]');
    const words = document.createRange();
    words.selectNodeContents(pressed.querySelector("span") ?? pressed);
    const { x, y, width, height } = words.getBoundingClientRect();
    const page = document.body.getBoundingClientRect();
    return {
      canvas: [page.x + 1, innerHeight - 4, 2, 2],
      pressed: edge('.orz-button[aria-pressed="true"]'),
      chosen: edge('.orz-segmented-control-item[aria-pressed="true"]'),
      other: edge('.orz-segmented-control-item[aria-pressed="false"]'),
      open: edge(".orz-tree-row[data-current]"),
      shut: edge(".orz-tree-row:not([data-current])"),
      words: [x, y, width, height],
    };
  });
  const names = Object.keys(at);
  const saw = Object.fromEntries(
    (await read(page, Object.values(at))).map((one, i) => [names[i], one]),
  );
  const marked = ({ ground, contrast }) =>
    ground !== saw.canvas.ground || contrast >= 3;
  return {
    ok:
      ["pressed", "chosen", "open"].every((name) => marked(saw[name])) &&
      !marked(saw.other) &&
      !marked(saw.shut) &&
      saw.words.contrast >= 4.5,
    saw,
  };
}

async function names(page) {
  await inSystemColours(page);
  const rows = await evaluate(page, () =>
    [...document.querySelectorAll(".todou-issue-row .todou-status-pill")]
      .map((pill) => pill.lastElementChild)
      .map((name) => ({ name, at: name.getBoundingClientRect() }))
      .filter(({ at }) => at.top > 200 && at.bottom < innerHeight)
      .map(({ name, at }) => ({
        text: name.textContent,
        box: [at.x, at.y, Math.max(1, at.width), Math.max(1, at.height)],
      })),
  );
  const seen = await read(
    page,
    rows.map(({ box }) => box),
  );
  const saw = rows.map(({ text, box }, i) => ({
    text,
    width: Math.round(box[2]),
    contrast: seen[i].contrast,
  }));
  return {
    ok:
      saw.length >= 3 &&
      saw.every(({ width, contrast }) => width > 10 && contrast >= 4.5),
    saw,
  };
}

const FADES = {
  "whole-from-the-first": {
    css: ".todou-pinned-edge { opacity: 1 !important }",
  },
  "cut-off": {
    css: ".todou-pinned-edge { background-image: none !important }",
  },
};
const PART = {
  "past-the-end-of-its-part": {
    css: ".todou-pinned-edge { clip-path: none !important }",
  },
};
const CASES = [
  ...[
    ["list", "desk", PART],
    ["list", "window"],
    ["list", "phone"],
    ["list", "luna"],
    ["inbox", "desk"],
    ["search", "desk"],
    ["spec", "desk"],
    ["files", "desk", PART],
    ["files", "phone"],
  ].map(([of, on, more]) => ({
    name: `fades-${of}-${on}`,
    of,
    on,
    run: fades,
    faults: { ...FADES, ...more },
  })),
  ...[
    ["list", "desk"],
    ["list", "black"],
    ["list", "luna"],
    ["search", "desk"],
    ["spec", "desk"],
    ["files", "desk"],
  ].map(([of, on]) => ({
    name: `into-the-ground-${of}-${on}`,
    of,
    on,
    run: intoTheGround,
    faults: {
      "of-another-colour": {
        css: ".todou-pinned-edge { --ground: rgb(128 90 90) !important }",
      },
    },
  })),
  {
    name: "into-the-ground-open-row",
    of: "list",
    on: "desk",
    beside: true,
    size: { width: 1700, height: 800 },
    run: intoTheGround,
    faults: {
      "the-rows-alone": {
        css: ".todou-pinned-edge::before, .todou-pinned-edge::after { display: none !important }",
      },
    },
  },
  ...["desk", "phone", "luna"].map((on) => ({
    name: `stays-${on}`,
    of: "list",
    on,
    run: stays,
    faults: {
      "clipped-by-its-group": {
        css: ".todou-issue-rows { overflow: hidden !important }",
      },
    },
  })),
  ...[
    ["list", "desk"],
    ["list", "phone"],
    ["search", "desk"],
    ["spec", "desk"],
  ].map(([of, on]) => ({
    name: `stops-clear-${of}-${on}`,
    of,
    on,
    run: stopsClear,
    faults: {
      "no-room-for-it": {
        css: "html { scroll-padding: 0 !important } a, button { scroll-margin: 0 !important }",
      },
    },
  })),
  ...[
    ["list", "desk"],
    ["list", "luna"],
    ["search", "luna"],
    ["spec", "luna"],
  ].map(([of, on]) => ({
    name: `covers-${of}-${on}`,
    of,
    on,
    run: covers,
    faults: {
      "gradients-alone": {
        css: "@media (forced-colors: active) { .orz-masthead, [class*='-bar'], .todou-spec-toolbar { background-color: transparent !important } }",
      },
    },
  })),
  {
    name: "marks-files-luna",
    of: "files",
    on: "luna",
    run: marks,
    faults: {
      "by-their-grounds-alone": {
        css: "@media (forced-colors: active) { .orz-button, .orz-segmented-control-item, .orz-tree-row { outline: 0 !important } .orz-button { background: Canvas !important; color: CanvasText !important } .orz-tree-row::before { display: none !important } }",
      },
      "no-line-round-the-chosen": {
        css: ".orz-segmented-control-item { outline: 0 !important }",
      },
      "a-ground-behind-the-words": {
        css: ".orz-button { forced-color-adjust: auto !important }",
      },
    },
  },
  {
    name: "names-list-luna-phone",
    of: "list",
    on: "luna-phone",
    run: names,
    faults: {
      "the-colour-alone": {
        css: ".todou-status-pill { gap: 0 !important; font-size: 0 !important }",
      },
    },
  },
  {
    name: "under-the-bar-spec",
    of: "spec",
    on: "desk",
    run: underTheBar,
    faults: {
      // As it was with the fade told as a bar of its own (UI-719).
      "the-room-stays": {
        css: "html { scroll-padding-top: 160px !important }",
      },
    },
  },
  ...["spec", "search"].map((of) => ({
    name: `bar-in-use-${of}`,
    of,
    on: "desk",
    run: barInUse,
    faults: {
      // orz has the room end short of a bar in use (UI-704).
      "the-room-stays": {
        css: "html { scroll-padding-top: 140px !important }",
      },
    },
  })),
];

const WORDS = [
  "Keep the cursor where it was after a reload",
  "The digest lists a card twice when it moves",
  "Ask before an attachment is replaced",
  "Notify the watchers once for a burst of comments",
];

/** Two groups longer than the window, each in the list and in the inbox. */
async function seed(stack) {
  let cookie = "";
  const send = async (method, path, body, headers) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  const person = (method, path, body) =>
    send(method, path, body, cookie ? { cookie } : {});
  await person("POST", "/auth/login");
  const agent = await person("POST", "/agents", {
    login: "bot-one",
    display_name: "Bot one",
  });
  const { token } = await person("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  });
  const machine = (method, path, body) =>
    send(method, path, body, { authorization: `Bearer ${token}` });
  for (const slug of [SLUG, "other"]) {
    await person("POST", "/projects", {
      slug,
      name: slug === SLUG ? "Fade" : "Other",
      description: "",
    });
    await person("POST", `/projects/${slug}/members`, {
      login: "bot-one",
      role: "writer",
    });
    const statuses = (await person("GET", `/projects/${slug}/statuses`)).filter(
      ({ category }) => category === "open",
    );
    // In their turn, for the order they are listed in.
    const numbers = [];
    for (let i = 0; i < 44; i++) {
      const { number } = await person("POST", `/projects/${slug}/issues`, {
        title: `${WORDS[i % WORDS.length]}, card ${i + 1}`,
        body: "Words to be found.",
        status_id: statuses[i % 2].id,
      });
      numbers.push(number);
    }
    // Unread by what is said after it has all been read.
    await person("PUT", "/me/read", { projects: [slug] });
    for (const number of numbers.slice(0, 18))
      await machine("POST", `/projects/${slug}/issues/${number}/comments`, {
        body: "A word on it.",
      });
  }
  const text = (name, round) =>
    [
      `# ${name}`,
      ...Array.from(
        { length: 14 },
        (_, i) =>
          `## Part ${i + 1}\n\nA paragraph with [a link](https://example.com/${i}) in it, ${i % 2 && round === 2 ? "said another way" : "as it was"}.\n\n- one\n- two`,
      ),
    ].join("\n\n");
  for (const round of [1, 2])
    await machine("POST", `/projects/${SLUG}/issues/1/spec/push`, {
      files: ["design", "plan"].map((name) => ({
        path: `${name}.md`,
        body: `${text(name, round)}\n`,
      })),
    });
  return { cookie };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  const { theme, ...viewport } = { ...PLACES[test.on], ...test.size };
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
        fault?.css &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    const rewrites = fault?.rewrite ? [{ ...fault.rewrite }] : [];
    if (rewrites.length > 0) await rewriteModules(page, rewrites);
    try {
      await page.navigate(`${stack.webUrl}${PAGES[test.of]}`);
      // Drawn, and no longer growing.
      const drawn = (skin) => {
        const { edges, scroller } = window.smoke;
        if (
          edges().length === 0 ||
          document.querySelector('main [data-loading], [class*="skeleton"]') ||
          (document.documentElement.dataset.skin ?? null) !== skin ||
          document.fonts.status !== "loaded" ||
          scroller().scrollHeight < innerHeight * 1.3
        )
          return null;
        return scroller().scrollHeight;
      };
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
      if (rewrites.some(({ applied }) => !applied))
        throw new Error("the fault was never put in");
      return await test.run(page, test);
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
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const runs = tests.flatMap((test) => [
      { test, name: test.name, wanted: true },
      ...Object.entries(test.faults).map(([fault, how]) => ({
        test,
        fault: how,
        name: `${test.name} / ${fault}`,
        wanted: false,
      })),
    ]);
    // The first page alone: Vite transforms the client for it.
    const [first] = runs;
    await once(browser, stack, fixture, first.test, first.fault).catch(
      () => {},
    );
    const turn = async () => {
      for (let run = runs.shift(); run; run = runs.shift()) {
        const picture = args.keep
          ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
          : undefined;
        // One case that never gets where it measures costs the others nothing.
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
    await Promise.all([1, 2, 3, 4].map(turn));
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
