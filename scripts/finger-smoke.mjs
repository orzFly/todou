#!/usr/bin/env node
/**
 * What a finger does on a phone, in the default look and in Luna Desk, where
 * nobody at a desk would see it go wrong:
 *
 * - it leaves nothing lit behind it (T-1241). A phone goes on matching
 *   `:hover` on what was last touched, which is forced here on a row of the
 *   list, a card of the board and a hit of the search: each looks as at rest.
 * - it reaches the marks of an inbox row (T-1242): the count marks the card
 *   read, the spec's opens the review and the question's opens the question.
 * - it does not slide the page sideways (T-1259), pushed across a search.
 * - it sends an iPhone's keyboard away with the ✓ over its keys, and the page
 *   behind the box is where it was, with pinyin still open in it too (T-1291).
 * - it folds the phone open and shut in the middle of a long card, and the
 *   reader is still at the line they were at (T-1243), or at the end. Also
 *   where the browser scrolls by itself afterwards, as Safari does.
 *
 * Every case runs once as the page is, and once more for its fault, which has
 * to turn it red. Chromium's own touch, not iOS's: what Safari does with a word
 * left open is played back from what was logged on iOS 26.4 and 27.3 (UI-769).
 *
 * Usage: node scripts/finger-smoke.mjs [--only <regex>] [--keep] [--help]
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

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };

const touch = (page, type, ...touchPoints) =>
  page.send("Input.dispatchTouchEvent", { type, touchPoints });

/** Both at once: waited for in between, a slow page makes a long press of it. */
const tap = (page, { x, y }) =>
  Promise.all([touch(page, "touchStart", { x, y }), touch(page, "touchEnd")]);

/** The part once it has stood still for a while, its middle and its box. */
async function still(page, selector) {
  let before = null;
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(120)) {
    const now = await evaluate(
      page,
      (selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box && box.width > 0
          ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          : null;
      },
      selector,
    ).catch(() => null);
    if (now !== null && now.x === before?.x && now.y === before.y) return now;
    before = now;
  }
  throw new Error(
    `${selector} never stood still on ${await evaluate(page, () => `${location.pathname}: ${document.body.innerText.slice(0, 400)}`)}`,
  );
}

/** How a part and all that is in it are drawn. */
const drawn = (page, selector) =>
  evaluate(
    page,
    (selector) => {
      const part = document.querySelector(selector);
      return [part, ...part.querySelectorAll("*")].map((el) => {
        const s = getComputedStyle(el);
        return [
          el.className.baseVal ?? el.className,
          s.color,
          s.backgroundColor,
          s.backgroundImage,
          s.borderColor,
          s.boxShadow,
          s.textDecorationLine,
          s.opacity,
        ].join(" | ");
      });
    },
    selector,
  );

/** Runs `during` with the browser taking the finger to be on `selector` still. */
async function leaveOn(page, selector, during) {
  await page.send("DOM.enable");
  await page.send("CSS.enable");
  let nodeId;
  const force = (forcedPseudoClasses) =>
    page.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses });
  for (let tries = 1; ; tries++) {
    try {
      const { root } = await page.send("DOM.getDocument");
      ({ nodeId } = await page.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector,
      }));
      await force(["hover"]);
      break;
    } catch (error) {
      // The list it is in was drawn anew between the two.
      if (tries === 20) throw error;
      await sleep(150);
    }
  }
  await sleep(300);
  try {
    return await during();
  } finally {
    await force([]).catch(() => {});
  }
}

const letsGo =
  (path, selector) =>
  async (page, { slug, web }, fault) => {
    await page.navigate(`${web}${path(slug)}`);
    await still(page, selector);
    // Every sheet as it was written before `(hover: hover)` was asked for.
    if (fault)
      await evaluate(page, () => {
        const walk = (rules) => {
          for (const rule of rules) {
            if (/\(hover: hover\)/.test(rule.media?.mediaText ?? ""))
              rule.media.mediaText = "all";
            if (rule.cssRules) walk(rule.cssRules);
          }
        };
        for (const sheet of document.styleSheets) walk(sheet.cssRules);
      });
    await sleep(300);
    const rest = await drawn(page, selector);
    const after = await leaveOn(page, selector, () => drawn(page, selector));
    const lit = after.filter((line, i) => line !== rest[i]);
    return { ok: rest.length > 3 && lit.length === 0, saw: lit.slice(0, 2) };
  };

