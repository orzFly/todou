#!/usr/bin/env node
/**
 * What only a real browser can say about a page used without a mouse, or by
 * a reader who has asked it for less (orz's Accessibility page, T-1162): what
 * Tab brings into view lies under nothing, a glide is a jump under reduced
 * motion, a page 320px wide does not scroll sideways, and the tree a screen
 * reader reads has one title for each page and a name for the field a title
 * is changed in, a control that takes itself off the page hands the focus on,
 * with a ring for the keyboard alone and without moving the page, and a save
 * that is refused leaves the focus in the field it was refused for, with a
 * card's title saying so over the page rather than pushing it down, and a
 * comment back in its box, there after a reload as well. A page read
 * half way stays where it is as Tab goes along what is pinned to it, an overlay
 * hands the focus back as it begins to close, and no toast lies on the box a
 * comment is written in or on a button of the metadata's dialog, nor anything
 * on what that box suggests, which keeps
 * off the bars at the window's top where there is room under them, and the box
 * is clear of the bar along the foot of a phone held sideways, with nothing of
 * the cards that go by behind it coming out at its sides. What is typed
 * there, wherever on the app's pages, has no pinned bar over it in the little
 * that an on-screen keyboard leaves of the window, and what a menu's filter
 * finds is seen there with it; no headless browser raises one, so the visual
 * viewport says what it would, or the window is that low. Nor does the search in
 * the header move the page as a phone's keyboard comes for it, or as it goes,
 * and the box for a comment on a spec stands on that keyboard, with the words
 * it is on over it, and leaves the page in its place once it is closed. The page
 * stays where it is behind that box and a card's own, by the rule that Safari
 * itself goes by.
 * What a tap opens to be typed in has the focus from that very tap, without
 * which an iPhone leaves its keyboard down.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/keyboard-smoke.mjs [--only <regex>] [--keep] [--help]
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

const DESK = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
/** WCAG 2.2 SC 1.4.10's window. */
const NARROW = { width: 320, height: 640 };
const SLUG = "keys";
const HOME = `/projects/${SLUG}`;

async function press(page, key, modifiers = 0) {
  const codes = { Tab: 9, Enter: 13, Escape: 27, ArrowUp: 38 };
  const event = {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    windowsVirtualKeyCode: codes[key] ?? key.toUpperCase().charCodeAt(0),
    modifiers,
    ...(key === "Enter"
      ? { text: "\r" }
      : key.length === 1
        ? { text: key }
        : {}),
  };
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", { type, ...event });
}

/** Until `fn` holds in the page, or an error saying what never came. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...given)) return;
  throw new Error(`never saw ${what}`);
}

/** How many places the page's top has been in while `act` ran. */
async function steps(page, act) {
  await evaluate(page, () => {
    window.__places = [Math.round(scrollY)];
    const look = () => {
      const y = Math.round(scrollY);
      if (window.__places.at(-1) !== y) window.__places.push(y);
      requestAnimationFrame(look);
    };
    look();
  });
  await act();
  await sleep(1200);
  return await evaluate(page, () => window.__places);
}

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    name: "toast-covers-no-focus",
    path: (at) => `${HOME}/issues/${at.spec}/spec?v=1&file=design.md`,
    viewport: DESK,
    ready: "[data-sonner-toast]",
    run: async (page) => {
      const covered = [];
      let last = null;
      let stops = 0;
      for (let i = 0; i < 90; i++) {
        await press(page, "Tab");
        await sleep(40);
        const at = await evaluate(page, () => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          if (el.closest("[data-sonner-toaster]")) return null;
          const box = el.getBoundingClientRect();
          // 7 × 5 points of it: one that shows is enough (SC 2.4.11).
          let seen = 0;
          for (let x = 0; x < 7; x++) {
            for (let y = 0; y < 5; y++) {
              const hit = document.elementFromPoint(
                box.left + (box.width * (x + 0.5)) / 7,
                box.top + (box.height * (y + 0.5)) / 5,
              );
              if (hit && (el.contains(hit) || hit.contains(el))) seen++;
            }
          }
          return { seen, name: (el.ariaLabel ?? el.innerText).slice(0, 30) };
        });
        if (at === null) {
          if (last !== null && stops > 20) break;
          continue;
        }
        last = at.name;
        stops++;
        if (at.seen === 0) covered.push(at.name);
      }
      // The page has to have been gone down for this to say anything.
      const wentDown = await evaluate(page, () => scrollY > 0);
      return {
        ok: wentDown && covered.length === 0,
        saw: { stops, wentDown, covered },
      };
    },
    faults: {
      "no-room": {
        css: "[data-testid=newer-version-room]{display:none!important}",
      },
    },
  },
  {
    name: "title-bar-jumps",
    path: (at) => `${HOME}/issues/${at.long}`,
    viewport: DESK,
    reduced: true,
    ready: "[data-testid=floating-title-bar]",
    run: async (page) => {
      await until(
        page,
        () => document.documentElement.scrollHeight > innerHeight * 2,
        "a page to scroll",
      );
      await evaluate(page, () => scrollTo(0, 900));
      await until(
        page,
        () =>
          document.querySelector(
            "[data-testid=floating-title-bar][data-state=shown]",
          ) !== null,
        "the title bar",
      );
      await sleep(300);
      const saw = await steps(page, () =>
        evaluate(page, () =>
          document.querySelector("[data-testid=floating-title-bar]").click(),
        ),
      );
      return { ok: saw.length === 2 && saw.at(-1) === 0, saw };
    },
    faults: { "motion-not-asked": { motion: true } },
  },
  {
    name: "next-change-jumps",
    path: (at) =>
      `${HOME}/issues/${at.spec}/spec?v=2&compare=1&view=rendered&file=design.md`,
    viewport: DESK,
    reduced: true,
    ready: "[data-testid=annotated-markdown] .spec-ins",
    run: async (page) => {
      // The first few changes are on screen as the page opens.
      for (let i = 0; i < 5; i++) {
        await press(page, "n");
        await sleep(700);
      }
      const saw = await steps(page, () => press(page, "n"));
      return { ok: saw.length === 2, saw };
    },
    faults: { "motion-not-asked": { motion: true } },
  },
  {
    name: "statuses-at-320",
    path: () => `${HOME}/settings/statuses`,
    viewport: NARROW,
    // A finger's buttons are the wide ones.
    touch: true,
    // The counts are a read of their own, which the rows do not wait for.
    ready:
      'ul:has([aria-label="Remove the block clear line"]) .todou-setting-row-count',
    run: async (page) => {
      const saw = await evaluate(page, () => ({
        page: document.documentElement.scrollWidth,
        window: document.documentElement.clientWidth,
        // A name with its row's count beside it is cut to a few letters: it
        // stops at its line since T-1251, and no longer runs under the count.
        cut: [
          ...document.querySelectorAll(
            ".todou-setting-row--list-status .todou-status-pill > :last-child",
          ),
        ]
          .filter((name) => name.scrollWidth > name.clientWidth + 1)
          .map(
            (name) =>
              `${name.innerText}: ${name.clientWidth} of ${name.scrollWidth}`,
          ),
      }));
      return { ok: saw.page <= saw.window && saw.cut.length === 0, saw };
    },
    faults: {
      "count-beside-the-name": {
        css: "div:has(>.todou-setting-row-count){display:contents!important}",
      },
      "label-in-one-line": {
        css: ".todou-statuses-section-clear-line-label{white-space:nowrap!important;flex-shrink:0!important}",
      },
    },
  },
];

/** What the browser tells a screen reader of the page, but for what it leaves out. */
async function told(page) {
  const { nodes } = await page.send("Accessibility.getFullAXTree", {}, 30_000);
  return nodes
    .filter((node) => !node.ignored)
    .map((node) => ({
      role: node.role?.value,
      name: node.name?.value ?? "",
      level: node.properties?.find(({ name }) => name === "level")?.value.value,
    }));
}

/** A page has one title, and what is in it stands under that (T-1165). */
const TITLED = {
  "title-list": () => HOME,
  "title-board": () => `${HOME}/board`,
  "title-card": (at) => `${HOME}/issues/${at.long}`,
  "title-missing-card": () => `${HOME}/issues/9999`,
  "title-cli-login": () => "/cli-auth?port=1&state=x",
  "title-grant": () => "/grant-access",
};
for (const [name, path] of Object.entries(TITLED)) {
  CASES.push({
    name,
    path,
    viewport: DESK,
    // Not by the role, which the fault takes.
    ready: "h1, [aria-level='1']",
    run: async (page) => {
      await sleep(600);
      const titles = (await told(page))
        .filter(({ role, level }) => role === "heading" && level === 1)
        .map((title) => title.name);
      return { ok: titles.length === 1 && titles[0] !== "", saw: titles };
    },
    faults:
      name === "title-card"
        ? {
            // Its body opens with a "#", which is drawn as an h1.
            "body-says-its-own-level": {
              script:
                "setInterval(()=>{for(const h of document.querySelectorAll('[aria-level]'))h.removeAttribute('aria-level')},20)",
            },
          }
        : {
            "title-unsaid": {
              script:
                "setInterval(()=>{for(const h of document.querySelectorAll('h1,[role=heading]'))h.setAttribute('role','presentation')},20)",
            },
          },
  });
}
CASES.push({
  name: "title-field-is-named",
  path: (at) => `${HOME}/issues/${at.spec}`,
  viewport: DESK,
  ready: '[aria-label="edit title"]',
  run: async (page) => {
    await evaluate(page, () =>
      document.querySelector('[aria-label="edit title"]').click(),
    );
    await until(
      page,
      () => document.querySelector("form input:not([type=hidden])") !== null,
      "the title's field",
    );
    const saw = (await told(page))
      .filter(({ role }) => role === "textbox")
      .map(({ name }) => name);
    return { ok: saw.length > 0 && !saw.includes(""), saw };
  },
  faults: {
    "no-name": {
      script:
        "setInterval(()=>{for(const i of document.querySelectorAll('form input'))i.removeAttribute('aria-label')},20)",
    },
  },
});

/** Runs in the page: where the first control of that name is, given the focus. */
function place(source, focus) {
  const named = new RegExp(source);
  const el = [
    ...document.querySelectorAll("a[href],button,[role^=menuitem]"),
  ].find(
    (one) =>
      one.checkVisibility({ visibilityProperty: true }) &&
      one.closest("[inert],[aria-hidden=true]") === null &&
      named.test((one.ariaLabel ?? one.innerText).trim()),
  );
  if (!el) return null;
  if (focus) el.focus({ focusVisible: true });
  let box = el.getBoundingClientRect();
  if (box.top < 120 || box.bottom > innerHeight - 120) {
    // A card opens at what is new in it, which can be far from its title.
    el.scrollIntoView({ block: "center" });
    box = el.getBoundingClientRect();
  }
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    page: Math.round(scrollY),
  };
}

/** A press on the first control of that name; returns where the page was then. */
async function pressOn(page, name, by) {
  let at = null;
  // Once it is in the same place twice: what loads above it moves it.
  for (const end = Date.now() + 20_000; ; await sleep(120)) {
    const now = await evaluate(page, place, name.source, false);
    if (now !== null && now.x === at?.x && now.y === at.y) break;
    if (Date.now() > end) throw new Error(`nothing is called ${name}`);
    at = now;
  }
  if (by === "key") {
    const { page: y } = await evaluate(page, place, name.source, true);
    await press(page, "Enter");
    return y;
  }
  if (by === "touch") {
    await touch(page, at);
    return at.page;
  }
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: at.x,
      y: at.y,
      button: type === "mouseMoved" ? "none" : "left",
      clickCount: 1,
    });
  return at.page;
}

/**
 * Where the focus is once a control has taken itself off the page (T-1163).
 * `presses`: what is pressed in turn, and `back`: what has the focus after the last,
 * by its name. By the key the ring has to show; by the mouse it must not; and
 * by neither may the page have moved. `alone`: it writes to a list that the
 * other runs would see change under them.
 */
