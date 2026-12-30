#!/usr/bin/env node
/**
 * What only a real browser can say about commenting on a spec by the keys
 * alone (T-1164): the button hangs from the block the keys are on, a line of
 * the source has a ring, Tab comes in where the reader is and moves nothing,
 * a fence taller than the window is gone through before it is left, folded
 * lines are seen to be the place and open, words typed to say where are
 * painted, and a press gives the arrows back to the page. And about a comment
 * begun from the toolbar's ⋯, by a key, a mouse or a finger (T-1297): what is
 * typed next is in its field, the ⋯ has the focus once that is given up, and
 * for a finger the field has it before the tap is over, without which an iPhone
 * leaves its keyboard down; and the field words are looked for in stays in the
 * window as the page goes to what is found, its button beside it (T-1301).
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/spec-keyboard-smoke.mjs [--only <regex>] [--keep] [--help]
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

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const VIEWPORT = { width: 1280, height: 800 };
const SLUG = "keys";
const KEYS = {
  Tab: 9,
  Enter: 13,
  Escape: 27,
  End: 35,
  Home: 36,
  ArrowUp: 38,
  ArrowDown: 40,
};

async function press(page, key, { shift = false } = {}) {
  const event = {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    windowsVirtualKeyCode: KEYS[key] ?? key.toUpperCase().charCodeAt(0),
    modifiers: shift ? 8 : 0,
    ...(key === "Enter"
      ? { text: "\r" }
      : key.length === 1
        ? { text: key }
        : {}),
  };
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", { type, ...event });
  await sleep(60);
}

async function touch(page, at) {
  for (const [type, touchPoints] of [
    ["touchStart", [at]],
    ["touchEnd", []],
  ])
    await page.send("Input.dispatchTouchEvent", { type, touchPoints });
}

async function click(page, { x, y }) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      clickCount: 1,
    });
}

/** Until `fn` holds in the page, or an error saying what never came. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...given)) return;
  throw new Error(`never saw ${what}`);
}

/** The element the keys are on, its ring, and the button that hangs from it. */
const place = (page) =>
  evaluate(page, () => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const button = [
      ...document.querySelectorAll("[data-selection-action] button"),
    ].find((one) => one.checkVisibility());
    const at = button?.getBoundingClientRect();
    const top = document.elementFromPoint(
      box.left + box.width / 2,
      Math.max(box.top, 0) + Math.min(box.height, innerHeight) / 2,
    );
    const over = top?.shadowRoot
      ? top.shadowRoot.elementFromPoint(
          box.left + box.width / 2,
          Math.max(box.top, 0) + Math.min(box.height, innerHeight) / 2,
        )
      : top;
    return {
      on: el.dataset.loc ?? el.dataset.line ?? el.innerText?.trim(),
      ring:
        style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth),
      seen: over !== null && (el.contains(over) || over.contains(el)),
      inView: box.bottom > 0 && box.top < innerHeight,
      button: button?.innerText.trim() ?? null,
      // Under the last of what is chosen, or over its first line.
      gap:
        at === undefined
          ? null
          : Math.round(
              Math.min(
                Math.abs(at.top - box.bottom),
                Math.abs(at.bottom - box.top),
              ),
            ),
    };
  });

/** Within a line of what it is about. */
const hangs = ({ gap }) => gap !== null && gap < 24;

const rendered = "?v=1&file=design.md";
const diff = "?v=2&compare=1&view=source&file=design.md";
const DOCUMENT = () => document.querySelector("[data-loc]") !== null;
const ROWS = () =>
  document
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelector("[data-line]") != null;
/** Puts a sheet into the source's shadow root as often as it is drawn. */
const inRows = (css) =>
  `setInterval(()=>{const r=document.querySelector("diffs-container")?.shadowRoot;if(!r||r.querySelector("#fault"))return;const s=document.createElement("style");s.id="fault";s.textContent=${JSON.stringify(css)};r.append(s)},10)`;

