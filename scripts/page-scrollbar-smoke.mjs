#!/usr/bin/env node
/**
 * Real-browser geometry for the page scrollbar (T-821). A classic scrollbar
 * takes 15px of the page's width; the shell has to sit in the same place
 * whether the page scrolls or not, and whether a menu or a dialog has locked
 * scrolling or not: the centred column's left edge and the header's
 * right-hand cluster stay put, and a dialog's scrim still reaches the
 * window's right edge. The page's own scrollers scroll only what does not
 * fit (T-890): the spec page's file rail, with every file on screen, scrolls
 * neither way, and the issue page's details column never sideways. The
 * focus ring of the details' first row, the status, is not clipped at the
 * top of the column or of the phone's Details sheet (T-891). The comment
 * editor's completion panel, placed against the window, stays out of the
 * empty gutter beside a page that does not scroll, where nothing fixed is
 * drawn (T-896). A reader at the end of a page is still there once a menu has
 * opened: a page laid out wider for a moment is shorter by the lines that then
 * fit, and is left scrolled that much up (T-1283).
 * Usage: node scripts/page-scrollbar-smoke.mjs [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes. Unlike them it
 * keeps Chromium's scrollbars: hidden, a scrollbar takes no width and there
 * is nothing to measure.
 * Exit: 0 every check as expected; 1 an assertion; 2 a coverage check or the
 * infrastructure failed.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";
import { decode } from "./look-compare/lib/picture.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `page-scrollbar-smoke — the shell stays put beside a classic scrollbar

Usage: node scripts/page-scrollbar-smoke.mjs [--keep] [--help]

At 1280x800 with real scrollbars, measures the shell on a spec file that
fits the window and one that does not, a long issue and the board, and on
the two spec files again with the account menu and with the Finish review
dialog open (the long one scrolled down first). The main column's left edge
and the header's right-hand cluster must match the long spec file at rest
within 0.5px, but for the issue's column, which starts at the sidebar's
edge; while a menu or dialog is open, a fixed full-window box and the
dialog's scrim must reach the window's right edge, and the header must not
move vertically. The spec file rail, holding both files, must not scroll
either way, and the issue page's details column must not scroll sideways. With the status value focused, its focus ring must not reach past
the top edge of anything that clips it: in the details column at 1280, and
in the Details sheet opened at 390. In a 390-wide desktop window, on an
issue that fits it, the comment editor's # completion panel must lie
within where a fixed full-window box reaches, and its right edge must be
what a pointer there hits. In that window too, at the end of a spec whose
lines break elsewhere on a page 10px wider, the account menu must not scroll
the page.

Then eight fault runs each take away one part of the fix and must turn the
checks that part answers for red, so a pass is evidence the checks can fail.

All of that is with the browser's own bar, which a window has where its
primary pointer is no mouse, as in a headless browser. A second browser is
told that it has one, and there the bars are orz's (T-1112): the window's, the
list's and the sidebar's. At 1800x420, on the long issue beside the list, no
page may have a gutter; at rest there must be no bar; with the pointer over
the card, the list and the sidebar in turn, exactly that one must show, the
window's level with the list's; at 1280x420 on the list's own page the whole of
its bar must be drawn, over the toolbar and the group heads pinned there
(T-1179); dragging the window's by 60px must scroll the page by as much of its
height as the bar's way is of the page's; and with the account menu open on the
scrolled page nothing may have moved. Five more fault runs bring back the
browser's bar, keep every bar out, start the window's at the top of the window,
put the list's back under what is pinned, and put on the root the overflow that
makes a menu's lock carry the header away.

--keep  Retain isolated artifacts under .tmp/ after cleanup.
Exit codes: 0 pass, 1 assertion, 2 coverage or infrastructure error.
`;

const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1 };
/** Below `lg`, where the details are a sheet the Details button opens. */
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1 };
/**
 * PHONE's size in a desktop window. `newPage` emulates a phone below 640,
 * and a phone's scrollbar is an overlay that keeps no gutter.
 */
const NARROW = { ...PHONE, mobile: false };
const TOLERANCE = 0.5;
const SCROLL_Y = 1500;
const REFERENCE = "spec-long:idle";
/** Three columns, and too low for any of them to fit. */
const LOW = { width: 1800, height: 420, deviceScaleFactor: 1 };
/** What tells Chromium that its primary pointer is a mouse. */
const MOUSE =
  "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";
/** Longer than a bar stays once the pointer has gone. */
const LINGER = 1900;
/** At 1280 a card by itself keeps the sidebar, and starts where that ends (T-1085). */
const SIDEBAR = 212;

/**
 * `ring` measures the status value's focus ring once the sample is in its
 * state. `phone` and `narrow` samples are taken at PHONE and NARROW and
 * stand outside the shell's checks, which compare everything against the
 * 1280 reference.
 */