const RETURNS = {
  "title-cancel": {
    path: (at) => `${HOME}/issues/${at.long}`,
    presses: [/^edit title$/, /^cancel$/],
    back: /^edit title$/,
  },
  "description-cancel": {
    path: (at) => `${HOME}/issues/${at.linked}`,
    presses: [/^edit body$/, /^Cancel$/],
    back: /^edit body$/,
  },
  // In a run its pencil is there only while the comment is pointed at.
  "comment-cancel": {
    path: (at) => `${HOME}/issues/${at.linked}`,
    presses: [/^Comment actions$/, /^Edit$/, /^Cancel$/],
    back: /^Comment actions$/,
  },
  "status-cancel": {
    path: () => `${HOME}/settings/statuses`,
    presses: [/^edit status Todo$/, /^Cancel$/],
    back: /^edit status Todo$/,
  },
  // The button that is pressed is gone with the question it answered (T-1225).
  // Undone at the end, so that each run finds it as the first did: the question
  // is back, and the focus is on the button that answered it.
  "answered-request": {
    path: () => `/grant-access?target=${SLUG}&login=bot-one`,
    presses: [/^Add to Keys as writer$/, /^Undo$/],
    back: /^Add to Keys as writer$/,
    alone: true,
  },
  "restored-row": {
    path: () => `${HOME}?deleted=true`,
    presses: [/^Restore$/],
    back: /^Trashed/,
    // Each run takes one of the rows, and there are more of them than runs.
    alone: true,
  },
  // Moved to another group, it leaves its place to the next.
  "moved-row": {
    path: () => HOME,
    presses: [/^Todo$/, /^Next$/],
    // Whichever card that is: a restored one stands there as well.
    back: /^(A |Trashed)/,
    alone: true,
  },
};
const WITHOUT_THE_KEEPER = `{
  const Real = MutationObserver;
  window.MutationObserver = class extends Real {
    observe(target, how) {
      if (how.attributeFilter?.join() === "disabled") return;
      super.observe(target, how);
    }
  };
}`;
for (const [name, { path, presses, back, alone }] of Object.entries(RETURNS)) {
  for (const by of ["key", "mouse"]) {
    CASES.push({
      name: `focus-${name}-by-${by}`,
      path,
      alone,
      viewport: DESK,
      ready: "main button, .todou-issue-row",
      run: async (page) => {
        await sleep(900);
        let before;
        for (const step of presses) {
          before = await pressOn(page, step, by);
          await sleep(900);
        }
        const saw = await evaluate(page, () => {
          const el = document.activeElement;
          return {
            on:
              el === document.body
                ? "nothing"
                : (el.ariaLabel ?? el.innerText).trim().slice(0, 40),
            ring: el !== document.body && el.matches(":focus-visible"),
            y: Math.round(scrollY),
          };
        });
        return {
          ok:
            back.test(saw.on) &&
            saw.ring === (by === "key") &&
            saw.y === before,
          saw: { ...saw, before },
        };
      },
      faults:
        by === "key"
          ? { "nobody-keeps-it": { script: WITHOUT_THE_KEEPER } }
          : {},
    });
  }
}

/**
 * Tab and Shift+Tab along the header, the bar under it, the comment box (T-1194)
 * and the columns at either side of the text (T-1199), from the middle of the
 * page: each is in sight there, and nothing has to scroll.
 */
const THE_PADDING_STAYS = {
  css: "html{scroll-padding:140px 0 100px!important}",
};
const BARS = {
  "bars-of-a-spec": {
    path: (at) => `${HOME}/issues/${at.spec}/spec?v=2&file=design.md`,
    ready: "[data-testid=annotated-markdown] p",
    stands: ["bar"],
    faults: { "the-padding-stays": THE_PADDING_STAYS },
  },
  "bars-of-a-card": {
    path: (at) => `${HOME}/issues/${at.long}`,
    ready: "[data-testid=floating-title-bar]",
    stands: ["bar", "left", "right"],
    faults: {
      "the-padding-stays": THE_PADDING_STAYS,
      // As it was for a column before UI-705, with the bars seen to.
      "it-stays-for-a-column": {
        css: "html:has(:is([data-vt=sidebar],aside[aria-label=Details]) :focus){scroll-padding:140px 0 100px!important}",
      },
    },
  },
};
for (const [name, bars] of Object.entries(BARS)) {
  const { path, ready, stands, faults } = bars;
  CASES.push({
    name,
    path,
    ready,
    viewport: DESK,
    run: async (page) => {
      await until(
        page,
        () => document.documentElement.scrollHeight > innerHeight * 2,
        "a page to scroll",
      );
      await sleep(500);
      const count = await evaluate(page, () => {
        const all = [
          ...document.querySelectorAll(
            "a[href],button,input,textarea,[contenteditable=true],[tabindex]",
          ),
        ].filter(
          (el) =>
            el.tabIndex >= 0 &&
            !el.disabled &&
            el.closest("[inert]") === null &&
            el.checkVisibility({ visibilityProperty: true }),
        );
        const pinned = {
          bar: "header.sticky, .todou-spec-toolbar, .todou-issue-dock",
          left: "[data-vt=sidebar]",
          right: "aside[aria-label=Details]",
        };
        window.__stops = all.flatMap((el, i) => {
          const where = Object.keys(pinned).find((at) =>
            el.closest(pinned[at]),
          );
          if (where === undefined) return [];
          return [
            [all[i - 1], 0],
            [all[i + 1], 8],
          ].flatMap(([from, modifiers]) =>
            from ? [{ from, el, where, modifiers }] : [],
          );
        });
        return window.__stops.length;
      });
      const middle = await evaluate(page, () =>
        Math.round((document.documentElement.scrollHeight - innerHeight) * 0.6),
      );
      const moved = [];
      const reached = {};
      for (let i = 0; i < count; i++) {
        const modifiers = await evaluate(
          page,
          (i, top) => {
            const { from, modifiers } = window.__stops[i];
            from.focus({ preventScroll: true });
            scrollTo({ top, behavior: "instant" });
            return modifiers;
          },
          i,
          middle,
        );
        await sleep(80);
        await press(page, "Tab", modifiers);
        await sleep(120);
        const at = await evaluate(
          page,
          (i) => {
            const { el, where } = window.__stops[i];
            return {
              there: el === document.activeElement,
              y: Math.round(scrollY),
              where,
              name: (el.ariaLabel ?? el.innerText).slice(0, 30),
            };
          },
          i,
        );
        if (at.there) reached[at.where] = (reached[at.where] ?? 0) + 1;
        if (at.y !== middle) moved.push(`${at.where} ${at.name}: ${at.y}`);
      }
      const all = Object.values(reached).reduce((sum, n) => sum + n, 0);
      return {
        // One of a group of tabs is not a stop of Tab's own, either way.
        ok:
          moved.length === 0 &&
          all >= count - 2 &&
          stands.every((where) => reached[where] > 5),
        saw: { middle, count, reached, moved },
      };
    },
    faults,
  });
}

/**
 * Where the focus is from an overlay beginning to close to its having gone: on
 * what opened it, and never on nothing, nor on what a screen reader is still
 * kept from. The sheet stands beside the page and the dialog over it.
 */
const HANDED_BACK = {
  "a-sheet-hands-back": {
    path: (at) => `${HOME}/issues/${at.noted}/spec?file=design.md`,
    viewport: PHONE,
    opener: ".todou-block-comment-trigger",
  },
  "metadata-hands-back": {
    path: (at) => `${HOME}/issues/${at.noted}`,
    viewport: DESK,
    opener: '[aria-label="Edit metadata"]',
  },
};
for (const [name, { path, viewport, opener }] of Object.entries(HANDED_BACK)) {
  CASES.push({
    name,
    path,
    viewport,
    ready: opener,
    run: async (page) => {
      await sleep(600);
      await evaluate(page, (q) => document.querySelector(q).focus(), opener);
      await press(page, "Enter");
      await until(
        page,
        () =>
          document
            .querySelector("[role=dialog][data-state=open]")
            ?.contains(document.activeElement),
        "the focus in what opened",
      );
      await sleep(400);
      await evaluate(
        page,
        (q) => {
          const opener = document.querySelector(q);
          window.__seen = [];
          const look = () => {
            const el = document.activeElement;
            const closing = document.querySelector("[role=dialog]");
            if (closing?.dataset.state !== "open") {
              const now =
                el === document.body
                  ? "nothing"
                  : el !== opener
                    ? "something else"
                    : el.closest("[aria-hidden=true]")
                      ? "the opener, hidden"
                      : "the opener";
              if (window.__seen.at(-1) !== now) window.__seen.push(now);
            }
            requestAnimationFrame(look);
          };
          look();
        },
        opener,
      );
      await press(page, "Escape");
      await sleep(900);
      const saw = await evaluate(page, () => window.__seen);
      return { ok: saw.join() === "the opener", saw };
    },
    faults: {
      // As it was handed back before UI-685.
      "once-it-has-gone": {
        script: `{
          const real = HTMLElement.prototype.focus;
          HTMLElement.prototype.focus = function (how) {
            const closing = document.querySelector("[role=dialog][data-state=closed]");
            if (closing === null) return real.call(this, how);
            requestAnimationFrame(() => this.focus(how));
          };
        }`,
      },
    },
  });
}

/** Where the toast is, and what it has under it of what is pinned to the foot. */
const overTheBox = (page) =>
  evaluate(page, () => {
    const toast = document
      .querySelector("[data-sonner-toast]")
      ?.getBoundingClientRect();
    const foot = [
      ...document.querySelectorAll(
        ".todou-issue-dock, .todou-composer-opener-layer:not([inert])",
      ),
    ]
      .map((el) => [el.className.split(" ")[0], el.getBoundingClientRect()])
      .filter(([, box]) => box.width > 0 && box.top < innerHeight);
    return {
      toast: toast && [Math.round(toast.top), Math.round(toast.bottom)],
      foot: foot.map(([name, box]) => [name, Math.round(box.top)]),
      under: foot
        .filter(
          ([, box]) =>
            toast &&
            toast.bottom > box.top &&
            toast.top < box.bottom &&
            toast.right > box.left &&
            toast.left < box.right,
        )
        .map(([name]) => name),
    };
  });
/**
 * A toast stands over the box a comment is written in, or over the button that
 * stands in for it on a phone, and goes up as the box grows (T-1187).
 */
for (const [name, viewport] of [
  ["toast-over-the-box", DESK],
  ["toast-over-the-button", PHONE],
]) {
  CASES.push({
    name,
    path: (at) => `${HOME}/issues/${at.long}`,
    viewport,
    touch: viewport === PHONE,
    // On a phone the time opens the menu, and is in its name (T-1275).
    ready: "[aria-label='Description actions'], .todou-entry-time",
    run: async (page) => {
      await until(
        page,
        () => document.documentElement.scrollHeight > innerHeight * 2,
        "a page to scroll",
      );
      await sleep(600);
      await pressOn(page, /^Description actions/, "key");
      await sleep(400);
      await pressOn(page, /^Copy link$/, "mouse");
      await until(
        page,
        () => document.querySelector("[data-sonner-toast]") !== null,
        "a toast",
      );
      await sleep(900);
      const folded = await overTheBox(page);
      if (viewport === PHONE) await pressOn(page, /^Comment$/, "mouse");
      await until(
        page,
        () => {
          const box = document.querySelector(
            ".todou-issue-dock [contenteditable=true]",
          );
          box?.focus();
          return box !== null && box === document.activeElement;
        },
        "the box to write in",
      );
      await page.send("Input.insertText", {
        text: "One\nTwo\nThree\nFour\nFive\nSix",
      });
      await sleep(900);
      const draft = await overTheBox(page);
      return {
        ok: [folded, draft].every(
          ({ toast, foot, under }) =>
            toast && foot.length > 0 && under.length === 0,
        ),
        saw: { folded, draft },
      };
    },
    faults: {
      "in-the-corner": {
        css: "[data-sonner-toaster]{translate:none!important}",
      },
    },
  });
}

/**
 * The toast that says what was saved stands off the dialog it was saved in,
 * whose own buttons are at its foot (T-1307).
 */
CASES.push({
  name: "toast-off-the-metadata",
  path: (at) => `${HOME}/issues/${at.noted}`,
  // So low that the dialog's foot is where the toasts are.
  viewport: { ...DESK, height: 480 },
  ready: '[aria-label="Edit metadata"]',
  run: async (page) => {
    await sleep(600);
    await pressOn(page, /^Edit metadata$/, "key");
    await pressOn(page, /^Bulk$/, "mouse");
    await until(
      page,
      () => {
        const box = document.querySelector("[role=dialog] .cm-content");
        box?.focus();
        return box !== null && box === document.activeElement;
      },
      "the editor",
    );
    // Another one each time: the runs share the card.
    await page.send("Input.insertText", {
      text: `demo/at-${Date.now()} = 1\n`,
    });
    await pressOn(page, /^Save$/, "mouse");
    await until(
      page,
      () => document.querySelector("[data-sonner-toast]") !== null,
      "a toast",
    );
    await sleep(900);
    const saw = await evaluate(page, () => {
      const box = (el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return [left, top, right, bottom].map(Math.round);
      };
      const dialog = document.querySelector("[role=dialog]");
      const toast = document.querySelector("[data-sonner-toast]");
      return {
        says: toast.textContent,
        toast: box(toast),
        dialog: box(dialog),
        buttons: [...dialog.querySelectorAll("button")]
          .filter((one) => /^(Discard|Save)$/.test(one.innerText.trim()))
          .map((one) => box(one)),
      };
    });
    const [left, top, right, bottom] = saw.toast;
    const isOn = (box) =>
      left < box[2] && right > box[0] && top < box[3] && bottom > box[1];
    return {
      ok:
        /^Saved 1 entry/.test(saw.says) &&
        top >= 0 &&
        saw.buttons.length === 2 &&
        !saw.buttons.some(isOn),
      saw,
    };
  },
  faults: {
    "a-dialog-nobody-tells-of": {
      module: "src/components/issue/metadata-dialog.tsx",
      from: "useKeepClear(dialog);",
      to: "",
    },
  },
});