/**
 * Puts a finger on the middle of `mark` in the inbox, and says whether it was
 * the mark that felt it. One that something else lies over is not tried again;
 * one that moved away before the finger was down is.
 */
async function tapMark(page, web, mark) {
  for (let tries = 1; ; tries++) {
    await page.navigate(web);
    await still(page, mark);
    // There are more rows than the first screen has.
    await evaluate(
      page,
      (mark) =>
        document
          .querySelector(mark)
          ?.scrollIntoView({ block: "center", behavior: "instant" }),
      mark,
    );
    const at = await still(page, mark);
    const free = await evaluate(
      page,
      ({ x, y }, mark) => {
        window.felt = null;
        addEventListener(
          "touchstart",
          (e) => {
            window.felt = e.target.closest(mark) !== null;
          },
          { capture: true, once: true },
        );
        return document.elementFromPoint(x, y)?.closest(mark) != null;
      },
      at,
      mark,
    );
    await tap(page, at);
    if (!free) return false;
    if (await evaluate(page, () => window.felt)) return true;
    if (tries === 5) throw new Error(`${mark} keeps moving away`);
  }
}

/** Taps a mark in the inbox row of the card, and says what came of it. */
const reaches = (mark) => async (page, cards) => {
  const { number, find, came } = MARKS[mark](cards);
  const row = `.todou-issue-row:has(a.todou-issue-row-title[href*="/${cards.slug}/issues/${number}"])`;
  const felt = await tapMark(page, cards.web, `${row} ${find}`);
  let saw;
  // Until it has come to something, whatever that is.
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(60)) {
    saw = await evaluate(
      page,
      (row) => ({
        now: `${location.pathname}${location.hash}`,
        unread:
          document.querySelector(
            `${row} .todou-mark-read-button:not([aria-hidden])`,
          ) !== null,
      }),
      row,
    );
    if (saw.now !== "/" || !saw.unread) break;
  }
  return { ok: felt && came(saw), saw: { ...saw, felt } };
};

const MARKS = {
  count: ({ asked }) => ({
    number: asked,
    find: ".todou-mark-read-button",
    came: ({ now, unread }) => now === "/" && !unread,
  }),
  spec: ({ slug, pushed }) => ({
    number: pushed,
    find: 'a[href*="/spec"]',
    came: ({ now }) => now === `/projects/${slug}/issues/${pushed}/spec`,
  }),
  question: ({ slug, asked }) => ({
    number: asked,
    find: '.todou-issue-row-cluster a[href*="#"]',
    came: ({ now }) => now.startsWith(`/projects/${slug}/issues/${asked}#`),
  }),
};

/** Pushes across the page, and reads how far any of it went sideways. */
async function holds(page, { slug, web }) {
  await page.navigate(`${web}/projects/${slug}/search?q=potatoes`);
  await still(page, ".todou-search-group:not([data-loading])");
  const at = (x) => ({ x, y: 600 });
  await touch(page, "touchStart", at(330));
  let far = 0;
  for (let x = 330; x >= 60; x -= 18) {
    await touch(page, "touchMove", at(x));
    await sleep(16);
    far = Math.max(far, await evaluate(page, () => visualViewport.pageLeft));
  }
  await touch(page, "touchEnd");
  // Not `innerWidth`, which grows with what does not fit.
  const over = await evaluate(
    page,
    (width) => document.documentElement.scrollWidth - width,
    PHONE.width,
  );
  return { ok: far === 0 && over <= 0, saw: { far, over } };
}