const SAMPLES = {
  "spec-long:idle": { page: "spec-long", state: "idle" },
  "spec-short:idle": { page: "spec-short", state: "idle" },
  "issue-long:idle": { page: "issue-long", state: "idle", ring: true },
  "issue-long:sheet": {
    page: "issue-long",
    state: "sheet",
    ring: true,
    phone: true,
  },
  "issue-short:complete": {
    page: "issue-short",
    state: "complete",
    narrow: true,
  },
  "spec-wrapped:end": { page: "spec-wrapped", state: "end", narrow: true },
  "board:idle": { page: "board", state: "idle" },
  "spec-short:menu": { page: "spec-short", state: "menu" },
  "spec-long:menu": { page: "spec-long", state: "menu" },
  "spec-short:dialog": { page: "spec-short", state: "dialog" },
  "spec-long:dialog": { page: "spec-long", state: "dialog" },
};
const LOCKED = [
  "spec-short:menu",
  "spec-long:menu",
  "spec-short:dialog",
  "spec-long:dialog",
];

/**
 * Each fault restores one pre-fix shape, as a stylesheet added once the
 * document is parsed or a script run before the page's own, and runs only
 * the samples that can see it.
 */
const FAULTS = {
  "no-gutter": {
    css: "html { scrollbar-gutter: auto !important; }",
    samples: [REFERENCE, "spec-short:idle"],
    red: ["column-steady:spec-short:idle", "header-steady:spec-short:idle"],
  },
  "no-release": {
    css: "html:has(body[data-scroll-locked]) { scrollbar-gutter: stable !important; }",
    samples: [REFERENCE, "spec-short:dialog", "spec-long:dialog"],
    red: [
      "scrim-full-width:spec-short:dialog",
      "scrim-full-width:spec-long:dialog",
    ],
  },
  "no-margin": {
    // In the layer of the rule it is to win over, as this is `!important`.
    css: "@layer base { html body[data-scroll-locked][data-scroll-locked][data-scroll-locked] { margin-right: 0 !important; } }",
    samples: [REFERENCE, ...LOCKED],
    red: LOCKED.map((name) => `column-steady:${name}`),
  },
  // While orz's mark for a gutter that stays is on the body, as the lock comes.
  "no-margin-at-first": {
    css: "@layer base { html body[data-orz-gutter][data-scroll-locked][data-scroll-locked] { margin-right: 0 !important; } }",
    samples: [REFERENCE, "spec-wrapped:end"],
    red: ["end-stays:spec-wrapped:end"],
  },
  // The part of the fix that answers for the rail is orz's own (UI-432): this
  // puts back its old drop line, drawn 3px past every row with no drag going.
  // Where it stood is written out, as orz draws it somewhere else by now.
  "resting-drop-line": {
    css: 'nav[aria-label="Files"] [data-slot="tree-row"] { position: relative !important; } nav[aria-label="Files"] [data-slot="tree-row"]::after { content: "" !important; position: absolute !important; inset: auto -3px -1px 0 !important; height: 2px !important; }',
    samples: [REFERENCE, "spec-short:idle"],
    red: ["rail-fits:spec-long:idle", "rail-fits:spec-short:idle"],
  },
  "no-details-room": {
    css: 'aside[aria-label="Details"] { margin-inline: 0 !important; padding-inline: 0 !important; }',
    samples: [REFERENCE, "issue-long:idle"],
    red: ["details-no-sideways:issue-long:idle"],
  },
  "no-details-rise": {
    css: 'aside[aria-label="Details"] { margin-block: 0 !important; padding-block: 0 !important; } [data-slot="sheet-body"] { padding-top: 0 !important; }',
    samples: [REFERENCE, "issue-long:idle", "issue-long:sheet"],
    red: [
      "status-ring-unclipped:issue-long:idle",
      "status-ring-unclipped:issue-long:sheet",
    ],
  },
  // The part of the fix that answers for the completion panel is orz's own
  // (UI-436): it places the panel inside the root's box. Reporting that box
  // as wide as `clientWidth`, which counts the empty gutter, hands it back
  // the reading it placed the panel by before.
  "no-root-box": {
    script: `{
      const read = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        const box = read.call(this);
        return this === document.documentElement
          ? new DOMRect(box.x, box.y, this.clientWidth, box.height)
          : box;
      };
    }`,
    samples: [REFERENCE, "issue-short:complete"],
    red: [
      "completion-in-window:issue-short:complete",
      "completion-edge-drawn:issue-short:complete",
    ],
  },
};