/**
 * Nothing of the page is over what the box suggests for a `#`: not the page's
 * foot on a short card, whose Reload would be pressed in its place, nor, on a
 * phone held sideways with its keyboard up, the title, where there is no room
 * for a row of it anywhere else (T-1252). Where there is, it stops short of
 * the bars at the window's top (T-1253).
 */
const SIDEWAYS = { ...PHONE, width: 844, height: 390 };
const TITLE_ROW = "[data-testid=issue-return-row]";
for (const [name, card, viewport, by, meets, lines, faults] of [
  [
    "over-the-footer",
    "bare",
    PHONE,
    ".todou-footer-reload",
    true,
    "",
    {
      "a-page-in-a-layer-of-its-own": {
        css: "main{view-transition-name:todou-card!important}",
      },
    },
  ],
  [
    "over-the-title",
    "long",
    { ...SIDEWAYS, height: 200 },
    TITLE_ROW,
    true,
    "One\nTwo\nThree\n",
    {
      "no-higher-than-the-box": {
        css: ".todou-issue-dock{z-index:10!important}",
      },
    },
  ],
  [
    "clear-of-the-title",
    "long",
    SIDEWAYS,
    TITLE_ROW,
    false,
    "One\nTwo\nThree\n",
    {
      "bars-nobody-tells-of": {
        module: "src/pages/issue-detail.tsx",
        from: "top: [header, rowRef]",
        to: "top: []",
      },
    },
  ],
]) {
  CASES.push({
    name: `suggestions-${name}`,
    path: (at) => `${HOME}/issues/${at[card]}`,
    viewport,
    touch: true,
    ready: "[aria-label='Write a comment']",
    // There is a newer version, which is when the foot has a Reload.
    script: `{
      const real = window.fetch;
      window.fetch = async (...given) => {
        const answer = await real(...given);
        const text = await answer.clone().text();
        if (!text.includes('"version":"')) return answer;
        return new Response(
          text.replaceAll(/"version":"[^"]*"/g, '"version":"v9.9.9"'),
          { status: answer.status, headers: answer.headers },
        );
      };
    }`,
    run: async (page) => {
      await until(
        page,
        () => document.querySelector(".todou-footer-reload") !== null,
        "the newer version",
      );
      await evaluate(page, () =>
        document.querySelector("[data-composer-opener]").click(),
      );
      await until(
        page,
        () => {
          const box = document.querySelector(
            ".todou-issue-dock [contenteditable=true]",
          );
          box?.focus();
          return box !== null && box === document.activeElement;
        },
        "the box to write in",
      );
      // Far enough down the box for the list to go up from it.
      await page.send("Input.insertText", { text: `${lines}See ` });
      await page.send("Input.insertText", { text: "#" });
      await until(
        page,
        () =>
          document.querySelectorAll(".cm-tooltip-autocomplete li").length > 3,
        "what it suggests",
      );
      await sleep(400);
      const saw = await evaluate(
        page,
        (by) => {
          const list = document.querySelector(".cm-tooltip-autocomplete");
          const [a, b] = [list, document.querySelector(by)].map((el) =>
            el.getBoundingClientRect(),
          );
          const meet =
            Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
          const over = new Set();
          // Inside its corners, which are round.
          for (
            let y = a.top + 9;
            y < Math.min(a.bottom, innerHeight) - 9;
            y += 5
          )
            for (let x = a.left + 9; x < a.right - 9; x += 5) {
              const hit = document.elementFromPoint(x, y);
              if (!list.contains(hit)) over.add(hit?.className);
            }
          return {
            list: [a.top, a.bottom].map(Math.round),
            by: [b.top, b.bottom].map(Math.round),
            meet,
            over: [...over].slice(0, 4),
          };
        },
        by,
      );
      return { ok: saw.meet === meets && saw.over.length === 0, saw };
    },
    faults,
  });
}

/**
 * A phone held sideways has a bar along its foot, over the page: the box ends
 * above it, folded and open, on ground of the page's own down to the edge
 * (T-1256).
 */
const HOME_BAR = 21;
CASES.push({
  name: "box-clear-of-the-home-bar",
  path: (at) => `${HOME}/issues/${at.long}`,
  viewport: { ...PHONE, width: 844, height: 390 },
  touch: true,
  ready: "[aria-label='Write a comment']",
  run: async (page) => {
    await page.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { bottom: HOME_BAR },
    });
    await until(
      page,
      () => document.documentElement.scrollHeight > innerHeight * 2,
      "a page to scroll",
    );
    await evaluate(page, () => scrollTo(0, 600));
    await sleep(600);
    const look = () => {
      const foot = (of) =>
        Math.round(
          innerHeight -
            document.querySelector(of).getBoundingClientRect().bottom,
        );
      return {
        box: foot(".todou-composer"),
        ground: foot(".todou-issue-dock"),
      };
    };
    const folded = await evaluate(page, look);
    // With a finger: a focus given by a script goes to the end of the page.
    const at = await evaluate(page, () => {
      const { left, top, height } = document
        .querySelector(".todou-issue-dock [contenteditable=true]")
        .getBoundingClientRect();
      return { x: left + 60, y: top + height / 2 };
    });
    for (const [type, touchPoints] of [
      ["touchStart", [at]],
      ["touchEnd", []],
    ])
      await page.send("Input.dispatchTouchEvent", { type, touchPoints });
    await sleep(600);
    const open = await evaluate(page, look);
    return {
      ok: [folded, open].every(
        ({ box, ground }) => box >= HOME_BAR && ground === 0,
      ),
      saw: { folded, open },
    };
  },
  faults: {
    "to-the-window's-foot": {
      css: ".todou-issue-dock{--dock-foot:0px!important}",
    },
  },
});

/**
 * A card's edge and its shadow are drawn round it, out past the column, and are
 * behind the box with the rest of the card: neither runs on beside the box, nor
 * down through the strip under it (T-1256). By the pixels: no box measures it.
 */
const besideTheBox = ({ name, path, open, box, reach }) => ({
  name: `nothing-beside-the-${name}`,
  path,
  viewport: { ...PHONE, width: 844, height: 390 },
  touch: true,
  ready: open ?? box,
  run: async (page) => {
    await page.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { bottom: HOME_BAR },
    });
    if (open !== undefined)
      await evaluate(page, (q) => document.querySelector(q).click(), open);
    await until(page, (q) => document.querySelector(q) !== null, box, box);
    // What the box casts itself would pass for what comes out from behind it.
    await evaluate(
      page,
      (box) => {
        document.querySelector(box).style.boxShadow = "none";
        scrollTo(0, 600);
      },
      box,
    );
    await sleep(600);
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
    });
    const saw = await evaluate(
      page,
      async (base64, box) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const { left, right, bottom } = document
          .querySelector(box)
          .getBoundingClientRect();
        const dense = image.width / innerWidth;
        const from = Math.ceil((bottom + 2) * dense);
        const { data, width } = context.getImageData(
          0,
          from,
          image.width,
          image.height - from,
        );
        const ground = data.slice(width * 2, width * 2 + 3);
        const other = (edge) => {
          const columns = [];
          for (let x = (edge - 6) * dense; x < (edge + 6) * dense; x++)
            for (let i = x * 4; i < data.length; i += width * 4)
              if (ground.some((c, at) => Math.abs(c - data[i + at]) > 8)) {
                columns.push(x / dense - edge);
                break;
              }
          return columns;
        };
        // Somewhere behind the box a card has to go by, or this says nothing.
        const goesBy = document
          .elementsFromPoint(innerWidth / 2, innerHeight - 4)
          .some((el) => el.closest(".orz-card") !== null);
        return { goesBy, left: other(left), right: other(right) };
      },
      data,
      box,
    );
    return {
      ok: saw.goesBy && saw.left.length === 0 && saw.right.length === 0,
      saw,
    };
  },
  faults: { "as-wide-as-the-column": { css: reach } },
});
CASES.push(
  besideTheBox({
    name: "comment-box",
    path: (at) => `${HOME}/issues/${at.long}`,
    box: ".todou-composer",
    reach:
      ".todou-issue-dock{margin-right:0!important;padding-right:0!important}",
  }),
  besideTheBox({
    name: "spec-comment-box",
    path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
    open: '[data-focus-home="spec-comment"]:not(:disabled)',
    box: ".todou-spec-composer-card",
    reach:
      ".todou-spec-composer{margin-inline:0!important;padding-inline:0!important}",
  }),
);

/** Of the 390px, by an iPhone's keyboard (T-1232). */
const SIDEWAYS_LEFT = 115;
/** And while Safari's own bars are out as well (T-1279). */
const BARS_OUT_LEFT = 50;
async function touch(page, { x, y }) {
  for (const [type, touchPoints] of [
    ["touchStart", [{ x, y }]],
    ["touchEnd", []],
  ])
    await page.send("Input.dispatchTouchEvent", { type, touchPoints });
}
/** A finger on the middle of `selector`, brought into view first. */
async function tap(page, selector) {
  const at = await evaluate(
    page,
    async (selector) => {
      const el = document.querySelector(selector);
      const top = () => el.getBoundingClientRect().top;
      for (let i = 0, last = null; i < 30 && last !== top(); i++) {
        last = top();
        el.scrollIntoView({ block: "center" });
        await new Promise((go) => setTimeout(go, 100));
      }
      const { left, height } = el.getBoundingClientRect();
      return { x: left + 30, y: top() + height / 2 };
    },
    selector,
  );
  await touch(page, at);
}
/**
 * The keyboard up over the foot of the page, or gone where `left` is left out.
 * `overlaid`: as on iOS, where it lies over a window that keeps its height,
 * panned to its foot unless `panned` says otherwise. Else the window is that
 * much lower, as in some browsers on Android, and Chromium itself scrolls to
 * what is typed.
 */
async function keyboard(page, view, left, overlaid, panned = true) {
  if (!overlaid)
    await page.send("Emulation.setDeviceMetricsOverride", {
      screenWidth: view.width,
      screenHeight: view.height,
      ...view,
      height: left ?? view.height,
    });
  else
    await evaluate(
      page,
      (says) => {
        for (const name of ["height", "offsetTop"])
          if (says === null) delete visualViewport[name];
          else
            Object.defineProperty(visualViewport, name, {
              configurable: true,
              get: () => says[name],
            });
        visualViewport.dispatchEvent(new Event("resize"));
      },
      left === undefined
        ? null
        : { height: left, offsetTop: panned ? view.height - left : 0 },
    );
  await sleep(400);
}
/** Where the line with the caret is in what can be seen, and if all of it is. */
const typedLine = () => {
  const { height, offsetTop } = visualViewport;
  const { anchorNode, anchorOffset } = getSelection();
  const in_ = (node) => (node.nodeType === 1 ? node : node.parentElement);
  const at = in_(anchorNode.childNodes[anchorOffset] ?? anchorNode);
  const line = at.closest(".cm-line") ?? in_(anchorNode);
  const box = line.getBoundingClientRect();
  const seen = [2, box.height / 2, box.height - 2].every((down) => {
    const y = box.top + down;
    if (y < offsetTop || y > offsetTop + height) return false;
    const hit = document.elementFromPoint(box.left + 12, y);
    return hit !== null && line.closest(".cm-editor").contains(hit);
  });
  return { line: Math.round(box.top - offsetTop), of: height, seen };
};
const pinnedBars = () => {
  const top = (el) => el && Math.round(el.getBoundingClientRect().top);
  return {
    header: top(document.querySelector("header")),
    title: document
      .querySelector("[data-testid=issue-return-row]")
      ?.checkVisibility(),
  };
};
const BARS_STAY = {
  script: `new MutationObserver(()=>document.querySelector("[data-bars-away]")?.removeAttribute("data-bars-away")).observe(document,{subtree:true,attributes:true,attributeFilter:["data-bars-away"]})`,
};
/** `open` brings the editor up; `docked`: it is pinned to the window's foot. */
const typedSideways = ({
  name,
  path,
  editor,
  open,
  docked,
  left = SIDEWAYS_LEFT,
  tall,
  under,
}) => ({
  name: `typed-in-sight-${name}`,
  path,
  viewport: SIDEWAYS,
  touch: true,
  ready: open ?? editor,
  run: async (page) => {
    await sleep(600);
    if (docked) await evaluate(page, () => scrollTo(0, 600));
    if (open !== undefined) {
      await evaluate(page, (q) => document.querySelector(q).click(), open);
      await until(
        page,
        (q) => document.querySelector(q) !== null,
        editor,
        editor,
      );
      await sleep(300);
    }
    await tap(page, editor);
    await sleep(400);
    await keyboard(page, SIDEWAYS, left, docked);
    const lines = [];
    const look = async () => {
      await sleep(150);
      lines.push(await evaluate(page, typedLine));
    };
    await page.send("Input.insertText", { text: "One word" });
    await look();
    for (let i = 0; i < 6; i++) {
      await press(page, "Enter");
      await page.send("Input.insertText", { text: "and another" });
    }
    await look();
    // Back at the first of them, which a box of any height had pushed out.
    for (let i = 0; i < 6; i++) await press(page, "ArrowUp");
    await look();
    await evaluate(page, () => document.activeElement.blur());
    await keyboard(page, SIDEWAYS, undefined, docked);
    const { header } = await evaluate(page, pinnedBars);
    return {
      ok: lines.every(({ seen }) => seen) && header === 0,
      saw: { lines, header },
    };
  },
  faults: {
    "bars-stay": BARS_STAY,
    ...(tall && { "as-high-as-the-draft": { css: tall } }),
    ...(under && { "buttons-under-the-line": { css: under } }),
  },
});
CASES.push(
  typedSideways({
    name: "comment",
    path: (at) => `${HOME}/issues/${at.long}`,
    editor: "[aria-label='Write a comment']",
    docked: true,
    tall: ".todou-composer{--composer-most:40dvh!important}",
  }),
  typedSideways({
    name: "spec-comment",
    path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
    open: '[data-focus-home="spec-comment"]:not(:disabled)',
    editor: "[aria-label='Spec comment']",
    docked: true,
    tall: ".todou-spec-composer-input{max-height:none!important}",
  }),
  typedSideways({
    name: "comment-with-the-bars-out",
    path: (at) => `${HOME}/issues/${at.long}`,
    editor: "[aria-label='Write a comment']",
    docked: true,
    left: BARS_OUT_LEFT,
    under: ".todou-composer > form{flex-direction:column!important}",
  }),
  typedSideways({
    name: "spec-comment-with-the-bars-out",
    path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
    open: '[data-focus-home="spec-comment"]:not(:disabled)',
    editor: "[aria-label='Spec comment']",
    docked: true,
    left: BARS_OUT_LEFT,
    under: ".todou-spec-composer-body{display:block!important}",
  }),
  typedSideways({
    name: "description",
    path: (at) => `${HOME}/issues/${at.long}`,
    open: "[aria-label='edit body']",
    editor: "[aria-label='Issue description']",
  }),
  typedSideways({
    name: "comment-being-edited",
    path: (at) => `${HOME}/issues/${at.linked}`,
    open: "[aria-label='edit comment']",
    editor: "[aria-label='Edit comment']",
  }),
  typedSideways({
    name: "new-card",
    path: () => `${HOME}/issues/new`,
    editor: "[aria-label='Description']",
  }),
);