/** The line under what is pinned: which comment, which paragraph, how far in. */
const reading = (page) =>
  evaluate(page, () => {
    const { scrollPaddingTop } = getComputedStyle(document.documentElement);
    const line = Number.parseFloat(scrollPaddingTop) || 0;
    const all = [
      ...document.querySelectorAll("[data-testid=timeline-scroll] p"),
    ].filter((p) => /^\d+\.\d /.test(p.textContent));
    const p = all.find((one) => one.getBoundingClientRect().bottom > line);
    const box = p?.getBoundingClientRect();
    return {
      at: p?.textContent.split(" ")[0] ?? null,
      in: box
        ? Math.round((Math.max(0, line - box.top) / box.height) * 100) / 100
        : null,
      y: Math.round(scrollY),
      width: innerWidth,
      end: document.documentElement.scrollHeight - innerHeight - scrollY <= 1,
    };
  });

const FOLDED = { ...PHONE, width: 382, height: 850 };
const OPEN = { ...PHONE, width: 790, height: 850 };

/**
 * Reads a long card on `FOLDED`, at `share` of it, and folds it open and shut.
 * `astray`: 0.4 s after each, the window is half as far down, by nobody's hand.
 */
const folds = (share, astray) => async (page, cards) => {
  const fold = async (viewport) => {
    await page.send("Emulation.setDeviceMetricsOverride", viewport);
    await sleep(400);
    if (astray) await evaluate(page, () => window.scrollTo(0, scrollY / 2));
    await sleep(300);
  };
  await fold(FOLDED);
  await page.navigate(
    `${cards.web}/projects/${cards.slug}/issues/${cards.long}`,
  );
  await still(page, "[data-testid=timeline-scroll] [data-unit]:last-child");
  // The reader's own touch, from which on the page is not held at its end.
  await touch(page, "touchStart", { x: 190, y: 420 });
  await touch(page, "touchMove", { x: 190, y: 440 });
  await touch(page, "touchEnd");
  // The comments above the first screen are drawn while the page is idle.
  for (const end = Date.now() + 20_000; ; await sleep(100)) {
    const left = await evaluate(
      page,
      () => document.querySelectorAll("[data-unfilled]").length,
    );
    if (left === 0) break;
    if (Date.now() > end) throw new Error(`${left} units are never drawn`);
  }
  await sleep(500);
  await evaluate(
    page,
    (share) => {
      const { scrollHeight } = document.documentElement;
      window.scrollTo(0, Math.round((scrollHeight - innerHeight) * share));
    },
    share,
  );
  await sleep(500);
  const saw = [await reading(page)];
  for (const viewport of [OPEN, FOLDED, OPEN, FOLDED]) {
    await fold(viewport);
    saw.push(await reading(page));
  }
  const [first] = saw;
  return {
    ok:
      first.at !== null &&
      saw[1].width === OPEN.width &&
      saw.every((one) =>
        share === 1
          ? one.end
          : one.at === first.at && Math.abs(one.in - first.in) < 0.2,
      ) &&
      (share === 1 || Math.abs(saw[4].y - first.y) <= 2),
    saw,
  };
};

/** orz takes the browser for Safari on an iPhone by this. */
const AS_IPHONE = `{
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...asked) =>
    asked[0] === "-webkit-touch-callout" ? asked[1] === "none" : supports(...asked);
}`;
/** Of the window, over an iPhone's keyboard. */
const KEYS_LEAVE = 383;

/** Runs in the page: its keyboard has come, or gone. */
const setKeys = (left) => {
  if (left === null) delete visualViewport.height;
  else
    Object.defineProperty(visualViewport, "height", {
      configurable: true,
      get: () => left,
    });
  visualViewport.dispatchEvent(new Event("resize"));
};

/**
 * Runs in the page: the ✓ over the keys, with the caret in a box that rides
 * them. For a word left open Safari comes back 12ms later, writes it in, and
 * then scrolls the page by as much as the caret was behind the keys as it did,
 * or, up to 123ms later, is behind what `scroll-padding` keeps clear over them
 * (UI-778: 48 on both, 49 by this). The keys are gone after 465ms.
 */