const MOUSE_FAULTS = {
  "mouse-browser-bar": {
    css: "html { scrollbar-width: auto !important; }",
    red: ["no-gutter:issue-long", "over-card"],
  },
  "mouse-bars-stay-out": {
    css: '[data-slot="page-scrollbar"], .os-scrollbar-vertical { opacity: 1 !important; visibility: visible !important; }',
    red: ["at-rest", "over-card", "over-list", "over-sidebar"],
  },
  "mouse-bar-from-the-top": {
    css: '[data-slot="page-scrollbar"] { top: 0 !important; }',
    red: ["window-level-with-list"],
  },
  "mouse-bar-under-heads": {
    css: ".os-scrollbar { z-index: auto !important; }",
    red: ["list-bar-whole"],
  },
  // What a library that draws a bar for the body leaves on the root (UI-633):
  // the lock's overflow on the body then stays the body's, and everything
  // sticky sticks to that.
  "mouse-root-overflow": {
    css: "html { overflow: hidden scroll !important; }",
    red: ["menu-moves-nothing"],
  },
};

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const slug = "page-scrollbar";
  await call("POST", "/projects", { slug, name: "Scrollbar", description: "" });
  const specIssue = await call("POST", `/projects/${slug}/issues`, {
    title: "Spec with a short and a long file",
    body: "One line.",
  });
  const longIssue = await call("POST", `/projects/${slug}/issues`, {
    title: "Long issue",
    body: Array.from(
      { length: 120 },
      (_, i) => `Paragraph ${i + 1} of a long body.`,
    ).join("\n\n"),
  });
  const shortIssue = await call("POST", `/projects/${slug}/issues`, {
    title: "Short issue",
    body: "Short enough to fit the window.",
  });
  // A row in the short issue's # panel, which lists every issue but the one
  // it is on: a title this long widens the panel to its cap, so at 390 the
  // panel is pushed against the window's right edge rather than reaching it.
  await call("POST", `/projects/${slug}/issues`, {
    title:
      "Write down which potatoes stick to the blade when wet, and which slide off",
    body: "One line.",
  });
  // Enough places for the sidebar to scroll in a low window.
  for (let i = 1; i <= 10; i++) {
    await call("POST", "/projects", {
      slug: `other-${i}`,
      name: `Other ${i}`,
      description: "",
    });
  }
  const longFile = [
    "# Design",
    "",
    ...Array.from(
      { length: 150 },
      (_, i) => `Line ${i + 1} of the long design document.\n`,
    ),
  ].join("\n");
  await call("POST", `/projects/${slug}/issues/${specIssue.number}/spec/push`, {
    message: "v1",
    files: [
      { path: "api/endpoints.md", body: "# Endpoints\n\nGET /things\n" },
      { path: "design.md", body: longFile },
    ],
  });
  // Of a spec, as a card keeps a reader at its end there by itself. From one
  // word to ninety: some of them need a line less on a wider page.
  const wrappedIssue = await call("POST", `/projects/${slug}/issues`, {
    title: "Spec with long lines",
    body: "One line.",
  });
  await call(
    "POST",
    `/projects/${slug}/issues/${wrappedIssue.number}/spec/push`,
    {
      message: "v1",
      files: [
        {
          path: "design.md",
          body: Array.from({ length: 90 }, (_, i) =>
            Array.from({ length: i + 1 }, (_, j) => `word${j}`).join(" "),
          ).join("\n\n"),
        },
      ],
    },
  );
  if (!cookie.includes("="))
    throw new Error("seed did not receive an auth cookie");
  const project = `${stack.webUrl}/projects/${slug}`;
  const spec = `${project}/issues/${specIssue.number}/spec?v=1&file=`;
  return {
    cookie,
    // Each page with the text that says its content has arrived.
    pages: {
      "spec-short": { url: `${spec}api/endpoints.md`, ready: "GET /things" },
      "spec-long": {
        url: `${spec}design.md`,
        ready: "Line 1 of the long design document.",
      },
      "issue-long": {
        url: `${project}/issues/${longIssue.number}`,
        ready: "Paragraph 1 of a long body.",
      },
      "issue-short": {
        url: `${project}/issues/${shortIssue.number}`,
        ready: "Short enough to fit the window.",
      },
      "spec-wrapped": {
        url: `${project}/issues/${wrappedIssue.number}/spec?v=1&file=design.md`,
        ready: "word0 word1",
      },
      board: { url: `${project}/board`, ready: "Long issue" },
      list: { url: project, ready: "Long issue" },
      "issue-long-beside": {
        url: `${project}/issues/${longIssue.number}?from=list`,
        ready: "Paragraph 1 of a long body.",
      },
    },
  };
}

/** Run inside Chromium: the shell's horizontal geometry, or null if absent. */
function measure() {
  const main = document.querySelector("main");
  const header = document.querySelector("header");
  const cluster = header?.querySelector(
    "[data-shell-row=primary] > div:last-child",
  );
  if (!main || !cluster) return null;
  // What a fixed full-window layer gets, as the scrim is one.
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  document.body.append(probe);
  const fixedRight = probe.getBoundingClientRect().right;
  probe.remove();
  const overlay = document.querySelector('[data-slot="dialog-overlay"]');
  const root = document.documentElement;
  // How far a scroller scrolls each way, null where the page has none.
  const spill = (el) =>
    el && {
      x: el.scrollWidth - el.clientWidth,
      y: el.scrollHeight - el.clientHeight,
    };
  let rail = document.querySelector('nav[aria-label="Files"]');
  while (rail && !["auto", "scroll"].includes(getComputedStyle(rail).overflowY))
    rail = rail.parentElement;
  return {
    innerWidth,
    mainLeft: main.getBoundingClientRect().left,
    clusterRight: cluster.getBoundingClientRect().right,
    headerTop: header.getBoundingClientRect().top,
    locked: document.body.hasAttribute("data-scroll-locked"),
    fixedRight,
    overlayRight: overlay ? overlay.getBoundingClientRect().right : null,
    scrolls: root.scrollHeight > innerHeight,
    scrollbar: innerWidth - root.clientWidth,
    rail: spill(rail),
    details: spill(document.querySelector('aside[aria-label="Details"]')),
  };
}