/** Once the page is long enough to go there, and stays. */
async function downTo(page, to) {
  await sleep(600);
  await until(
    page,
    (to) => {
      if (scrollY === to) return true;
      scrollTo({ top: to, behavior: "instant" });
      return false;
    },
    `the page ${to}px down`,
    to,
  );
  await sleep(300);
}
/** What an iPhone's keyboard and the bar on it leave of a phone held upright. */
const UPRIGHT_LEFT = 460;
/**
 * Safari on a phone: as the keyboard comes for a field, the page is scrolled
 * until that field is halfway up what is left of it, seen before or not, unless
 * the focus was given with `preventScroll` (WebKit's `_zoomToFocusRect`).
 */
const SAFARI_REVEALS = `{
  const focus = HTMLElement.prototype.focus;
  let still = null;
  HTMLElement.prototype.focus = function (how) {
    still = how?.preventScroll ? this : null;
    focus.call(this, how);
  };
  addEventListener("focusin", ({ target }) => {
    if (!target.matches("input, textarea, [contenteditable]") || still === target) return;
    setTimeout(() => {
      const { top, height } = target.getBoundingClientRect();
      scrollBy({ top: top - (${UPRIGHT_LEFT} - height) / 2, behavior: "instant" });
    }, 200);
  }, true);
}`;
CASES.push({
  name: "search-leaves-the-page",
  path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
  viewport: PHONE,
  touch: true,
  script: SAFARI_REVEALS,
  ready: "[data-loc]",
  run: async (page) => {
    await downTo(page, 900);
    // Not `pressOn`, which brings to the middle what is up in a header.
    const click = (label) =>
      evaluate(
        page,
        (label) =>
          document.querySelector(`header [aria-label="${label}"]`).click(),
        label,
      );
    const saw = await steps(page, async () => {
      await click("Search");
      await until(
        page,
        () => document.activeElement.matches("header input"),
        "the search box",
      );
      await sleep(300);
      await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
      await click("Close search");
      await keyboard(page, PHONE, undefined, true);
    });
    return { ok: saw.length === 1 && saw[0] === 900, saw };
  },
  faults: {
    "as-it-gives-the-focus-itself": {
      module: "src/components/search-box.tsx",
      from: "focus({ preventScroll: true })",
      to: "focus()",
    },
    "as-it-gives-it-back": {
      module: "src/components/search-toggle.tsx",
      from: "focus({ preventScroll: true })",
      to: "focus()",
    },
  },
});

CASES.push({
  // Without Safari's scroll, which had brought it over the keyboard.
  name: "spec-comment-over-the-keyboard",
  path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
  viewport: PHONE,
  touch: true,
  ready: '[data-focus-home="spec-comment"]:not(:disabled)',
  run: async (page) => {
    await downTo(page, 900);
    await evaluate(page, () =>
      document
        .querySelector('[data-focus-home="spec-comment"]:not(:disabled)')
        .click(),
    );
    await until(
      page,
      () => document.activeElement.ariaLabel === "Spec comment",
      "the box",
    );
    await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
    const box = () => {
      const { top, bottom } = document
        .querySelector(".todou-spec-composer")
        .getBoundingClientRect();
      return [Math.round(top), Math.round(bottom)];
    };
    const over = await evaluate(page, box);
    await keyboard(page, PHONE, undefined, true);
    const after = await evaluate(page, box);
    return {
      ok: over[0] > 0 && over[1] === UPRIGHT_LEFT && after[1] === PHONE.height,
      saw: { over, after },
    };
  },
  faults: {
    "at-the-window's-foot": {
      css: ".todou-spec-composer{bottom:0!important}",
    },
  },
});

CASES.push({
  name: "spec-comment-leaves-the-page",
  path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
  viewport: PHONE,
  touch: true,
  ready: "[data-loc]",
  run: async (page) => {
    await downTo(page, 900);
    // The last paragraph in the window, which the box is to come over.
    const comment = async () => {
      await evaluate(page, () => {
        const block = [...document.querySelectorAll("[data-loc]")].findLast(
          (el) => el.getBoundingClientRect().bottom < innerHeight - 60,
        );
        getSelection().selectAllChildren(block);
        window.__words = getSelection().getRangeAt(0).cloneRange();
      });
      await until(
        page,
        () =>
          [...document.querySelectorAll("button")].some((el) =>
            /^Comment L/.test(el.innerText),
          ),
        "the button over the words",
      );
      await pressOn(page, /^Comment L/);
      await until(
        page,
        () => document.activeElement.ariaLabel === "Spec comment",
        "the box",
      );
      await sleep(300);
      await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
      await sleep(600);
    };
    const cancel = async () => {
      await pressOn(page, /^cancel comment$/);
      await keyboard(page, PHONE, undefined, true);
    };
    const y = () => evaluate(page, () => Math.round(scrollY));
    await comment();
    const words = await evaluate(page, () => {
      const { left, top, bottom } = window.__words.getBoundingClientRect();
      const text = window.__words.commonAncestorContainer;
      return {
        // Over the page's top, with the page: 460px have room for one of them.
        bar: Math.round(
          document
            .querySelector('[role="toolbar"][aria-label="Spec"]')
            .getBoundingClientRect().bottom,
        ),
        from: Math.round(top),
        to: Math.round(bottom),
        // Under the keyboard too there is the page, and no keyboard is drawn.
        seen: [top + 4, bottom - 4].every(
          (at) =>
            at < visualViewport.height &&
            text.contains(document.elementFromPoint(left + 8, at)),
        ),
      };
    });
    const during = await y();
    await cancel();
    const after = await y();
    await comment();
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 195,
      y: 200,
      deltaX: 0,
      deltaY: 300,
    });
    await sleep(800);
    const own = await y();
    await cancel();
    const kept = await y();
    return {
      ok:
        words.seen &&
        words.bar < 0 &&
        during > 900 &&
        after === 900 &&
        own > during &&
        kept === own,
      saw: { words, during, after, own, kept },
    };
  },
  faults: {
    "bars-stay": BARS_STAY,
    "box-over-the-words": {
      module: "src/lib/use-comment-place.ts",
      from: "if (height <= 0) return;",
      to: "return;",
    },
    "stays-where-it-went": {
      module: "src/lib/use-comment-place.ts",
      from: "y !== null &&",
      to: "false &&",
    },
    "takes-the-reader-back": {
      module: "src/lib/use-comment-place.ts",
      from: "if (performance.now() - byHand.current > GLIDE_MS) return;",
      to: "return;",
    },
  },
});

/** Has orz's `isTouchWebKit` take the browser for Safari on an iPhone. */
const AS_IPHONE = `{
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...asked) =>
    asked[0] === "-webkit-touch-callout" ? asked[1] === "none" : supports(...asked);
}`;
/**
 * Held sideways, a phone has room for one line over the box a spec's comment is
 * typed in, and that is what the comment is on, from its first word (T-1294).
 */
for (const theme of ["default", "luna-desk"])
  CASES.push({
    name: `what-a-comment-is-on-sideways-in-${theme}`,
    path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
    viewport: SIDEWAYS,
    touch: true,
    script: `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))})`,
    ready: "p[data-loc]",
    run: async (page) => {
      await downTo(page, 600);
      const first = await evaluate(page, () => {
        const blocks = [...document.querySelectorAll("p[data-loc]")];
        const at = blocks.findIndex(
          (el) => el.getBoundingClientRect().top > innerHeight / 3,
        );
        const [from, to] = [blocks[at], blocks[at + 1]];
        getSelection().setBaseAndExtent(from, 0, to, to.childNodes.length);
        return from.innerText.slice(0, 24);
      });
      const button = "[data-selection-action] button";
      await until(
        page,
        (q) => document.querySelector(q) !== null,
        button,
        button,
      );
      await evaluate(page, (q) => document.querySelector(q).click(), button);
      await until(
        page,
        () => document.activeElement.ariaLabel === "Spec comment",
        "the box",
      );
      await sleep(300);
      await keyboard(page, SIDEWAYS, SIDEWAYS_LEFT, true);
      await page.send("Input.insertText", { text: "One word" });
      await sleep(600);
      const { seen: isTypedSeen } = await evaluate(page, typedLine);
      const quote = await evaluate(page, () => {
        const el = document.querySelector(".todou-spec-composer-quote");
        const { left, top, bottom, height } = el.getBoundingClientRect();
        return {
          says: el.innerText.slice(0, 24),
          from: Math.round(top - visualViewport.offsetTop),
          height: Math.round(height),
          seen: [top + 1, bottom - 2].every((y) =>
            el.contains(document.elementFromPoint(left + 20, y)),
          ),
        };
      });
      return {
        ok:
          isTypedSeen && quote.seen && quote.from >= 0 && quote.says === first,
        saw: { isTypedSeen, first, quote },
      };
    },
    faults: {
      "all-of-its-lines": {
        css: ".todou-spec-composer-quote{white-space:pre-wrap!important}",
      },
      "where-it-is-as-well": {
        css: ".todou-spec-composer-anchor{display:flex!important}.todou-spec-composer-quote{margin-top:0!important;padding-block:6px!important}",
      },
    },
  });

/**
 * An iPhone's Safari as it gives a field the focus: whether the page is to be
 * scrolled for it is noted once, by the first focus it is told of in 26, and in
 * 27 by the last before it draws, with the ones that a selection set in an
 * editor gives (WebKit's `_elementDidFocus`, `setFocusedElementIfNeeded`). It is
 * told between the field's `focus` and its `focusin`. The keyboard comes 200ms
 * later, and the page with it.
 */