/** Runs in the page: where `name` is, given the focus where `isKey`. */
const command = (name, isKey) => {
  const found = [...document.querySelectorAll("button, [role=menuitem]")].find(
    (one) =>
      (one.ariaLabel ?? one.innerText).trim().startsWith(name) &&
      one.closest("[inert]") === null &&
      one.checkVisibility({ visibilityProperty: true }),
  );
  if (found === undefined) return null;
  if (isKey) found.focus();
  const { left, top, width, height } = found.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
};
/** By a key, a mouse or a finger, once it stands still. */
async function pressOn(page, name, by) {
  let at = null;
  for (const end = Date.now() + 20_000; ; await sleep(120)) {
    const now = await evaluate(page, command, name, by === "key");
    if (now !== null && now.x === at?.x && now.y === at.y) break;
    if (Date.now() > end) throw new Error(`nothing is called ${name}`);
    at = now;
  }
  if (by === "key") await press(page, "Enter");
  else await (by === "touch" ? touch : click)(page, at);
}

/**
 * `window.__inTap`: a field was given the focus before the click was over, not
 * a moment later, which is when iOS raises its keyboard (T-1286).
 */
const HEARS_THE_TAP = `{
  let isTap = false;
  addEventListener("click", () => { isTap = true; window.__inTap = false; }, true);
  addEventListener("click", () => { isTap = false; });
  addEventListener("focusin", ({ target }) => {
    if (isTap && target.matches("input, [contenteditable]")) window.__inTap = true;
  }, true);
}`;
const TOOLBAR = "src/components/spec/spec-toolbar.tsx";
const KEEPER = "src/lib/focus-keeper.ts";
/** The field that `name` opens, in a window with no room for `name`. */
const fromTheMenu = ({ name, field, by, viewport, faults }) => ({
  name: `${name.toLowerCase().replaceAll(/\W+/g, "-")}-from-the-menu-by-${by}`,
  search: rendered,
  ready: DOCUMENT,
  viewport,
  touch: by === "touch",
  script: HEARS_THE_TAP,
  run: async (page) => {
    await pressOn(page, "More actions", by);
    await sleep(400);
    await pressOn(page, name, by);
    await sleep(900);
    for (const key of "step") await press(page, key);
    const typed = await evaluate(
      page,
      (field) => {
        const el = document.querySelector(field);
        return {
          text: el?.value ?? el?.innerText.trim(),
          inTap: window.__inTap,
        };
      },
      field,
    );
    // The box's own suggestions, looked for after every key, take an Escape.
    await sleep(400);
    await press(page, "Escape");
    await sleep(500);
    const back = await evaluate(
      page,
      () => document.activeElement.ariaLabel ?? document.activeElement.tagName,
    );
    return {
      ok: typed.text === "step" && typed.inTap && /^More actions/.test(back),
      saw: { ...typed, back },
    };
  },
  faults,
});
const ROW = { width: 700, height: 800 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const FROM_THE_MENU = [
  { by: "key", viewport: ROW },
  { by: "mouse", viewport: ROW },
  { by: "touch", viewport: PHONE },
].flatMap((how) => [
  fromTheMenu({
    ...how,
    name: "Comment file",
    field: "[aria-label='Spec comment']",
    faults: {
      "with-the-menu-open": {
        module: TOOLBAR,
        from: "flushSync(() => toolbar?.closeOverflow({ restoreFocus: false }));",
        to: "",
      },
      "back-to-the-bar": {
        module: KEEPER,
        from: "homes.map(moreOver)",
        to: "[null]",
      },
    },
  }),
  fromTheMenu({
    ...how,
    name: "Comment on…",
    field: "[aria-label='Lines or words']",
    faults: {
      "a-moment-later": {
        module: TOOLBAR,
        from: "setFinding(true);",
        to: "setTimeout(() => setFinding(true));",
      },
    },
  }),
]);

/**
 * An iPhone whose page a script scrolls with the keyboard up, as iOS 26.4 and
 * 27.3 were recorded (T-1297): until the frame after the scroll's own event what
 * is pinned is said to be off by as far as the page went, `pageTop` is the old
 * one, and no event says when that is over.
 */
const LATE_AFTER_A_SCROLL = `{
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...asked) =>
    asked[0] === "-webkit-touch-callout" ? asked[1] === "none" : supports(...asked);
  let was = null;
  const late = () => (was === null ? 0 : was - scrollY);
  const { scrollIntoView, getBoundingClientRect } = Element.prototype;
  Element.prototype.scrollIntoView = function (how) {
    const from = scrollY;
    scrollIntoView.call(this, how);
    if (scrollY !== from) was = from;
  };
  Element.prototype.getBoundingClientRect = function () {
    const { x, y, width, height } = getBoundingClientRect.call(this);
    return new DOMRect(x, y + late(), width, height);
  };
  Object.defineProperty(visualViewport, "pageTop", { get: () => scrollY + late() });
  addEventListener("scroll", () => {
    requestAnimationFrame(() => requestAnimationFrame(() => { was = null; }));
  }, true);
}`;
/** An iPhone's window held sideways, and what its keyboard leaves of that. */
const SIDEWAYS = { ...PHONE, width: 750, height: 338 };
const SIDEWAYS_LEFT = 106;

/** "Comment on…" from the ⋯ of a page scrolled down, by a finger, sideways. */
async function findSideways(page, left = SIDEWAYS_LEFT) {
  await evaluate(page, () => {
    dispatchEvent(new WheelEvent("wheel"));
    scrollTo(0, 1500);
  });
  await sleep(400);
  await pressOn(page, "More actions", "touch");
  await sleep(400);
  await evaluate(page, () =>
    [...document.querySelectorAll("[role=menuitem]")]
      .at(-1)
      .scrollIntoView({ block: "nearest" }),
  );
  await pressOn(page, "Comment on…", "touch");
  await sleep(400);
  await evaluate(
    page,
    (left) => {
      Object.defineProperty(visualViewport, "height", { get: () => left });
      visualViewport.dispatchEvent(new Event("resize"));
    },
    left,
  );
  await sleep(400);
}

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  ...FROM_THE_MENU,
  {
    name: "the-finder-stays-as-the-page-goes",
    search: rendered,
    ready: DOCUMENT,
    viewport: SIDEWAYS,
    touch: true,
    script: LATE_AFTER_A_SCROLL,
    run: async (page) => {
      await findSideways(page);
      const look = () => ({
        y: Math.round(scrollY),
        field: Math.round(
          document
            .querySelector("[aria-label='Lines or words']")
            .getBoundingClientRect().top,
        ),
      });
      const from = await evaluate(page, look);
      await page.send("Input.insertText", { text: "3" });
      await sleep(700);
      const to = await evaluate(page, look);
      return {
        ok: from.y - to.y > 1000 && to.field === from.field,
        saw: { from, to },
      };
    },
    faults: {
      // orz has each thing a popover hangs from answer for itself (UI-780).
      "as-safari-says": {
        script: `${LATE_AFTER_A_SCROLL}Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
          get: () => Element.prototype.getBoundingClientRect,
          set: () => {},
        });`,
      },
    },
  },
  // The finder hangs over the toolbar, in the 43px above it. Its button was cut
  // off there, and a finger on it reached that toolbar (T-1301). Of a version
  // that has a newer one the notice of that lay over both, and what is in the
  // notice was out of reach itself (T-1306).
  ...["default", "luna-desk"].flatMap((theme) =>
    [
      [SIDEWAYS_LEFT, false],
      [90, false],
      [SIDEWAYS_LEFT, true],
      [90, true],
    ].map(([left, isOld]) => ({
      name: `the-finder's-button-in-${theme}-with-${left}px-left${isOld ? "-of-an-old-version" : ""}`,
      search: isOld ? rendered : "?file=design.md",
      ready: DOCUMENT,
      viewport: SIDEWAYS,
      touch: true,
      script: `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))});`,
      run: async (page) => {
        await findSideways(page, left);
        await page.send("Input.insertText", { text: "3" });
        await sleep(700);
        const saw = await evaluate(page, () => {
          const field = document.querySelector("[aria-label='Lines or words']");
          const button = field.form.querySelector("[type=submit]");
          const box = (el) => {
            const { left, top, right, bottom } = el.getBoundingClientRect();
            const [x, y] = [(left + right) / 2, (top + bottom) / 2];
            return {
              at: [left, top, right, bottom].map(Math.round),
              isHit: el.contains(document.elementFromPoint(x, y)),
              isWhole:
                bottom <=
                (el.closest("[role=dialog]")?.getBoundingClientRect().bottom ??
                  bottom),
              x,
              y,
            };
          };
          const notice = document.querySelector("[data-sonner-toast]");
          return {
            field: box(field),
            button: box(button),
            notice: [
              ...(notice?.querySelectorAll("a[href*='v='], button") ?? []),
            ].map(box),
            // Not drawn on one line, and read out still.
            says: [...(notice?.querySelectorAll("p") ?? [])].some(
              (p) => p.innerText === "Says new" && p.checkVisibility(),
            ),
          };
        });
        await touch(page, saw.button);
        await sleep(600);
        const has = await evaluate(
          page,
          () => document.activeElement.ariaLabel,
        );
        const isIn = ({ at, isHit, isWhole }) =>
          isHit && isWhole && at[1] >= 0 && at[3] <= left;
        return {
          ok:
            isIn(saw.field) &&
            isIn(saw.button) &&
            has === "Spec comment" &&
            saw.notice.length === (isOld ? 2 : 0) &&
            saw.notice.every(isIn) &&
            saw.says === isOld,
          saw: {
            field: saw.field.at,
            button: saw.button.at,
            has,
            notice: saw.notice.map(({ at }) => at),
            says: saw.says,
          },
        };
      },
      faults: {
        // With the strip over its trigger for all its room, as before UI-784.
        "under-the-field": {
          css: ".todou-passage-finder-form{display:block!important}.todou-passage-finder-foot{padding-top:8px!important}[role=dialog]:has(.todou-passage-finder-form){max-height:43px!important}",
        },
        ...(isOld && {
          "a-message-not-read-out": {
            css: ".todou-newer-version-body>p{display:none!important}",
          },
          "a-notice-of-more-lines": {
            css: ".todou-newer-version-card{display:grid!important;height:114px!important}.todou-newer-version-head{display:flex!important}",
          },
        }),
      },
    })),
  ),
  {
    // What opened it is not to be pressed there, so it is to the next thing.
    name: "a-line-given-up-keeps-the-focus",
    search: diff,
    ready: ROWS,
    run: async (page) => {
      const at = await evaluate(page, () => {
        const box = document
          .querySelector("diffs-container")
          .shadowRoot.querySelector("[data-column-number]")
          .getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      await click(page, at);
      await until(
        page,
        () => document.activeElement.ariaLabel === "Spec comment",
        "the box",
      );
      await press(page, "Escape");
      await sleep(500);
      const on = await evaluate(page, () => document.activeElement.tagName);
      return { ok: on !== "BODY", saw: { on } };
    },
    faults: {
      "in-the-order-told": {
        module: KEEPER,
        from: "record = outOf(gap.parent);",
        to: "record = undefined;",
      },
    },
  },
  {
    name: "button-hangs-from-the-block",
    search: rendered,
    ready: DOCUMENT,
    run: async (page) => {
      await press(page, "c");
      await press(page, "ArrowDown");
      await press(page, "ArrowDown", { shift: true });
      await sleep(300);
      const saw = await place(page);
      return {
        ok: saw.ring >= 2 && saw.button === "Comment L3–5" && hangs(saw),
        saw,
      };
    },
    faults: {
      "nothing-selected": {
        script: "Selection.prototype.setBaseAndExtent = () => {}",
      },
      "no-ring": { css: "[data-loc]:focus-visible{outline:none!important}" },
    },
  },
  {
    name: "a-line-has-the-ring",
    search: diff,
    ready: ROWS,
    run: async (page) => {
      await press(page, "c");
      // The next line has nothing in it, and its button all the same.
      await press(page, "ArrowDown");
      await sleep(300);
      const saw = await place(page);
      const washed = await evaluate(page, () => {
        const row = document
          .querySelector("diffs-container")
          .shadowRoot.querySelector("[data-line][data-selected-line]");
        return (
          row !== null &&
          getComputedStyle(row, "::selection").backgroundColor !==
            "rgba(0, 0, 0, 0)"
        );
      });
      return {
        ok:
          saw.ring >= 2 &&
          /^Comment L\d+$/.test(saw.button) &&
          hangs(saw) &&
          !washed,
        saw: { ...saw, washed },
      };
    },
    faults: {
      "no-ring": {
        script: inRows("[data-line]:focus-visible{outline:none!important}"),
      },
      "washed-twice": {
        script: inRows(
          "[data-selected-line]::selection{background-color:red!important}",
        ),
      },
    },
  },
  {
    name: "tab-comes-in-where-the-reader-is",
    search: rendered,
    ready: DOCUMENT,
    run: async (page) => {
      await evaluate(page, () => {
        [...document.querySelectorAll("button")]
          .find((one) => one.innerText.trim() === "Comment file")
          .focus({ preventScroll: true });
        scrollTo(0, 2400);
      });
      await sleep(300);
      // Over what is left of the toolbar and the files, which are pinned; the
      // page may move for those. The press that comes in is the one asked of.
      let before = 0;
      for (let i = 0; i < 12; i++) {
        before = await evaluate(page, () => scrollY);
        await press(page, "Tab");
        if (
          await evaluate(
            page,
            () => document.activeElement.dataset.loc !== undefined,
          )
        )
          break;
      }
      await sleep(300);
      const saw = await place(page);
      const moved = Math.abs((await evaluate(page, () => scrollY)) - before);
      return {
        ok: before > 1000 && moved < 60 && saw.inView && saw.button !== null,
        saw: { ...saw, before, moved },
      };
    },
    faults: {
      // The Copy of the fence above is then the first thing Tab meets.
      "no-gate": { css: "[data-passage-gate]{display:none!important}" },
    },
  },
  {
    name: "a-tall-fence-is-gone-through",
    search: rendered,
    ready: DOCUMENT,
    run: async (page) => {
      await press(page, "c");
      await press(page, "ArrowDown");
      await press(page, "ArrowDown");
      await press(page, "ArrowDown");
      await sleep(400);
      const from = await place(page);
      const top = await evaluate(page, () => scrollY);
      await press(page, "ArrowDown");
      const still = await place(page);
      const scrolled = (await evaluate(page, () => scrollY)) - top;
      let presses = 1;
      let at = still;
      for (; at.on === from.on && presses < 12; presses++) {
        await press(page, "ArrowDown");
        at = await place(page);
      }
      return {
        ok: still.on === from.on && scrolled > 200 && at.on !== from.on,
        saw: { from: from.on, still: still.on, scrolled, presses, to: at.on },
      };
    },
    faults: {
      "as-short-as-the-window": {
        css: "[data-loc-content-start]{max-height:200px!important;overflow:hidden!important}",
      },
    },
  },
  {
    name: "folded-lines-are-seen-and-open",
    search: diff,
    ready: ROWS,
    run: async (page) => {
      await press(page, "c");
      await press(page, "Home");
      await sleep(300);
      const fold = await place(page);
      // A hundred lines at a time, and there are more.
      let first = fold;
      for (let i = 0; i < 4 && /unmodified/.test(first.on); i++) {
        await press(page, "Enter");
        await sleep(400);
        first = await place(page);
      }
      return {
        ok:
          /unmodified/.test(fold.on) &&
          fold.ring >= 2 &&
          fold.seen &&
          first.on === "1" &&
          first.button === "Comment L1",
        saw: { fold, first },
      };
    },
    faults: {
      "under-another": {
        script: inRows(
          "[data-content]{position:relative;z-index:9;background:white}[data-content]>[data-separator]{position:relative;left:-90px;z-index:9}",
        ),
      },
    },
  },
  {
    name: "typed-words-are-painted",
    search: rendered,
    ready: DOCUMENT,
    run: async (page) => {
      await evaluate(page, () => {
        const open = [...document.querySelectorAll("button")].find(
          (one) => one.innerText.trim() === "Comment on…",
        );
        open.focus();
      });
      await press(page, "Enter");
      await until(
        page,
        () => document.activeElement?.ariaLabel === "Lines or words",
        "the field",
      );
      await page.send("Input.insertText", { text: "paragraph 30 of" });
      await sleep(500);
      const saw = await evaluate(page, () => {
        const [range] = CSS.highlights.get("spec-passage") ?? [];
        const box = range?.getBoundingClientRect();
        return {
          text: range?.toString() ?? null,
          paint: getComputedStyle(
            document.querySelector("p[data-loc]"),
            "::highlight(spec-passage)",
          ).backgroundColor,
          inView: box !== undefined && box.top > 0 && box.bottom < innerHeight,
          button: document
            .querySelector("form button[type=submit]")
            ?.innerText.trim(),
        };
      });
      return {
        ok:
          saw.text === "Paragraph 30 of" &&
          saw.paint !== "rgba(0, 0, 0, 0)" &&
          saw.inView &&
          /^Comment L\d+:1–15$/.test(saw.button),
        saw,
      };
    },
    faults: {
      "not-painted": {
        css: "::highlight(spec-passage){background-color:transparent!important}",
      },
    },
  },
  {
    name: "a-press-gives-the-arrows-back",
    search: rendered,
    ready: DOCUMENT,
    run: async (page) => {
      await press(page, "c");
      await sleep(200);
      const before = await place(page);
      // Clear of the button over the place, which hangs down over the next one.
      const at = await evaluate(page, () => {
        const box = document
          .querySelectorAll("p[data-loc]")[2]
          .getBoundingClientRect();
        return { x: box.left + 40, y: box.top + box.height / 2 };
      });
      await click(page, at);
      await sleep(200);
      const top = await evaluate(page, () => scrollY);
      await press(page, "ArrowDown");
      await sleep(400);
      const after = await place(page);
      const scrolled = (await evaluate(page, () => scrollY)) - top;
      return {
        ok: before.button !== null && after.button === null && scrolled > 0,
        saw: { before: before.button, after: after.button, scrolled },
      };
    },
    faults: {
      "the-press-unheard": {
        // And the focus stays where it was, as a press on it leaves it.
        script:
          'for (const type of ["pointerdown","mousedown"]) addEventListener(type,(e)=>{e.stopImmediatePropagation();e.preventDefault()},true)',
      },
    },
  },
];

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
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  await call("POST", "/projects", {
    slug: SLUG,
    name: "Keys",
    description: "",
  });
  const { number } = await call("POST", `/projects/${SLUG}/issues`, {
    title: "A card with a spec",
    body: "",
  });
  const code = Array.from({ length: 90 }, (_, i) => `const line${i} = ${i};`);
  const paragraphs = (word) =>
    Array.from(
      { length: 60 },
      (_, i) =>
        `Paragraph ${i + 1} of it, ${i === 40 ? word : "the same"} in both.`,
    ).join("\n\n");
  const push = (word) =>
    call("POST", `/projects/${SLUG}/issues/${number}/spec/push`, {
      message: `Says ${word}`,
      files: [
        {
          path: "design.md",
          body: `# Design\n\nWhat it opens with.\n\nAnd what follows.\n\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\n\n${paragraphs(word)}\n`,
        },
      ],
    });
  await push("old");
  await push("new");
  return { cookie, path: `/projects/${SLUG}/issues/${number}/spec` };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 1, ...(test.viewport ?? VIEWPORT) },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        ...(test.script ? [test.script] : []),
        ...(fault?.script ? [fault.script] : []),
        ...(fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    const rewrites = fault?.module ? [{ ...fault, applied: false }] : [];
    if (rewrites.length > 0) await rewriteModules(page, rewrites);
    if (test.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${fixture.path}${test.search}`);
      await until(page, test.ready, "the document");
      await sleep(600);
      const answer = await test.run(page);
      if (rewrites.some(({ applied }) => !applied))
        throw new Error(`${test.name}: the fault was never put in`);
      return answer;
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
      `node scripts/spec-keyboard-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "spec-keyboard-smoke-",
      keep: args.keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      // A headless window has no mouse, and what has none is given the
      // button of a touch screen, at the window's foot.
      args: [
        "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
      ],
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
    const turn = async () => {
      for (let run = runs.shift(); run; run = runs.shift()) {
        const { ok, saw } = await once(
          browser,
          stack,
          fixture,
          run.test,
          run.fault,
          args.keep
            ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
            : undefined,
        );
        if (ok !== run.wanted) exitCode = 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
        );
      }
    };
    // The first page alone: Vite transforms the client for it.
    await once(browser, stack, fixture, tests[0]);
    await Promise.all([turn(), turn(), turn()]);
  } catch (error) {
    exitCode = 2;
    console.error(`spec-keyboard-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`spec-keyboard-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