/**
 * Run inside Chromium: whether `text` has rendered and no finite animation is
 * still running. An endless one, a spinner, would otherwise never settle, nor
 * would the thumb of an overlay scrollbar, which a scroller's place animates.
 * A page's text is in `<main>`, or in the shell's pane for the collection it
 * holds there: from 1024 up the board stands in the pane and `<main>` is
 * empty (T-936).
 */
function settled(text) {
  const shown = [
    document.querySelector("main"),
    document.querySelector("[data-pane-collection]"),
  ]
    .map((place) => place?.textContent ?? "")
    .join("\n");
  return (
    shown.includes(text) &&
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== "running" ||
          a.effect?.getTiming().iterations === Infinity ||
          !(a.timeline instanceof DocumentTimeline),
      )
  );
}

/**
 * Run inside Chromium: with the status value focused as a keyboard leaves
 * it, how far its focus ring stays inside the top edge of everything that
 * clips it (negative: cut off by that much), and whether the details scroll
 * sideways. Null where there is no status value to focus.
 */
function ringRoom() {
  const value = document.querySelector(
    '[data-sidebar-section="status"] [data-field-value]',
  );
  if (!value) return null;
  value.focus({ preventScroll: true, focusVisible: true });
  const style = getComputedStyle(value);
  const reach =
    style.outlineStyle === "none"
      ? 0
      : Number.parseFloat(style.outlineWidth) +
        Number.parseFloat(style.outlineOffset);
  const ringTop = value.getBoundingClientRect().top - reach;
  // An ancestor clips at its padding box once it is not overflow: visible.
  let clipTop = Number.NEGATIVE_INFINITY;
  let clipper = null;
  for (let el = value.parentElement; el && el !== document.body; ) {
    const s = getComputedStyle(el);
    if (s.overflowY !== "visible" || s.overflowX !== "visible") {
      const top = el.getBoundingClientRect().top + el.clientTop;
      if (top > clipTop) {
        clipTop = top;
        clipper = el.getAttribute("data-slot") ?? el.tagName.toLowerCase();
      }
    }
    el = el.parentElement;
  }
  const details =
    document.querySelector('aside[aria-label="Details"]') ??
    document.querySelector('[data-slot="sheet-body"]');
  return {
    focused: document.activeElement === value,
    reach,
    room: Math.round((ringTop - clipTop) * 64) / 64,
    clipper,
    sideways: details ? details.scrollWidth - details.clientWidth : null,
  };
}

/**
 * Run inside Chromium: where the comment editor's completion panel lies
 * against where a fixed full-window box can be drawn, and whether a pointer
 * on the panel's last column of pixels lands on the panel. Null while no
 * panel is open.
 */
function completionRoom() {
  const panel = document.querySelector(".cm-tooltip-autocomplete");
  if (!panel) return null;
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  document.body.append(probe);
  const drawable = probe.getBoundingClientRect();
  probe.remove();
  const box = panel.getBoundingClientRect();
  // A whole pixel in: Chromium rounds the point, so 0.5px short of the
  // root's right edge hits nothing even with the panel inside it.
  const hit = document.elementFromPoint(
    box.right - 1,
    Math.min(box.top + box.height / 2, innerHeight - 1),
  );
  const root = document.documentElement;
  return {
    innerWidth,
    scrolls: root.scrollHeight > root.clientHeight,
    drawableLeft: drawable.left,
    drawableRight: drawable.right,
    left: box.left,
    right: box.right,
    rows: panel.querySelectorAll("li").length,
    edgeDrawn: hit !== null && panel.contains(hit),
  };
}

/** Run inside Chromium: the centre of the control that opens `state`. */
function opener(state) {
  const target =
    state === "menu"
      ? [...document.querySelectorAll("header button[aria-haspopup=menu]")].at(
          -1,
        )
      : state === "sheet"
        ? document.querySelector('button[aria-label="Details"]')
        : [...document.querySelectorAll("button")].find(
            (b) => b.textContent.trim() === "Finish review",
          );
  if (!target) return null;
  const r = target.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Run inside Chromium: whether `state`'s surface is open and still. */
function opened(state) {
  const surface =
    state === "menu"
      ? document.querySelector('[role="menu"]')
      : state === "sheet"
        ? document.querySelector(
            '[data-slot="sheet-content"] [data-sidebar-section="status"]',
          )
        : document.querySelector('[data-slot="dialog-overlay"]');
  return (
    surface !== null &&
    document.body.hasAttribute("data-scroll-locked") &&
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== "running" ||
          a.effect?.getTiming().iterations === Infinity ||
          !(a.timeline instanceof DocumentTimeline),
      )
  );
}

/**
 * The status value's ring as a keyboard user gets it. A key press first:
 * Chromium draws no focus-visible ring for a programmatic focus that follows
 * a click, and a click is what opened the Details sheet.
 */
async function measureRing(page) {
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: "Shift",
      code: "ShiftLeft",
      windowsVirtualKeyCode: 16,
    });
  return evaluate(page, ringRoom);
}