const safariFocuses = (version) => `${AS_IPHONE}{
  const isField = (el) => el?.matches?.("input, textarea, [contenteditable]") === true;
  let noted = null;
  let isStill = false;
  const tell = (field, still) => {
    if (noted?.field === field) {
      if (${version} === 27 && !noted.isDrawn) noted.still = still;
      return;
    }
    const own = (noted = { field, still, isDrawn: false });
    requestAnimationFrame(() => { own.isDrawn = true; });
    setTimeout(() => {
      if (noted !== own) return;
      const { top, height } = field.getBoundingClientRect();
      window.__told = own.still ? "stay" : "scroll";
      if (!own.still)
        scrollBy({ top: top - (${UPRIGHT_LEFT} - height) / 2, behavior: "instant" });
    }, 200);
  };
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (how) {
    const still = how?.preventScroll === true;
    if (document.activeElement === this) return isField(this) && tell(this, still);
    const was = isStill;
    isStill = still;
    focus.call(this, how);
    isStill = was;
  };
  for (const name of ["collapse", "extend", "addRange", "setBaseAndExtent"]) {
    const set = Selection.prototype[name];
    Selection.prototype[name] = function (...given) {
      set.apply(this, given);
      const field = document.activeElement;
      if (field?.isContentEditable && field.contains(this.focusNode)) tell(field, false);
    };
  }
  addEventListener("focusin", ({ target }) => { if (isField(target)) tell(target, isStill); }, true);
  addEventListener("focusout", () => { noted = null; }, true);
}`;
/**
 * A field in a bar that rides the keyboard has the focus, and the page behind it
 * is where it was: while the keyboard is up, with the line that is typed over
 * it, and once it has gone (UI-762). `open`: what a finger brings it up by, once
 * the words in the middle of `picked` are selected, if that is given. The page
 * itself brings those out from under the box, so with them it is where it was
 * once `close` has been pressed; see `spec-comment-leaves-the-page`.
 */
const pageStays = ({
  name,
  path,
  picked,
  open,
  close,
  ready = open,
  field,
  box,
  marked,
}) =>
  [26, 27].map((version) => ({
    name: `page-stays-for-the-${name}-in-${version}`,
    path,
    viewport: PHONE,
    touch: true,
    script: safariFocuses(version),
    ready,
    run: async (page) => {
      await downTo(page, 900);
      const from = await evaluate(page, () => Math.round(scrollY));
      if (picked !== undefined) {
        await evaluate(
          page,
          (picked) =>
            getSelection().selectAllChildren(
              [...document.querySelectorAll(picked)].find(
                (el) => el.getBoundingClientRect().top > innerHeight / 2,
              ),
            ),
          picked,
        );
        await until(
          page,
          (open) => document.querySelector(open) !== null,
          open,
          open,
        );
        await sleep(300);
      }
      const at = await evaluate(
        page,
        (open) => {
          const { left, width, top, height } = document
            .querySelector(open)
            .getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        },
        open,
      );
      await touch(page, at);
      await until(
        page,
        (field) => document.activeElement.ariaLabel === field,
        field,
        field,
      );
      // It has made up its mind before the keyboard says that it is there.
      await sleep(300);
      await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
      await page.send("Input.insertText", { text: "One word" });
      await sleep(150);
      // Stopped on its way there the page can end a pixel off.
      if (picked !== undefined) await sleep(800);
      const { seen } = await evaluate(page, typedLine);
      const up = await evaluate(
        page,
        (box) => [
          window.__told,
          Math.round(scrollY),
          Math.round(
            document.querySelector(box).getBoundingClientRect().bottom,
          ),
        ],
        box,
      );
      await evaluate(
        page,
        (close) =>
          close === null
            ? document.activeElement.blur()
            : document.querySelector(close).click(),
        close ?? null,
      );
      await keyboard(page, PHONE, undefined, true);
      const after = await evaluate(page, () => Math.round(scrollY));
      return {
        ok:
          up[0] === "stay" &&
          (picked !== undefined || up[1] === from) &&
          up[2] <= UPRIGHT_LEFT &&
          seen &&
          after === from,
        saw: { from, up, seen, after },
      };
    },
    faults: {
      // 26 goes by the first focus, for which CodeMirror itself says to stay.
      ...(version === 27 && {
        "as-in-any-other-browser": {
          script: `CSS.supports = ((supports) => (...asked) => asked[0] !== "-webkit-touch-callout" && supports(...asked))(CSS.supports)`,
        },
      }),
      "not-said-to-ride-it": {
        module: marked,
        from: '"data-vv-follow": ""',
        to: '"data-vv-stays": ""',
      },
    },
  }));
CASES.push(
  ...pageStays({
    name: "comment",
    path: (at) => `${HOME}/issues/${at.long}`,
    open: "[data-composer-opener]",
    field: "Write a comment",
    box: ".todou-issue-dock",
    marked: "src/pages/issue-detail.tsx",
  }),
  ...pageStays({
    name: "spec-comment",
    path: (at) => `${HOME}/issues/${at.drawn}/spec?v=1&file=design.md`,
    picked: "[data-loc] p, p[data-loc]",
    open: "[data-selection-action] button",
    close: ".todou-spec-composer-close",
    ready: "[data-loc]",
    field: "Spec comment",
    box: ".todou-spec-composer",
    marked: "src/components/spec/spec-composer.tsx",
  }),
);

/**
 * A draft longer than the room under the bars at the window's top: the line of
 * it that is tapped is seen as the keyboard comes, and none of the box is
 * behind them (T-1290).
 */
const tappedInADraft = ({ name, theme }) => ({
  name: `tapped-line-of-a-long-draft-in-${name}`,
  path: (at) => `${HOME}/issues/${at.long}`,
  viewport: PHONE,
  touch: true,
  script: `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))});${safariFocuses(27)}`,
  ready: "[data-composer-opener]",
  run: async (page) => {
    const EDITOR = "[aria-label='Write a comment']";
    await downTo(page, 900);
    await evaluate(page, () =>
      document.querySelector("[data-composer-opener]").click(),
    );
    await until(
      page,
      (editor) => document.activeElement.matches(editor),
      "the box",
      EDITOR,
    );
    for (let i = 1; i <= 30; i++) {
      if (i > 1) await press(page, "Enter");
      await page.send("Input.insertText", { text: `Line ${i}` });
    }
    await evaluate(page, () => document.activeElement.blur());
    await sleep(500);
    const at = await evaluate(
      page,
      (editor) => {
        const line = [...document.querySelectorAll(`${editor} .cm-line`)].find(
          (line) => {
            const { left, top, height } = line.getBoundingClientRect();
            return line.contains(
              document.elementFromPoint(left + 8, top + height / 2),
            );
          },
        );
        const { left, top, height } = line.getBoundingClientRect();
        return { x: left + 12, y: top + height / 2, words: line.innerText };
      },
      EDITOR,
    );
    await touch(page, at);
    await sleep(300);
    await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
    await sleep(700);
    const { seen, line } = await evaluate(page, typedLine);
    const [bars, box, words] = await evaluate(page, () => [
      Math.round(
        document
          .querySelector("[data-testid=issue-return-row]")
          .getBoundingClientRect().bottom,
      ),
      Math.round(
        document.querySelector(".todou-composer").getBoundingClientRect().top,
      ),
      getSelection().anchorNode.parentElement.closest(".cm-line")?.innerText,
    ]);
    return {
      ok: seen && box >= bars && words === at.words,
      saw: { line, seen, bars, box, tapped: at.words, words },
    };
  },
  faults: {
    "as-high-as-it-is-without-a-keyboard": {
      css: ".todou-composer{--composer-most:40dvh!important}",
    },
  },
});
CASES.push(
  tappedInADraft({ name: "default", theme: "default" }),
  tappedInADraft({ name: "luna-desk", theme: "luna-desk" }),
);

/**
 * An iPhone's keyboard, as `__keys`: it comes for a focus that a tap gives
 * before its click is over, not for one a frame or a request later, and stays
 * for one that goes from field to field (WebKit's `_elementDidFocus`).
 */
const IPHONE_KEYS = `{
  const isField = (el) => el?.matches?.("input, textarea, [contenteditable]") === true;
  let isTap = false;
  window.__keys = false;
  addEventListener("click", () => {
    isTap = true;
    // For one that is stopped on its way up.
    setTimeout(() => { isTap = false; });
  }, true);
  addEventListener("click", () => { isTap = false; });
  addEventListener("focusin", ({ target }) => {
    if (isTap && isField(target)) window.__keys = true;
  }, true);
  addEventListener("focusout", ({ relatedTarget }) => {
    if (!isField(relatedTarget)) window.__keys = false;
  }, true);
}`;
/** Runs in the page: the box's lines, a bar before the one the caret is on. */
const linesWithCaret = () => {
  const { anchorNode: node } = getSelection();
  const caret = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(
    ".cm-line",
  );
  return [...document.activeElement.querySelectorAll(".cm-line")]
    .map((line) => `${line === caret ? "|" : ""}${line.innerText.trim()}`)
    .join("\n");
};
/**
 * `taps`, in turn, on what is called that, and `field` is typed in at once.
 * `selected`: some of the comment's words are, first. `quotes`: the caret is on
 * a line of its own under the quote, over the keyboard, and the page has not
 * moved.
 */
const typedAtOnce = ({
  name,
  on = "answered",
  selected = false,
  taps,
  field,
  quotes = false,
  faults,
}) => ({
  name: `keyboard-comes-with-the-tap-${name}`,
  path: (at) => `${HOME}/issues/${at[on]}`,
  viewport: PHONE,
  touch: true,
  script: IPHONE_KEYS,
  ready: ".todou-entry-time[aria-haspopup]",
  run: async (page) => {
    await sleep(900);
    // Until it is touched the card goes back to where it opened.
    await evaluate(page, () => dispatchEvent(new WheelEvent("wheel")));
    await evaluate(
      page,
      (selected) => {
        const words = [...document.querySelectorAll("p")].find((p) =>
          /the answer/i.test(p.textContent),
        );
        words.scrollIntoView({ block: "center", behavior: "instant" });
        if (selected) getSelection().selectAllChildren(words);
      },
      selected,
    );
    await sleep(500);
    const from = await evaluate(page, () => Math.round(scrollY));
    for (const tap of taps) {
      await pressOn(page, tap, "touch");
      await sleep(500);
    }
    const look = (field) => ({
      keys: window.__keys,
      typing: document.activeElement.matches(field),
      y: Math.round(scrollY),
    });
    for (let i = 0; i < 50; i++) {
      if ((await evaluate(page, look, field)).typing) break;
      await sleep(100);
    }
    // The menu is gone by then, and has not taken the focus back.
    await sleep(700);
    const saw = await evaluate(page, look, field);
    if (!quotes) return { ok: saw.keys && saw.typing, saw };
    const lines = await evaluate(page, linesWithCaret);
    const isUnder = lines === "> The answer is here.\n\n|";
    await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
    const seen = isUnder && (await evaluate(page, typedLine)).seen;
    return {
      ok: saw.keys && saw.typing && saw.y === from && seen,
      saw: { ...saw, from, lines, seen },
    };
  },
  faults,
});
const ENTRY_MENU = "src/components/issue/entry-actions-menu.tsx";
const COMMENT = "src/components/timeline/comment-item.tsx";
const ACTIONS = /^Comment actions/;
const COMMENT_BOX = "[aria-label='Write a comment']";
CASES.push(
  typedAtOnce({
    name: "quote-selected",
    selected: true,
    taps: [/^Quote reply$/],
    field: COMMENT_BOX,
    quotes: true,
    faults: {
      "a-frame-later": {
        module: "src/components/timeline/composer.tsx",
        from: "open();",
        to: "requestAnimationFrame(open);",
      },
    },
  }),
  typedAtOnce({
    name: "quote-from-menu",
    taps: [ACTIONS, /^Quote reply$/],
    field: COMMENT_BOX,
    quotes: true,
    faults: {
      "with-the-menu-open": {
        module: ENTRY_MENU,
        from: "flushSync(() => setOpen(false));",
        to: "",
      },
      "back-to-the-time": {
        module: ENTRY_MENU,
        from: "typing.current = true;",
        to: "",
      },
    },
  }),
  typedAtOnce({
    name: "edit-comment",
    taps: [ACTIONS, /^Edit$/],
    field: "[aria-label='Edit comment']",
    faults: {
      "a-frame-later": {
        module: COMMENT,
        from: "flushSync(toggleEditor)",
        to: "requestAnimationFrame(toggleEditor)",
      },
    },
  }),
  typedAtOnce({
    name: "edit-action",
    on: "acted",
    taps: [ACTIONS, /^Edit action$/],
    field: "[aria-label='Edit action']",
    faults: {
      "a-frame-later": {
        module: "src/components/timeline/action-item.tsx",
        from: "input.focus();",
        to: "requestAnimationFrame(() => input.focus());",
      },
    },
  }),
  typedAtOnce({
    name: "reference",
    taps: [ACTIONS, /^Reference in a new issue$/, /\(current\)/],
    field: "#new-issue-title",
    faults: {
      "once-the-page-is-there": {
        module: ENTRY_MENU,
        from: 'raiseKeyboard("Title")',
        to: "undefined",
      },
    },
  }),
);