const pressDone = (isOpen) => {
  const field = document.activeElement;
  let bar = field;
  while (!["fixed", "sticky"].includes(getComputedStyle(bar).position))
    bar = bar.parentElement;
  const { focusNode, focusOffset } = getSelection();
  const from = Math.round(scrollY);
  const feet = [];
  const look = () => {
    const foot = Math.round(bar.getBoundingClientRect().bottom);
    if (foot !== feet.at(-1)) feet.push(foot);
    if (left.length === 0) requestAnimationFrame(look);
  };
  const left = [];
  look();
  field.blur();
  if (isOpen)
    setTimeout(() => {
      getSelection().collapse(focusNode, focusOffset);
      // Safari has that give the field the focus; Chromium does not.
      field.focus({ preventScroll: true });
      const behind = (kept) =>
        [...field.querySelectorAll(".cm-line")].at(-1).getBoundingClientRect()
          .bottom -
        visualViewport.height +
        kept;
      const reveal = (top) => {
        if (top > 0) window.scrollBy({ top, behavior: "instant" });
        return top > 0;
      };
      const under = behind(0);
      setTimeout(() => reveal(under), 60);
      field.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      const until = performance.now() + 130;
      const keepClear = () => {
        // A slow page may draw this frame once the box is down.
        if (performance.now() > until) return;
        const { scrollPaddingBottom } = getComputedStyle(
          document.documentElement,
        );
        if (!reveal(behind(Number.parseFloat(scrollPaddingBottom) || 0)))
          requestAnimationFrame(keepClear);
      };
      requestAnimationFrame(keepClear);
    }, 12);
  return new Promise((resolve) => {
    setTimeout(() => {
      delete visualViewport.height;
      visualViewport.dispatchEvent(new Event("resize"));
    }, 465);
    setTimeout(() => {
      left.push(document.activeElement);
      resolve({
        went: Math.round(scrollY) - from,
        feet,
        isLeft: left[0] !== field,
        text: field.innerText.trim(),
      });
    }, 1500);
  });
};

/**
 * Types in a box that `open` brings up in the middle of a long page, and sends
 * the keyboard away: with pinyin no word is picked for yet, with one that is,
 * and with English.
 */
const keysGo =
  ({ path, ready, open, box }) =>
  async (page, cards) => {
    await page.navigate(`${cards.web}${path(cards)}`);
    await still(page, ready);
    await sleep(800);
    // Down, and a little back: the button that opens the box shows on the way up.
    for (const top of [900, 700]) {
      await evaluate(
        page,
        (top) => {
          dispatchEvent(new Event("wheel"));
          window.scrollTo({ top, behavior: "instant" });
        },
        top,
      );
      await sleep(400);
    }
    const saw = {};
    for (const way of ["open", "picked", "plain"]) {
      if (way === "open") await open(page);
      const isIn = () =>
        evaluate(
          page,
          (box) =>
            document.activeElement?.matches(box) === true &&
            document.hasFocus(),
          box,
        );
      for (let tries = 0; !(await isIn()); tries++) {
        if (tries === 8) throw new Error(`${box} never had the focus`);
        await sleep(400);
        if (await isIn()) break;
        await tap(page, await still(page, `${box} .cm-line:last-of-type`));
      }
      await evaluate(page, setKeys, KEYS_LEAVE);
      // By then orz no longer takes the keyboard to be on its way.
      await sleep(1200);
      const compose = (type) =>
        evaluate(
          page,
          (type) =>
            document.activeElement.dispatchEvent(
              new CompositionEvent(type, { bubbles: true }),
            ),
          type,
        );
      if (way !== "plain") await compose("compositionstart");
      await page.send("Input.insertText", { text: "hello" });
      if (way === "picked") await compose("compositionend");
      await sleep(300);
      saw[way] = await evaluate(page, pressDone, way === "open");
      await sleep(300);
    }
    return {
      ok: Object.values(saw).every(
        ({ went, feet, isLeft, text }) =>
          went === 0 && feet.length === 2 && isLeft && text.includes("hello"),
      ),
      saw,
    };
  };
/** Nobody hears that a word is open. */
const UNHEARD =
  'addEventListener("compositionstart",(e)=>e.stopImmediatePropagation(),true);';