async function until(page, fn, arg, what) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(page, fn, arg).catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Two reads 300ms apart that agree: layout has stopped moving. */
async function stableMeasure(page, what) {
  let last = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const next = await evaluate(page, measure);
    if (next && last && JSON.stringify(next) === JSON.stringify(last))
      return next;
    last = next;
    await sleep(300);
  }
  throw new Error(`${what}: the shell never stopped moving`);
}

/** CodeMirror places the panel on a later frame than the keystroke. */
async function openCompletion(page, what) {
  const editor = '.cm-content[aria-label="Write a comment"]';
  await until(
    page,
    (selector) => document.querySelector(selector) !== null,
    editor,
    `${what}: the comment editor`,
  );
  await evaluate(
    page,
    (selector) => document.querySelector(selector).focus(),
    editor,
  );
  await page.send("Input.insertText", { text: "see #" });
  let last = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const next = await evaluate(page, completionRoom);
    if (next?.rows > 0 && JSON.stringify(next) === JSON.stringify(last))
      return next;
    last = next;
    await sleep(300);
  }
  throw new Error(`${what}: no completion panel held still`);
}

function faultScript({ css, script }) {
  return (
    script ??
    `document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = ${JSON.stringify(css)};
      document.head.append(style);
    });`
  );
}

async function sample(browser, fixture, name, fault) {
  const { page: pageName, state, ring, phone, narrow } = SAMPLES[name];
  const target = fixture.pages[pageName];
  const equals = fixture.cookie.indexOf("=");
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: phone ? PHONE : narrow ? NARROW : VIEWPORT,
      cookie: {
        name: fixture.cookie.slice(0, equals),
        value: fixture.cookie.slice(equals + 1),
        url: target.url,
      },
      scripts: fault ? [faultScript(FAULTS[fault])] : [],
    });
    await page.navigate(target.url);
    await until(page, settled, target.ready, `${name} content`);
    if (state !== "idle" && pageName.endsWith("-long")) {
      await evaluate(page, (y) => window.scrollTo(0, y), SCROLL_Y);
    }
    const before = await stableMeasure(page, name);
    if (state === "idle") {
      return {
        name,
        before,
        after: before,
        ring: ring ? await measureRing(page) : undefined,
      };
    }
    if (state === "complete") {
      return {
        name,
        before,
        after: before,
        completion: await openCompletion(page, name),
      };
    }
    const surface = state === "end" ? "menu" : state;
    const scrolled = () =>
      evaluate(page, () => ({
        y: scrollY,
        height: document.body.scrollHeight,
      }));
    if (state === "end") {
      await evaluate(page, () => scrollTo(0, document.body.scrollHeight));
      await stableMeasure(page, name);
    }
    const from = await scrolled();
    const at = await evaluate(page, opener, surface);
    if (!at) throw new Error(`${name}: nothing opens the ${surface}`);
    // Radix opens a menu on pointerdown, which an element.click() never sends.
    for (const type of ["mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", {
        type,
        x: at.x,
        y: at.y,
        button: "left",
        clickCount: 1,
      });
    await until(page, opened, surface, `${name} to open and lock scrolling`);
    const after = await stableMeasure(page, name);
    return {
      name,
      before,
      after,
      end: state === "end" ? { from, to: await scrolled() } : undefined,
      ring: ring ? await measureRing(page) : undefined,
    };
  } finally {
    await context.close();
  }
}

async function sweep(browser, fixture, names, fault) {
  const results = {};
  for (const name of names) {
    results[name] = await sample(browser, fixture, name, fault);
    console.log(
      `  SAMPLE ${fault ?? "layout"} ${name} ${JSON.stringify(results[name].after)}`,
    );
    if (results[name].ring !== undefined)
      console.log(
        `  RING ${fault ?? "layout"} ${name} ${JSON.stringify(results[name].ring)}`,
      );
    if (results[name].completion !== undefined)
      console.log(
        `  COMPLETION ${fault ?? "layout"} ${name} ${JSON.stringify(results[name].completion)}`,
      );
  }
  return results;
}

/** What has to hold for the run to have measured anything at all. */
function coverage(results) {
  const failures = [];
  const at = (name) => results[name]?.before;
  if (!(at(REFERENCE)?.scrollbar > 0))
    failures.push({
      name: "real-scrollbar-not-observed",
      detail: at(REFERENCE),
    });
  for (const [name, scrolls] of [
    ["spec-short:idle", false],
    ["spec-long:idle", true],
    ["issue-long:idle", true],
    // The page that never scrolls (T-821), whichever box holds it.
    ["board:idle", false],
  ]) {
    if (at(name) && at(name).scrolls !== scrolls)
      failures.push({
        name: scrolls ? "long-page-fits" : "short-page-scrolls",
        detail: name,
      });
  }
  for (const name of LOCKED) {
    if (results[name] && !results[name].after.locked)
      failures.push({ name: "lock-not-observed", detail: name });
  }
  // A ring is only measured on a value that holds the focus and draws one.
  for (const [name, result] of Object.entries(results)) {
    if (!SAMPLES[name].ring) continue;
    const ring = result.ring;
    if (!ring?.focused || !(ring.reach > 0))
      failures.push({ name: "ring-not-measured", detail: { name, ring } });
  }
  // The panel can only stray into a gutter that is there and holds no
  // scrollbar: a page that scrolls draws one there and leaves it out of
  // `clientWidth` itself.
  for (const [name, { completion }] of Object.entries(results)) {
    if (!completion) continue;
    if (
      completion.scrolls ||
      !(completion.drawableRight < completion.innerWidth - TOLERANCE)
    )
      failures.push({
        name: "empty-gutter-not-observed",
        detail: { name, completion },
      });
  }
  for (const [name, part] of [
    ["spec-short:idle", "rail"],
    ["spec-long:idle", "rail"],
    ["issue-long:idle", "details"],
  ]) {
    if (at(name) && !at(name)[part])
      failures.push({ name: `${part}-not-found`, detail: name });
  }
  return failures;
}