/**
 * An iPhone of `release` as the keyboard comes for an editor in the page and
 * leaves `left` of the window. For a focus given without a scroll the page
 * stays, and Safari 26 goes by the first it is given, 27 by the last before it
 * draws, a selection set in the editor being one more, with a scroll. Else the
 * middle of the editor goes to the middle of what is left, 100ms after the
 * keyboard is there (T-1236, UI-762). CodeMirror goes by what browser it is in.
 * `__steps`: where the page has been since the tap.
 */
const iphoneOpens = (release, left) => `{
  const says = (name, value) => Object.defineProperty(navigator, name, { get: () => value });
  says("vendor", "Apple Computer, Inc.");
  says("userAgent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${release}.0 Mobile/15E148 Safari/604.1");
  let field = null;
  let told = [];
  const isEditor = (el) => el?.closest?.("[data-focus-back]") != null;
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = function (how) {
    focus.call(this, how);
    if (isEditor(this) && document.activeElement === this) told.push(how?.preventScroll === true);
  };
  for (const name of ["collapse", "extend", "setBaseAndExtent", "addRange"]) {
    const set = Selection.prototype[name];
    Selection.prototype[name] = function (...where) {
      set.apply(this, where);
      if (isEditor(document.activeElement)) told.push(false);
    };
  }
  const y = () => Math.round(scrollY);
  addEventListener("click", ({ target }) => {
    const isEdit = /^Edit$/.test(target.closest("[role=menuitem]")?.innerText.trim());
    if (!isEdit && target.closest("[aria-label='edit comment']") === null) return;
    window.__steps = [y()];
    told = [];
    addEventListener("scroll", () => {
      if (window.__steps.at(-1) !== y()) window.__steps.push(y());
    });
    requestAnimationFrame(() => {
      const stays = ${release} === 26 ? told[0] : told.at(-1);
      // The site's header follows the page only for a moment after a touch, and
      // a phone is quicker than this page is in development.
      for (const type of ["touchstart", "touchend"]) dispatchEvent(new Event(type));
      setTimeout(() => {
        Object.defineProperty(visualViewport, "height", { configurable: true, get: () => ${left} });
        visualViewport.dispatchEvent(new Event("resize"));
        if (stays) return;
        setTimeout(() => {
          const { top, height } = document.activeElement.getBoundingClientRect();
          scrollBy({ top: top - (${left} - height) / 2, behavior: "instant" });
        }, 100);
      }, 200);
    });
  }, true);
}`;
/** Over the keys and the bar on them, with Safari's own bars in. */
const IPHONE_LEFT = 376;
/** Runs in the page: scrolls it, as a reader does, to have the comment there. */
const toTheAnswer = (at) => {
  const words = [...document.querySelectorAll("p")].find((p) =>
    /the answer/i.test(p.textContent),
  );
  dispatchEvent(new WheelEvent("wheel"));
  const { top } = words.getBoundingClientRect();
  scrollBy({ top: top - at, behavior: "instant" });
};
/** Runs in the page: how far down the head of a run and its fade come. */
const underTheHead = () => {
  const heads = document.querySelectorAll(
    "[data-standing]:not([data-stand-in]) .todou-timeline-run-strip",
  );
  const { bottom, height } = [...heads].at(-1)?.getBoundingClientRect() ?? {};
  // In a low window it has let go, and is somewhere up the page.
  return height > 0 && bottom > 0 ? Math.round(bottom) + 16 : 0;
};
/**
 * A comment that is edited from its menu, or by the pencil that is there on a
 * wider screen, low down in the window or right under the card's title: its
 * first line is in sight once the keyboard is up, and the page has gone there in
 * `steps`.
 * `draft`: a comment not sent yet is in the box, which stands over the page.
 */
const editedInSight = ({
  name,
  on = "told",
  viewport = PHONE,
  left = IPHONE_LEFT,
  release = 27,
  isUnderTitle = false,
  hasPencil = false,
  steps = 1,
  draft,
  faults,
}) => ({
  name: `edited-in-sight-${name}`,
  path: (at) => `${HOME}/issues/${at[on]}`,
  viewport,
  touch: true,
  script: iphoneOpens(release, left),
  ready: hasPencil
    ? "[aria-label='edit comment']"
    : "[aria-label='Comment actions'], .todou-entry-time[aria-haspopup]",
  run: async (page) => {
    await sleep(900);
    await evaluate(page, () => dispatchEvent(new WheelEvent("wheel")));
    if (draft) {
      await tap(page, COMMENT_BOX);
      await sleep(300);
      await page.send("Input.insertText", { text: draft });
      await evaluate(page, () => document.activeElement.blur());
      await sleep(600);
    }
    await evaluate(page, toTheAnswer, 0.75 * viewport.height + 300);
    await sleep(500);
    // Down to it: the site's header is off the window by then.
    await evaluate(page, toTheAnswer, 0.75 * viewport.height);
    await sleep(700);
    if (!hasPencil) {
      await pressOn(page, ACTIONS, "touch");
      await sleep(500);
    }
    // As far up as it goes under a finger that scrolls: what opens is not seen.
    if (isUnderTitle) await evaluate(page, toTheAnswer, 30);
    await sleep(500);
    await pressOn(page, hasPencil ? /^edit comment$/ : /^Edit$/, "touch");
    await sleep(2000);
    const { line, seen } = await evaluate(page, typedLine);
    const places = await evaluate(page, () => window.__steps);
    const head = await evaluate(page, underTheHead);
    return {
      ok: seen && line >= head && places.length <= steps + 1,
      saw: { line, head, seen, places },
    };
  },
  faults,
});
const HELPER = "src/lib/on-screen-keyboard.ts";
const NOT_PLACED = {
  module: HELPER,
  from: "if (at >= start - 1 && at <= last) return;",
  to: "return;",
};
CASES.push(
  editedInSight({
    name: "26",
    release: 26,
    faults: {
      "where-it-was": NOT_PLACED,
      "told-too-late": {
        module: HELPER,
        from: 'document.addEventListener("focus", first, true);',
        to: "",
      },
    },
  }),
  editedInSight({
    name: "27",
    faults: {
      "where-it-was": NOT_PLACED,
      "told-too-early": {
        module: HELPER,
        from: "queueMicrotask(",
        to: "void (",
      },
    },
  }),
  editedInSight({
    name: "from-under-the-title",
    isUnderTitle: true,
    faults: {
      "no-room-for-the-header": {
        module: HELPER,
        from: "? headerHidden() : 0",
        to: "? 0 : 0",
      },
    },
  }),
  editedInSight({
    name: "over-a-tall-draft",
    on: "answered",
    draft: "/me looks for it",
    faults: { "where-it-was": NOT_PLACED },
  }),
  editedInSight({
    name: "sideways",
    viewport: SIDEWAYS,
    left: BARS_OUT_LEFT,
    // What is pinned lets go of the page once the keyboard is up.
    steps: 2,
    faults: {
      "as-if-the-bars-stayed": {
        module: HELPER,
        from: "const areAway =",
        to: "const areAway = false &&",
      },
    },
  }),
  editedInSight({
    name: "sideways-by-the-pencil",
    on: "named",
    viewport: SIDEWAYS,
    left: BARS_OUT_LEFT,
    hasPencil: true,
    steps: 2,
    faults: {
      "opened-and-no-more": {
        module: COMMENT,
        from: "openInSight(() =>",
        to: "((open) => open())(() =>",
      },
    },
  }),
);

/**
 * What a menu's filter finds is under it in the little that a keyboard leaves
 * of a phone held sideways, and the ground of the sheet they are in goes on
 * down to the keys (T-1255, T-1257). Luna Desk holds the filter itself. On an
 * iPhone orz keeps the line that is typed clear of the edge of what scrolls
 * round it, and so took such a sheet back from what was found (T-1288).
 */
/** Safari keeps a page clear of an iPhone's corners, and a wider one floats its menus. */
const BETWEEN_CORNERS = { ...SIDEWAYS, width: 750 };
for (const theme of ["default", "luna-desk"])
  CASES.push({
    name: `filter-and-what-it-finds-in-${theme}`,
    path: () => HOME,
    viewport: BETWEEN_CORNERS,
    touch: true,
    script: `${AS_IPHONE}localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))})`,
    ready: 'button[aria-label="Theme"]',
    run: async (page) => {
      const filter = ".orz-dropdown-menu-filter-input";
      await sleep(600);
      await evaluate(page, () =>
        document.querySelector('button[aria-label="Theme"]').click(),
      );
      await until(
        page,
        (q) => document.querySelector(q) !== null,
        "the filter",
        filter,
      );
      await sleep(400);
      await tap(page, filter);
      await keyboard(page, BETWEEN_CORNERS, SIDEWAYS_LEFT, true);
      await page.send("Input.insertText", { text: "tess" });
      await sleep(500);
      const saw = await evaluate(
        page,
        (filter) => {
          const { height, offsetTop } = visualViewport;
          const isSeen = (el) => {
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + 40,
              box.top + box.height / 2,
            );
            return (
              box.top >= offsetTop - 1 &&
              box.bottom <= offsetTop + height + 1 &&
              hit !== null &&
              el.contains(hit)
            );
          };
          const sheet = document.querySelector("[data-form=sheet]");
          const { content, backgroundColor } = getComputedStyle(
            sheet.parentElement,
            "::after",
          );
          return {
            filter: isSeen(document.querySelector(filter)),
            found: [...sheet.querySelectorAll(".orz-filter-menu-row")]
              .filter(isSeen)
              .map((row) => row.innerText.split("\n")[0]),
            below: content === "none" ? null : backgroundColor,
            ground: getComputedStyle(sheet).backgroundColor,
          };
        },
        filter,
      );
      return {
        ok: saw.filter && saw.found.length > 0 && saw.below === saw.ground,
        saw,
      };
    },
    faults: {
      "as-if-there-were-room": {
        script:
          'new MutationObserver(()=>document.querySelector("[data-short]")?.removeAttribute("data-short")).observe(document,{subtree:true,attributes:true,attributeFilter:["data-short"]})',
      },
      ...(theme === "luna-desk" && {
        "filter-goes-by": {
          css: ".orz-dropdown-menu-filter-box{position:relative!important}",
        },
        "page-shows-below": {
          css: "[data-radix-popper-content-wrapper]::after{content:none!important}",
        },
      }),
    },
  });

/**
 * The projects to quote an entry in are searched over the keyboard on a phone,
 * in the place of the menu they were opened from, and stand whole beside that
 * menu under a mouse (T-1289).
 */
/** Runs in the page: where the list of projects is, and what of it is seen. */
const projectsToQuoteIn = (filter) => {
  const { height, offsetTop } = visualViewport;
  const list = document.querySelector(filter).closest("[data-filtering]");
  const menu = document.querySelector(".orz-dropdown-menu-content");
  const box = list.getBoundingClientRect();
  const isSeen = (el, x, y) => {
    const hit = document.elementFromPoint(x, y);
    return y >= offsetTop && y <= offsetTop + height && el.contains(hit);
  };
  const middle = (el) => {
    const { left, width, top, height } = el.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  };
  // A corner is round.
  const [near, far] = [10, 3];
  return {
    filter: isSeen(list, ...middle(document.querySelector(filter))),
    found: [...list.querySelectorAll("[role=option]")]
      .filter((row) => isSeen(row, ...middle(row)))
      .map((row) => row.innerText.split("\n")[0]),
    whole: [
      [box.left + near, box.top + far],
      [box.right - near, box.top + far],
      [box.left + near, box.bottom - far],
      [box.right - near, box.bottom - far],
    ].every(([x, y]) => isSeen(list, x, y)),
    // Of the menu it was opened from, and not of the list within that.
    menu: [...menu.querySelectorAll("[role=menuitem]")].some(
      (row) => !list.contains(row) && isSeen(row, ...middle(row)),
    ),
    box: [box.left, box.top, box.right, box.bottom].map(Math.round),
  };
};
for (const theme of ["default", "luna-desk"]) {
  const dressed = `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))})`;
  const filter = ".orz-dropdown-menu-filter-input";
  CASES.push(
    {
      name: `projects-over-the-keyboard-in-${theme}`,
      path: (at) => `${HOME}/issues/${at.answered}`,
      viewport: PHONE,
      touch: true,
      script: safariFocuses(27) + dressed,
      ready: ".todou-entry-time[aria-haspopup]",
      run: async (page) => {
        await sleep(900);
        await pressOn(page, ACTIONS, "touch");
        await sleep(500);
        await pressOn(page, /^Reference in a new issue$/, "touch");
        await sleep(500);
        const at = await evaluate(
          page,
          (filter) => {
            const { left, top, height } = document
              .querySelector(filter)
              .getBoundingClientRect();
            return { x: left + 40, y: top + height / 2 };
          },
          filter,
        );
        await touch(page, at);
        await sleep(300);
        await keyboard(page, PHONE, UPRIGHT_LEFT, true, false);
        await page.send("Input.insertText", { text: "moved" });
        await sleep(400);
        const saw = await evaluate(page, projectsToQuoteIn, filter);
        return {
          ok: saw.filter && saw.found.length === 1 && !saw.menu,
          saw,
        };
      },
      faults: {
        // It asks orz for that itself, wherever it stands (UI-770).
        "never-told-of-the-keyboard": {
          css: "[data-radix-popper-content-wrapper]:has(.orz-dropdown-menu-sub-content){--orz-menu-sheet-bottom:0px!important}",
        },
      },
    },
    {
      name: `projects-beside-the-menu-in-${theme}`,
      path: (at) => `${HOME}/issues/${at.answered}`,
      viewport: DESK,
      script: dressed,
      ready: "[aria-label='Comment actions']",
      run: async (page) => {
        await sleep(900);
        await pressOn(page, ACTIONS, "mouse");
        await sleep(500);
        const row = await evaluate(
          page,
          place,
          /^Reference in a new issue$/.source,
          false,
        );
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: row.x,
          y: row.y,
        });
        await until(
          page,
          (q) => document.querySelector(q) !== null,
          "the projects",
          filter,
        );
        await sleep(400);
        const open = await evaluate(page, projectsToQuoteIn, filter);
        // Where there is a mouse the box has the focus already.
        await evaluate(page, (q) => document.querySelector(q).focus(), filter);
        await page.send("Input.insertText", { text: "moved" });
        await sleep(300);
        const saw = await evaluate(page, projectsToQuoteIn, filter);
        return {
          ok: open.whole && saw.whole && saw.menu && saw.found.length === 1,
          saw: { open, saw },
        };
      },
      faults: {
        // As the menu itself is while it opens and closes.
        "in-a-menu-that-moves": {
          module: ENTRY_MENU,
          from: "DropdownMenuPortal,",
          to: "DropdownMenuGroup as DropdownMenuPortal,",
          css: ".orz-dropdown-menu-content{transform:translateY(0)}",
        },
      },
    },
  );
}