const list = (slug) => `/projects/${slug}`;
const board = (slug) => `/projects/${slug}/board`;
const search = (slug) => `/projects/${slug}/search?q=potatoes`;
const LOOKS = ["default", "luna-desk"];
/** Nothing in the page hears that the timeline has another width. */
const DEAF = `{
  const { observe } = ResizeObserver.prototype;
  ResizeObserver.prototype.observe = function (el, ...rest) {
    if (!el.matches?.("[data-testid=timeline-scroll]"))
      observe.call(this, el, ...rest);
  };
}`;
const UNDER =
  ".todou-issue-row-title{position:relative;z-index:1}.todou-issue-row-cluster{z-index:0!important}";

/** `run` says whether the case holds, and what it saw. */
const CASES = LOOKS.flatMap((look) => [
  ...[
    ["row", list, ".todou-issue-row:not([data-loading])"],
    ["card", board, ".orz-board-card"],
    ["hit", search, ".todou-search-group:not([data-loading])"],
  ].map(([what, path, selector]) => ({
    name: `leaves-no-${what}-lit-${look}`,
    look,
    run: letsGo(path, selector),
    fault: {},
  })),
  ...Object.keys(MARKS).map((mark) => ({
    name: `reaches-the-${mark}-${look}`,
    look,
    inbox: true,
    run: reaches(mark),
    fault: { css: UNDER },
  })),
  {
    name: `holds-the-page-${look}`,
    look,
    run: holds,
    fault: { css: ".todou-search-bar{margin-inline:-20px!important}" },
  },
  {
    name: `keys-go-from-a-comment-${look}`,
    look,
    long: true,
    script: AS_IPHONE,
    run: keysGo({
      path: ({ slug, long }) => `/projects/${slug}/issues/${long}`,
      ready: "[data-testid=timeline-scroll] [data-unit]:last-child",
      open: async (page) =>
        tap(page, await still(page, "[data-composer-opener]")),
      box: "[aria-label='Write a comment']",
    }),
    fault: { script: UNHEARD },
  },
  {
    name: `keys-go-from-a-spec-comment-${look}`,
    look,
    long: true,
    script: AS_IPHONE,
    run: keysGo({
      path: ({ slug, written }) =>
        `/projects/${slug}/issues/${written}/spec?v=1&file=design.md`,
      ready: "p[data-loc]",
      // On the file: words that are commented on are brought out from under
      // the bars once those are back (T-1236).
      open: async (page) => {
        const more = await still(page, "button[aria-label='More actions']");
        await tap(page, more);
        await sleep(500);
        await evaluate(page, () => {
          const item = [...document.querySelectorAll("[role^=menuitem]")].find(
            (el) => /^comment file$/i.test(el.innerText.trim()),
          );
          item.id = "comment-file";
        });
        await tap(page, await still(page, "#comment-file"));
      },
      box: "[aria-label='Spec comment']",
    }),
    fault: { script: UNHEARD },
  },
  {
    name: `folds-in-the-middle-${look}`,
    look,
    long: true,
    run: folds(0.55),
    fault: { script: DEAF },
  },
  {
    name: `folds-and-the-browser-scrolls-${look}`,
    look,
    long: true,
    run: folds(0.55, true),
    // As if the reader had their hand on it all the time.
    fault: {
      script: 'setInterval(()=>dispatchEvent(new Event("wheel")),20);',
    },
  },
  {
    name: `folds-at-the-end-${look}`,
    look,
    long: true,
    run: folds(1),
    fault: { script: DEAF },
  },
]);