function checks(results) {
  const ref = results[REFERENCE].before;
  const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
  const out = [];
  for (const [name, { before, after, ring, completion, end }] of Object.entries(
    results,
  )) {
    const { page, state, phone, narrow } = SAMPLES[name];
    if (ring)
      out.push(
        {
          name: `status-ring-unclipped:${name}`,
          ok: ring.room >= 0,
          detail: ring,
        },
        {
          name: `details-no-sideways-focused:${name}`,
          ok: ring.sideways === 0,
          detail: ring,
        },
      );
    if (end)
      out.push({
        name: `end-stays:${name}`,
        ok: end.from.y > 0 && near(end.from.y, end.to.y),
        detail: end,
      });
    if (completion)
      out.push(
        {
          name: `completion-in-window:${name}`,
          ok:
            completion.left >= completion.drawableLeft - TOLERANCE &&
            completion.right <= completion.drawableRight + TOLERANCE,
          detail: completion,
        },
        {
          name: `completion-edge-drawn:${name}`,
          ok: completion.edgeDrawn,
          detail: completion,
        },
      );
    // The rest compares against the 1280 reference, which a phone or a
    // narrow window is not.
    if (phone || narrow) continue;
    if (page !== "board") {
      const expected = page.startsWith("issue") ? SIDEBAR : ref.mainLeft;
      out.push({
        name: `column-steady:${name}`,
        ok: near(after.mainLeft, expected),
        detail: { mainLeft: after.mainLeft, expected },
      });
    }
    out.push({
      name: `header-steady:${name}`,
      ok: near(after.clusterRight, ref.clusterRight),
      detail: { clusterRight: after.clusterRight, expected: ref.clusterRight },
    });
    if (state === "idle" && before.rail)
      out.push({
        name: `rail-fits:${name}`,
        ok: before.rail.x <= 0 && before.rail.y <= 0,
        detail: before.rail,
      });
    if (state === "idle" && before.details)
      out.push({
        name: `details-no-sideways:${name}`,
        ok: before.details.x <= 0,
        detail: before.details,
      });
    if (state === "idle") continue;
    out.push({
      name: `scrim-full-width:${name}`,
      ok:
        near(after.fixedRight, after.innerWidth) &&
        (state !== "dialog" || near(after.overlayRight, after.innerWidth)),
      detail: {
        fixedRight: after.fixedRight,
        overlayRight: after.overlayRight,
        innerWidth: after.innerWidth,
      },
    });
    out.push({
      name: `header-top-steady:${name}`,
      ok: near(after.headerTop, before.headerTop),
      detail: { before: before.headerTop, after: after.headerTop },
    });
  }
  return out;
}

/**
 * Run inside Chromium: which bars are out and where their thumbs stand, the
 * gutter, and the shell's parts that a lock could move.
 */