/**
 * A list that comes up from the phone's foot ends clear of the bar along it,
 * and a word longer than a row breaks in the row (T-1284). Luna Desk draws both
 * the sheet and the rows itself.
 */
const UPRIGHT_HOME_BAR = 34;
for (const theme of ["default", "luna-desk"])
  CASES.push({
    name: `list-from-the-foot-in-${theme}`,
    path: () => "/settings/tokens",
    viewport: PHONE,
    touch: true,
    script: `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme, mode: "light" } }))})`,
    ready: "[aria-label='Token expiration']",
    run: async (page) => {
      await page.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { bottom: UPRIGHT_HOME_BAR },
      });
      await sleep(600);
      await tap(page, "[aria-label='Token expiration']");
      await until(
        page,
        () =>
          document.querySelector("[data-form=sheet] [role=option]") !== null,
        "the list",
      );
      await sleep(600);
      const saw = await evaluate(page, () => {
        const sheet = document.querySelector("[data-form=sheet]");
        const rows = [...sheet.querySelectorAll("[role=option]")];
        const up = Math.round(
          innerHeight - rows.at(-1).getBoundingClientRect().bottom,
        );
        const words = document
          .createTreeWalker(rows[0], NodeFilter.SHOW_TEXT)
          .nextNode();
        words.data = "Donaudampfschifffahrt".repeat(4);
        const range = document.createRange();
        range.selectNodeContents(words);
        return {
          up,
          sheet: Math.round(sheet.getBoundingClientRect().right),
          word: Math.round(range.getBoundingClientRect().right),
        };
      });
      return {
        ok: saw.up >= UPRIGHT_HOME_BAR && saw.word <= saw.sheet,
        saw,
      };
    },
    faults: {
      "down-to-the-edge": {
        css: "[data-form=sheet]{border-bottom-width:1px!important}",
      },
      "word-runs-out": {
        css: "[role=option],[role=option] *{overflow-wrap:normal!important}",
      },
    },
  });

/** Held upright, and on a tablet, there is room for them all. */
const LOW_THOUGH_IT_IS_NOT = `Object.defineProperty(visualViewport,"scale",{get:()=>0.3})`;
for (const [name, viewport, left, fault] of [
  ["a-phone-upright", PHONE, 377, LOW_THOUGH_IT_IS_NOT],
  [
    "a-tablet",
    {
      width: 1133,
      height: 744,
      screenWidth: 1133,
      screenHeight: 744,
      mobile: true,
    },
    190,
    `Object.defineProperty(screen,"height",{get:()=>390})`,
  ],
])
  CASES.push({
    name: `bars-stay-on-${name}`,
    path: (at) => `${HOME}/issues/${at.long}`,
    viewport,
    touch: true,
    ready: "[aria-label='Write a comment']",
    run: async (page) => {
      await sleep(600);
      await evaluate(page, () => scrollTo(0, 600));
      await evaluate(page, () =>
        document
          .querySelector("[aria-label='Write a comment']")
          .focus({ preventScroll: true }),
      );
      await sleep(300);
      await keyboard(page, viewport, left, true);
      await page.send("Input.insertText", { text: "One word" });
      await evaluate(page, () => scrollTo(0, 600));
      await sleep(300);
      const saw = await evaluate(page, pinnedBars);
      return { ok: saw.header === viewport.height - left && saw.title, saw };
    },
    faults: { "as-if-it-were-low": { script: fault } },
  });

/**
 * The newer version's toast has room under the last lines of an old one, and
 * stays in it: it would keep off that as off any bar, and lie on the lines.
 */
CASES.push({
  name: "toast-in-its-own-room",
  path: (at) => `${HOME}/issues/${at.spec}/spec?v=1&file=design.md`,
  viewport: DESK,
  ready: "[data-sonner-toast]",
  run: async (page) => {
    await until(
      page,
      () => document.documentElement.scrollHeight > innerHeight * 2,
      "a page to scroll",
    );
    await evaluate(page, () =>
      scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      }),
    );
    await sleep(1200);
    const saw = await evaluate(page, () => ({
      toast: Math.round(
        document.querySelector("[data-sonner-toast]").getBoundingClientRect()
          .top,
      ),
      words: Math.round(
        [...document.querySelectorAll("[data-testid=annotated-markdown] p")]
          .at(-1)
          .getBoundingClientRect().bottom,
      ),
    }));
    return { ok: saw.words > 0 && saw.words <= saw.toast, saw };
  },
  faults: {
    "off-its-room-too": {
      css: "[data-testid=newer-version-room]{width:100%!important}",
    },
  },
});

/**
 * What the focus is in once a save has been refused, and what that field says
 * of itself (T-1180). The button that sent it was disabled meanwhile, and a
 * dialog that closes hands the focus back by itself: neither may have it.
 */
const TOO_LONG = "x".repeat(301);
const REFUSED = {
  "card-title": {
    path: (at) => `${HOME}/issues/${at.linked}`,
    presses: [/^edit title$/],
    field: '[aria-label="Title"]',
    types: TOO_LONG,
    send: [/^save title$/],
    says: "<=300 characters",
  },
  // Nothing in this form takes the focus while it is sent (`inert`).
  "new-card-title": {
    path: () => `${HOME}/issues/new`,
    field: "#new-issue-title",
    types: TOO_LONG,
    send: [/^Create issue$/],
    says: "<=300 characters",
  },
  "new-label": {
    path: () => `${HOME}/settings/labels`,
    presses: [/^New label$/],
    types: "taken",
    send: [/^Create$/],
    says: 'label "taken" already exists',
  },
  "new-agent": {
    path: () => "/settings/agents",
    presses: [/^New agent$/],
    types: "bot-one",
    send: [/^Create agent$/],
    says: 'login "bot-one" is already taken',
  },
  "taken-over-slug": {
    path: () => `${HOME}/settings`,
    field: '[aria-label="Slug"]',
    types: "once-here",
    // Somebody else has it by the time it is asked for.
    before: () => {
      const real = window.fetch;
      window.fetch = async (input, init) => {
        const body = String(init?.body ?? "");
        if (!body.includes('"reclaim":true')) return real(input, init);
        return Response.json(
          { error: { code: "conflict", message: "taken meanwhile" } },
          { status: 409 },
        );
      };
    },
    send: [/^Rename$/, /^Take it over$/],
    says: "taken meanwhile",
  },
};
for (const [name, how] of Object.entries(REFUSED)) {
  for (const by of ["key", "mouse"]) {
    CASES.push({
      name: `refused-${name}-by-${by}`,
      path: how.path,
      viewport: DESK,
      ready: "main button, form input",
      run: async (page) => {
        await sleep(900);
        if (how.before) await evaluate(page, how.before);
        for (const step of how.presses ?? []) {
          await pressOn(page, step, by);
          await sleep(600);
        }
        await evaluate(
          page,
          (field) =>
            document
              .querySelector(field ?? "[role=dialog] input, form input")
              .focus(),
          how.field ?? null,
        );
        await evaluate(page, () => document.execCommand("selectAll"));
        await page.send("Input.insertText", { text: how.types });
        for (const step of how.send) {
          await pressOn(page, step, by);
          await sleep(900);
        }
        const saw = await evaluate(page, () => {
          const el = document.activeElement;
          const by = el.getAttribute("aria-describedby") ?? "";
          return {
            on: `${el.tagName} ${el.value ?? ""}`,
            invalid: el.getAttribute("aria-invalid"),
            says: by
              .split(" ")
              .map((id) => document.getElementById(id)?.textContent ?? "")
              .join(" "),
            toasts: document.querySelectorAll("[data-sonner-toast]").length,
          };
        });
        return {
          ok:
            saw.on === `INPUT ${how.types}` &&
            saw.invalid === "true" &&
            saw.says.includes(how.says) &&
            saw.toasts === 0,
          saw,
        };
      },
      faults:
        by === "key"
          ? {
              // Asked for by a script, the focus never comes to a field.
              "nobody-goes-there": {
                script: `{
                  const real = HTMLElement.prototype.focus;
                  HTMLElement.prototype.focus = function (how) {
                    if (this.getAttribute("aria-invalid") === "true") return;
                    real.call(this, how);
                  };
                }`,
              },
            }
          : {},
    });
  }
}

// A review whose summary is refused, in a dialog whose middle scrolls: the
// words are under the summary, in sight, and the focus is back in it (T-1204).
CASES.push({
  name: "refused-review",
  path: (at) => `${HOME}/issues/${at.spec}/spec?v=2&file=design.md`,
  viewport: PHONE,
  ready: "[data-testid=annotated-markdown]",
  run: async (page) => {
    await sleep(900);
    await pressOn(page, /^Finish review/, "mouse");
    await until(
      page,
      () => document.querySelector("[role=dialog] .cm-content") !== null,
      "the summary's editor",
    );
    await sleep(400);
    await evaluate(page, () =>
      document.querySelector("[role=dialog] .cm-content").focus(),
    );
    await page.send("Input.insertText", {
      text: "A long story. ".repeat(4700),
    });
    await sleep(400);
    await pressOn(page, /^Comment$/, "mouse");
    await until(
      page,
      () => document.querySelector("[role=dialog] [role=alert]") !== null,
      "what the server said",
    );
    await sleep(600);
    const saw = await evaluate(page, () => {
      const line = document.querySelector("[role=dialog] [role=alert]");
      const { left, top, height } = line.getBoundingClientRect();
      return {
        says: line.textContent,
        seen: line.contains(
          document.elementFromPoint(left + 8, top + height / 2),
        ),
        on: document.activeElement.ariaLabel,
        toasts: document.querySelectorAll("[data-sonner-toast]").length,
      };
    });
    return {
      ok:
        saw.says.includes("<=65536 characters") &&
        saw.seen &&
        saw.on === "Review summary" &&
        saw.toasts === 0,
      saw,
    };
  },
  faults: {
    "nobody-goes-there": {
      script: `{
        const real = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function (how) {
          if (document.querySelector("[role=dialog] [role=alert]")) return;
          real.call(this, how);
        };
      }`,
    },
    "under-the-buttons": {
      css: "[role=dialog] [role=alert]{position:relative;top:4rem;z-index:-1}",
    },
  },
});