async function seed(stack) {
  let cookie = "";
  const request = async (method, path, body, token) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token
          ? { authorization: `Bearer ${token}` }
          : cookie
            ? { cookie }
            : {}),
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
  await request("POST", "/auth/login");
  const login = "claude-agent";
  const agent = await request("POST", "/agents", {
    login,
    display_name: login,
  });
  const { token } = await request("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  });
  /** One for each run: what a run reads there is read for good. */
  const project = async (slug, isLong = false) => {
    await request("POST", "/projects", { slug, name: slug, description: "" });
    await request("POST", `/projects/${slug}/members`, {
      login,
      role: "writer",
    });
    const issue = async (title) =>
      (
        await request("POST", `/projects/${slug}/issues`, {
          title,
          body: "",
        })
      ).number;
    const [pushed, asked] = [
      await issue("The potatoes are peeled: who boils the water for them"),
      await issue("Which of the two pans the potatoes are to be boiled in"),
    ];
    // What comes after is news of them.
    await request("PUT", "/me/read", { projects: [slug] });
    const comment = (number, body) =>
      request(
        "POST",
        `/projects/${slug}/issues/${number}/comments`,
        body,
        token,
      );
    await request(
      "POST",
      `/projects/${slug}/issues/${pushed}/spec/push`,
      { files: [{ path: "design.md", body: "# Design\n\nWhat it says.\n" }] },
      token,
    );
    await comment(asked, {
      body: "Something to settle.",
      component: {
        type: "questions",
        questions: [
          {
            question: "Which pan?",
            options: [{ label: "Left" }, { label: "Right" }],
          },
        ],
      },
    });
    // Twice as many paragraphs in one comment as in the next, and each long
    // enough to be folded into other lines when the page gets wider.
    let long;
    let written;
    if (isLong) {
      long = await issue("What was said of the potatoes");
      for (let i = 1; i <= 24; i++)
        await comment(long, {
          body: Array.from(
            { length: 1 + (i % 4) },
            (_, n) =>
              `${i}.${n + 1} ${"They were green, and somebody had to say so before they were peeled. ".repeat(2 + ((i + n) % 5))}`,
          ).join("\n\n"),
        });
      written = await issue("How the potatoes are to be boiled");
      const said = Array.from(
        { length: 30 },
        (_, i) => `${i + 1}: ${"The water is to be cold at first. ".repeat(3)}`,
      );
      await request(
        "POST",
        `/projects/${slug}/issues/${written}/spec/push`,
        {
          files: [
            { path: "design.md", body: `# Design\n\n${said.join("\n\n")}\n` },
          ],
        },
        token,
      );
    }
    return { slug, web: stack.webUrl, pushed, asked, long, written };
  };
  return { project, cookie: () => cookie };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, account, test, fault, cards, picture) {
  const cookie = account.cookie();
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: PHONE,
      cookie: {
        name: cookie.split("=")[0],
        value: cookie.slice(cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ theme: test.look, mode: "light" }))})`,
        ...(test.script ? [test.script] : []),
        ...(fault?.script ? [fault.script] : []),
        ...(fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      const answer = await test.run(page, cards, fault);
      const skin = await evaluate(
        page,
        () => document.documentElement.dataset.skin ?? "default",
      );
      if (skin !== test.look) throw new Error(`${test.name} ran in ${skin}`);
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
      `node scripts/finger-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name }) => `  ${name}`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "finger-smoke-",
      keep: args.keep,
    });
    const account = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const runs = tests.flatMap((test) => [
      { test, name: test.name, wanted: true },
      { test, fault: test.fault, name: `${test.name} / fault`, wanted: false },
    ]);
    // Each has a project of its own and a window of its own, four at a time.
    const all = async (runs, cardsOf) => {
      const left = [...runs];
      const work = async () => {
        for (let run = left.shift(); run; run = left.shift()) {
          const { ok, saw } = await once(
            browser,
            stack,
            account,
            run.test,
            run.fault,
            await cardsOf(run),
            args.keep
              ? resolve(
                  stack.dir,
                  `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`,
                )
              : undefined,
          );
          if (ok !== run.wanted) exitCode = 1;
          console.log(
            `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok ? "holds" : "red"} ${JSON.stringify(saw).slice(0, 300)}`,
          );
        }
      };
      await Promise.all(Array.from({ length: 4 }, work));
    };
    // They have one inbox between them, where a project made meanwhile puts its
    // rows in and moves the one a finger is on its way to. So those that look
    // at it go first, once every project they need is there.
    const inInbox = runs.filter(({ test }) => test.inbox);
    const seeded = new Map();
    for (const run of inInbox)
      seeded.set(run, await account.project(`inbox-${seeded.size}`));
    await all(inInbox, (run) => seeded.get(run));
    let made = 0;
    await all(
      runs.filter(({ test }) => !test.inbox),
      ({ test }) => account.project(`run-${made++}`, test.long),
    );
  } catch (error) {
    exitCode = 2;
    console.error(`finger-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`finger-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