function bars() {
  const box = (element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const out = (bar) => {
    const { visibility, opacity } = getComputedStyle(bar);
    return visibility === "visible" && opacity === "1";
  };
  const thumbs = {};
  const windowBar = document.querySelector('[data-slot="page-scrollbar"]');
  if (windowBar && out(windowBar))
    thumbs.card = box(windowBar.firstElementChild);
  for (const [name, scroller] of [
    ["list", "[data-pane-collection]"],
    ["sidebar", '[data-pane] nav[aria-label="Home"] > div'],
  ]) {
    const bar = document
      .querySelector(scroller)
      ?.parentElement.querySelector(":scope > .os-scrollbar-vertical");
    if (
      bar &&
      out(bar) &&
      // Drawn at no opacity of its own where all of it is in view.
      !bar.classList.contains("os-scrollbar-unusable")
    )
      thumbs[name] = box(bar.querySelector(".os-scrollbar-handle"));
  }
  const root = document.documentElement;
  const at = (selector) => {
    const element = document.querySelector(selector);
    return element && box(element);
  };
  return {
    thumbs,
    gutter: innerWidth - root.getBoundingClientRect().width,
    scrollY,
    range: root.scrollHeight - innerHeight,
    innerHeight,
    locked: document.body.hasAttribute("data-scroll-locked"),
    shell: {
      header: at("header"),
      cluster: at("header [data-shell-row=primary] > div:last-child"),
      list: at("[data-pane-collection]"),
      sidebar: at("[data-pane] nav"),
      main: at("main"),
    },
  };
}

/**
 * Run inside Chromium: the list's thumb in a colour nothing else has, opaque,
 * so that a pixel of it is told from whatever lies over it. And what is pinned
 * beside it, which is what could.
 */
function dyeListBar(colour) {
  const bar = document
    .querySelector("[data-pane-collection]")
    .parentElement.querySelector(":scope > .os-scrollbar-vertical");
  const handle = bar.querySelector(".os-scrollbar-handle");
  handle.style.setProperty("background", colour, "important");
  handle.style.setProperty("transition", "none", "important");
  const { left, top, width, height } = handle.getBoundingClientRect();
  return {
    thumb: { left, top, width, height },
    pinned: [".todou-issue-list-bar", ".todou-issue-list-head"].map((of) => {
      const box = document.querySelector(of).getBoundingClientRect();
      return { of, top: box.top, bottom: box.bottom };
    }),
  };
}

/** Of the thumb's rows of pixels, less its round ends, those drawn whole. */
async function listBarDrawn(page) {
  const { thumb, pinned } = await evaluate(page, dyeListBar, "rgb(255 0 255)");
  await sleep(100);
  const end = thumb.width / 2;
  const { data } = await page.send("Page.captureScreenshot", {
    format: "png",
    clip: {
      x: thumb.left + 1,
      y: thumb.top + end,
      width: thumb.width - 2,
      height: Math.floor(thumb.height - 2 * end),
      scale: 1,
    },
  });
  const { width, height, depth, pixels } = decode(Buffer.from(data, "base64"));
  let whole = 0;
  for (let y = 0; y < height; y++) {
    let dyed = 0;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * depth;
      if (pixels[at] > 240 && pixels[at + 1] < 15 && pixels[at + 2] > 240)
        dyed++;
    }
    if (dyed === width) whole++;
  }
  return { thumb, pinned, rows: height, whole };
}

const pointer = (page, type, x, y, more = {}) =>
  page.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "none",
    pointerType: "mouse",
    ...more,
  });