/** A comment in the box of a phone's card, sent, and the page reloaded on it. */
async function sendAndReload(page, { file = false, text, says }) {
  // Asked about or not, as on iOS, which goes without asking.
  page.on("Page.javascriptDialogOpening", () => {
    void page.send("Page.handleJavaScriptDialog", { accept: true });
  });
  await evaluate(page, () =>
    document.querySelector("[data-composer-opener]").click(),
  );
  await until(
    page,
    () => document.activeElement.ariaLabel === "Write a comment",
    "the box",
  );
  await page.send("Input.insertText", { text });
  if (file) {
    await evaluate(page, () => {
      const files = new DataTransfer();
      files.items.add(new File(["words"], "notes.txt", { type: "text/plain" }));
      const input = document.querySelector(".todou-issue-dock [type=file]");
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  await sleep(300);
  await evaluate(page, () =>
    document.querySelector(".todou-issue-dock [type=submit]").click(),
  );
  const look = () => {
    const dock = document.querySelector(".todou-issue-dock");
    const line = dock?.querySelector("[role=alert]");
    if (!line) return null;
    const { left, top, height } = line.getBoundingClientRect();
    return {
      says: line.textContent,
      seen: line.contains(
        document.elementFromPoint(left + 8, top + height / 2),
      ),
      // The part of a long one that is drawn.
      holds: dock.querySelector(".cm-content").innerText.slice(0, 40),
      files: dock.querySelectorAll(".todou-staged-file").length,
    };
  };
  await until(page, look, "what became of it");
  await sleep(300);
  const sent = await evaluate(page, look);
  await page.send("Page.reload");
  await sleep(500);
  await until(
    page,
    () => document.querySelector(".todou-issue-dock .cm-content") !== null,
    "the page again",
  );
  await sleep(900);
  const again = await evaluate(page, look);
  return {
    ok: [sent, again].every(
      (at) =>
        at?.says.includes(says) &&
        at.seen &&
        at.holds.includes(text.slice(2, 14)) &&
        at.files === (file ? 1 : 0),
    ),
    saw: { sent, again },
  };
}

// Refused or cut off, a comment is in its box with why, and so it is after a
// reload, which is done by a pull of the page on a phone (T-1231, T-1238).
CASES.push(
  {
    name: "refused-comment",
    path: (at) => `${HOME}/issues/${at.linked}`,
    viewport: PHONE,
    ready: "[data-composer-opener]",
    run: (page) =>
      sendAndReload(page, {
        text: "A long story. ".repeat(4700),
        says: "<=65536 characters",
      }),
    faults: {
      "kept-nowhere": {
        script: `{
          const real = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith("todou:draft:")) throw new Error("refused");
            real.call(this, key, value);
          };
        }`,
      },
    },
  },
  {
    name: "refused-comment-with-a-file",
    path: (at) => `${HOME}/issues/${at.linked}`,
    viewport: PHONE,
    ready: "[data-composer-opener]",
    run: async (page) => {
      await page.send("Network.setBlockedURLs", {
        urls: ["*/api/*/attachments*", "*/api/*/direct-uploads*"],
      });
      return await sendAndReload(page, {
        file: true,
        text: "What it says is in here",
        says: "Couldn't upload the files.",
      });
    },
    faults: {
      "no-place-for-files": {
        script:
          "Object.defineProperty(window, 'indexedDB', { value: undefined })",
      },
    },
  },
);

/** A title typed that the server refuses, and pressed Save on. */
async function sendTitle(page, before) {
  await sleep(900);
  await pressOn(page, /^edit title$/, "mouse");
  await until(
    page,
    () => document.activeElement.ariaLabel === "Title",
    "the title's field",
  );
  await page.send("Input.insertText", { text: TOO_LONG });
  await sleep(300);
  await evaluate(page, before);
  await pressOn(page, /^save title$/, "mouse");
}
/** Runs in the page: what is said of the title, and whether it can be read. */
function titleSays() {
  const field = document.querySelector('[aria-label="Title"]');
  const line = document.getElementById(field.getAttribute("aria-describedby"));
  const bubble = line?.closest(".todou-issue-title-refused");
  if (!bubble) return { says: null, seen: false };
  const box = line.getBoundingClientRect();
  const seen = [box.left + 4, box.left + box.width / 2, box.right - 4].every(
    (x) =>
      bubble.contains(document.elementFromPoint(x, box.top + box.height / 2)),
  );
  return {
    says: line.textContent,
    seen,
    opacity: +getComputedStyle(bubble).opacity,
  };
}
for (const [width, viewport] of Object.entries({ desk: DESK, narrow: NARROW }))
  CASES.push({
    name: `refused-title-moves-nothing-${width}`,
    path: (at) => `${HOME}/issues/${at.linked}`,
    viewport,
    touch: width === "narrow",
    ready: '[aria-label="edit title"]',
    run: async (page) => {
      await sendTitle(page, () => {
        const form = document.querySelector(".todou-issue-title-form");
        window.__stood = [...document.querySelectorAll("main *")]
          .filter((el) => !form.contains(el) || el.matches("input,button"))
          .map((el) => [el, JSON.stringify(el.getBoundingClientRect())]);
      });
      await sleep(900);
      const moved = await evaluate(page, () =>
        window.__stood
          .filter(
            ([el, at]) => JSON.stringify(el.getBoundingClientRect()) !== at,
          )
          .map(([el]) => `${el.tagName}.${el.classList[0]}`),
      );
      const said = await evaluate(page, titleSays);
      return {
        ok: moved.length === 0 && said.seen,
        saw: { moved: moved.length, first: moved[0], ...said },
      };
    },
    faults: {
      "in-the-flow": {
        css: ".todou-issue-title-form{flex-wrap:wrap}.todou-issue-title-refused{position:static!important;flex-basis:100%}",
      },
      "under-the-page": {
        css: ".todou-issue-title-refused{z-index:-1!important}",
      },
    },
  });
CASES.push({
  name: "refused-title-out-of-sight",
  path: (at) => `${HOME}/issues/${at.long}`,
  viewport: DESK,
  ready: '[aria-label="edit title"]',
  run: async (page) => {
    await sendTitle(page, () => {
      const real = window.fetch;
      window.fetch = async (input, init) => {
        if (init?.method === "PATCH")
          await new Promise((go) => setTimeout(go, 1500));
        return real(input, init);
      };
    });
    await evaluate(page, () =>
      window.scrollTo({ top: 1200, behavior: "instant" }),
    );
    await sleep(3000);
    const saw = await evaluate(page, () => ({
      y: Math.round(scrollY),
      toast: document.querySelector("[data-sonner-toast]")?.innerText ?? null,
      marked: document.querySelector('[aria-label="Title"]').ariaInvalid,
    }));
    return {
      ok:
        saw.y === 1200 &&
        saw.marked === "true" &&
        String(saw.toast).startsWith("Couldn't save the title"),
      saw,
    };
  },
  faults: {
    // Taken for something in view, it has the focus, and no toast.
    "nobody-looks": {
      script: `{
        let sent = false;
        addEventListener("submit", () => { sent = true; }, true);
        const real = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function () {
          return sent && this.closest(".todou-issue-title-form")
            ? new DOMRect()
            : real.call(this);
        };
      }`,
    },
  },
});
CASES.push({
  name: "refused-title-steps-aside",
  path: (at) => `${HOME}/issues/${at.linked}`,
  viewport: NARROW,
  touch: true,
  ready: '[aria-label="edit title"]',
  run: async (page) => {
    await sendTitle(page, () => {});
    await sleep(900);
    const goTo = async (selector) => {
      const hit = await evaluate(
        page,
        async (selector) => {
          const el = document.querySelector(selector);
          el.focus({ preventScroll: true });
          await new Promise((go) => setTimeout(go, 100));
          const box = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ),
          );
        },
        selector,
      );
      const { opacity } = await evaluate(page, titleSays);
      return { hit, opacity };
    };
    const under = await goTo("[data-testid=issue-title-controls] button");
    const back = await goTo('[aria-label="Title"]');
    return {
      ok: under.hit && under.opacity === 0 && back.opacity === 1,
      saw: { under, back },
    };
  },
  faults: {
    "stays-put": {
      css: ".todou-issue-title-refused{opacity:1!important;pointer-events:auto!important}",
    },
  },
});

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
  const issue = async (title, body = "") =>
    (await call("POST", `/projects/${SLUG}/issues`, { title, body })).number;
  const paragraphs = Array.from(
    { length: 60 },
    (_, i) => `Paragraph ${i + 1} of a long body.`,
  ).join("\n\n");
  const long = await issue("A long card", `# Its first part\n\n${paragraphs}`);
  const spec = await issue("A card with a spec");
  const push = (body, message, number = spec) =>
    call("POST", `/projects/${SLUG}/issues/${number}/spec/push`, {
      message,
      files: [{ path: "design.md", body }],
    });
  const lines = (word) =>
    `# Design\n\n${Array.from({ length: 40 }, (_, i) => `Line ${i + 1}, ${i % 4 === 0 ? word : "the same"}, with words enough to push its link over to the right, to where the toast stands: [link ${i + 1}](https://example.com/${i}).`).join("\n\n")}\n`;
  await push(lines("old"), "The first round.");
  await push(lines("new"), "The second round.");
  const drawn = await issue("A card with one long design");
  await push(lines("only"), "The only round.", drawn);
  const noted = await issue("A card with a comment on its spec");
  await call("POST", `/projects/${SLUG}/issues/${noted}/spec/push`, {
    files: [{ path: "design.md", body: "# Design\n\nWhat it says.\n" }],
  });
  await call("POST", `/projects/${SLUG}/issues/${noted}/spec/reviews`, {
    version: 1,
    verdict: "comment",
    comments: [
      {
        anchor: { version: 1, path: "design.md", line_start: 3, line_end: 3 },
        body: "Which one?",
      },
    ],
  });
  await call("PATCH", `/projects/${SLUG}/issues/${noted}/metadata`, {
    entries: [{ namespace: "demo", key: "one", value: "two" }],
  });
  // Its text opens with a link, which is not what an editor goes back to.
  const text = "[a link](https://example.com) and some words.";
  const linked = await issue("A card to edit", text);
  await call("POST", `/projects/${SLUG}/issues/${linked}/comments`, {
    body: text,
  });
  for (let i = 1; i <= 5; i++) {
    const number = await issue(`Trashed ${i}`);
    await call("DELETE", `/projects/${SLUG}/issues/${number}`);
  }
  const answered = await issue("A card with an answer", paragraphs);
  const acted = await issue("A card somebody looks into", paragraphs);
  const told = await issue("A card with a long answer", paragraphs);
  const ids = [];
  for (const [number, comment] of [
    [answered, { body: "The answer is here." }],
    [answered, { body: paragraphs }],
    [told, { body: `The answer is this.${"\n\nAnd more of it.".repeat(5)}` }],
    [told, { body: paragraphs }],
    [acted, { body: "looks for the answer", kind: "action" }],
  ])
    ids.push(
      (
        await call(
          "POST",
          `/projects/${SLUG}/issues/${number}/comments`,
          comment,
        )
      ).id,
    );
  const bare = await issue("A card with nothing on it");
  for (let i = 1; i <= 8; i++) await issue(`A card to name, ${i}`);
  await call("POST", `/projects/${SLUG}/labels`, { name: "taken" });
  await call("POST", "/agents", { login: "bot-one", display_name: "Bot One" });
  await call("POST", "/projects", { slug: "once-here", name: "Moved on" });
  await call("PATCH", "/projects/once-here", { slug: "moved-on" });
  const statuses = await call("GET", `/projects/${SLUG}/statuses`);
  await call("PATCH", `/projects/${SLUG}`, {
    block_clear_status_id: statuses.at(-2).id,
  });
  return {
    cookie,
    at: {
      long,
      spec,
      drawn,
      linked,
      noted,
      answered,
      acted,
      told,
      // Shows its buttons to a finger as well, being what the address names.
      named: `${told}#comment-${ids[2]}`,
      bare,
    },
  };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 1, ...test.viewport },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        test.script,
        fault?.script,
        fault?.css &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (test.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    // A fault asks for the glide back the way a page that never asks has it.
    await page.send("Emulation.setEmulatedMedia", {
      features: [
        {
          name: "prefers-reduced-motion",
          value:
            test.reduced && fault?.motion !== true ? "reduce" : "no-preference",
        },
      ],
    });
    try {
      if (fault?.module) await rewriteModules(page, [fault]);
      await page.navigate(`${stack.webUrl}${test.path(fixture.at)}`);
      await until(
        page,
        (q) => document.querySelector(q) !== null,
        test.ready,
        test.ready,
      );
      if (fault?.module && !fault.applied)
        throw new Error("the fault was not injected");
      await sleep(400);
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
      `node scripts/keyboard-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "keyboard-smoke-",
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
    const turn = async (left) => {
      for (let run = left.shift(); run; run = left.shift()) {
        const picture = args.keep
          ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
          : undefined;
        const { test, fault } = run;
        // One case that never gets where it measures costs the others nothing.
        const { ok, saw } = await once(
          browser,
          stack,
          fixture,
          test,
          fault,
          picture,
        ).catch((error) => ({ ok: null, saw: String(error) }));
        if (ok === null) exitCode = 2;
        else if (ok !== run.wanted) exitCode ||= 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok === null ? "not measured" : ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
        );
      }
    };
    const [first] = runs;
    await once(browser, stack, fixture, first.test, first.fault).catch(
      () => {},
    );
    const together = runs.filter(({ test }) => !test.alone);
    await Promise.all([1, 2, 3, 4].map(() => turn(together)));
    await turn(runs.filter(({ test }) => test.alone));
  } catch (error) {
    exitCode = 2;
    console.error(`keyboard-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`keyboard-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