/** The three bars under a real mouse; `failures` is what was not there to read. */
async function mouseSweep(browser, fixture, fault) {
  const equals = fixture.cookie.indexOf("=");
  const context = await browser.newContext();
  const out = [];
  const failures = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail });
  const near = (a, b, by = 1) => Math.abs(a - b) <= by;
  const only = (seen, name) =>
    Object.keys(seen.thumbs).join() === (name === null ? "" : name);
  try {
    const visit = async (viewport, name) => {
      const { url, ready } = fixture.pages[name];
      const page = await context.newPage({
        viewport,
        cookie: {
          name: fixture.cookie.slice(0, equals),
          value: fixture.cookie.slice(equals + 1),
          url,
        },
        scripts: fault ? [faultScript(MOUSE_FAULTS[fault])] : [],
      });
      await page.navigate(url);
      await until(page, settled, ready, `${name} content`);
      await stableMeasure(page, name);
      return page;
    };
    for (const name of fault ? [] : ["spec-short", "spec-long", "board"]) {
      const page = await visit(VIEWPORT, name);
      const { gutter } = await evaluate(page, bars);
      add(`no-gutter:${name}`, gutter === 0, { gutter });
      await page.close();
    }
    // By itself, and no wider than its rows go: beside a card, or centred in
    // more room, what is pinned ends short of the bar.
    if (!fault || fault === "mouse-bar-under-heads") {
      const page = await visit({ ...LOW, width: 1280 }, "list");
      await pointer(page, "mouseMoved", 900, 300);
      await sleep(LINGER);
      const drawn = await listBarDrawn(page);
      const { thumb, pinned } = drawn;
      add("list-bar-whole", drawn.whole === drawn.rows, drawn);
      if (
        !pinned.every(
          ({ top, bottom }) =>
            top < thumb.top + thumb.height && bottom > thumb.top,
        )
      )
        failures.push({ name: "nothing-pinned-beside-the-bar", drawn });
      await page.close();
    }
    const page = await visit(LOW, "issue-long-beside");
    // Until it stays: a card on its way in can still put the page elsewhere.
    for (let i = 0, still = 0; i < 40 && still < 4; i++) {
      await evaluate(page, () => window.scrollTo(0, 0));
      await sleep(200);
      still = (await evaluate(page, () => scrollY)) === 0 ? still + 1 : 0;
    }
    // On the header, which is over none of the three.
    await pointer(page, "mouseMoved", 900, 20);
    await sleep(LINGER);
    const rest = await evaluate(page, bars);
    add("no-gutter:issue-long", rest.gutter === 0, { gutter: rest.gutter });
    add("at-rest", only(rest, null), rest.thumbs);
    if (rest.range < 500) failures.push({ name: "long-page-fits", rest });
    const over = {};
    for (const [name, x] of [
      ["card", 1200],
      ["list", 420],
      ["sidebar", 100],
    ]) {
      await pointer(page, "mouseMoved", x, 250);
      await sleep(LINGER);
      over[name] = await evaluate(page, bars);
      add(`over-${name}`, only(over[name], name), over[name].thumbs);
    }
    const card = over.card.thumbs.card;
    const list = over.list.thumbs.list;
    add(
      "window-level-with-list",
      card !== undefined && list !== undefined && near(card.top, list.top),
      { card, list },
    );
    if (card !== undefined) {
      const x = (card.left + card.right) / 2;
      const y = (card.top + card.bottom) / 2;
      await pointer(page, "mouseMoved", x, y);
      await sleep(300);
      const press = { button: "left", buttons: 1, clickCount: 1 };
      await pointer(page, "mousePressed", x, y, press);
      for (let by = 10; by <= 60; by += 10)
        await pointer(page, "mouseMoved", x, y + by, press);
      await sleep(200);
      const dragged = await evaluate(page, bars);
      await pointer(page, "mouseReleased", x, y + 60, press);
      // The bar ends as far from the window's foot as it begins under the
      // header, within the pixel that `window-level-with-list` allows.
      const header = dragged.shell.header.bottom;
      const way =
        dragged.innerHeight -
        2 * (card.top - header) -
        header -
        (y - card.top) * 2;
      const expected = (60 / way) * dragged.range;
      add("drags-the-page", near(dragged.scrollY, expected, expected * 0.05), {
        scrollY: dragged.scrollY,
        expected,
      });
    } else add("drags-the-page", false, null);
    await evaluate(page, () => window.scrollTo(0, 300));
    await sleep(300);
    const before = await evaluate(page, bars);
    const at = await evaluate(page, opener, "menu");
    // Read with the button still down, which is when Radix opens the menu: a
    // header that went from under the pointer would take the release with it.
    const press = { button: "left", clickCount: 1 };
    await pointer(page, "mousePressed", at.x, at.y, press);
    await until(page, opened, "menu", "the menu to open and lock scrolling");
    await sleep(300);
    const after = await evaluate(page, bars);
    await pointer(page, "mouseReleased", at.x, at.y, press);
    if (!after.locked) failures.push({ name: "lock-not-observed" });
    add(
      "menu-moves-nothing",
      after.scrollY === before.scrollY &&
        JSON.stringify(after.shell) === JSON.stringify(before.shell),
      { before: before.shell, after: after.shell },
    );
  } finally {
    await context.close();
  }
  return { outcome: out, failures };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--keep", "--help"].includes(arg))) {
    console.error("Unknown argument. Try --help.");
    return 2;
  }
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const keep = args.includes("--keep");
  let stack;
  let exitCode = 0;
  const runs = [];
  const record = (name, { failures, outcome }, requiredRed = []) => {
    const red = outcome.filter((c) => !c.ok).map((c) => c.name);
    const pass =
      failures.length === 0 &&
      (requiredRed.length === 0
        ? red.length === 0
        : requiredRed.every((n) => red.includes(n)));
    runs.push({
      name,
      status: pass ? "pass" : "fail",
      coverage: failures,
      requiredRed,
      red,
      checks: outcome,
    });
    console.log(
      `RUN ${JSON.stringify({ name, pass, coverage: failures, requiredRed, red })}`,
    );
    for (const c of outcome)
      console.log(
        `  ${c.ok ? "ok  " : "RED "} ${c.name} ${JSON.stringify(c.detail)}`,
      );
    if (failures.length > 0) exitCode = 2;
    else if (!pass) exitCode = Math.max(exitCode, 1);
  };

  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "page-scrollbar-smoke-",
      keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      hideScrollbars: false,
    });
    stack.addCleanup(() => browser.close());
    const swept = async (names, fault) => {
      const results = await sweep(browser, fixture, names, fault);
      return { failures: coverage(results), outcome: checks(results) };
    };
    record("layout", await swept(Object.keys(SAMPLES), null));
    for (const [fault, { samples, red }] of Object.entries(FAULTS)) {
      record(`fault-${fault}`, await swept(samples, fault), red);
    }
    const mouse = await startBrowser({
      dir: resolve(stack.dir, "mouse"),
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      hideScrollbars: false,
      args: [MOUSE],
    });
    stack.addCleanup(() => mouse.close());
    record("mouse", await mouseSweep(mouse, fixture, null));
    for (const [fault, { red }] of Object.entries(MOUSE_FAULTS)) {
      record(`fault-${fault}`, await mouseSweep(mouse, fixture, fault), red);
    }
  } catch (error) {
    exitCode = 2;
    runs.push({
      name: "runner-error",
      status: "fail",
      error: error.stack ?? String(error),
    });
    console.error(`page-scrollbar-smoke: ${error.stack ?? error}`);
  } finally {
    if (stack) {
      if (exitCode !== 0 && !keep) {
        stack.keep = {
          remove: ["attachments", "chrome", "db", "mouse"],
          message: `kept failure artifacts: ${stack.dir}`,
        };
      }
      try {
        await stack.cleanup();
      } catch (error) {
        exitCode = 2;
        runs.push({
          name: "cleanup-error",
          status: "fail",
          error: error.stack ?? String(error),
        });
      }
    }
  }
  const report = {
    name: "page-scrollbar-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    runs,
  };
  console.log(`REPORT ${JSON.stringify({ status: report.status, exitCode })}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "page-scrollbar-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
