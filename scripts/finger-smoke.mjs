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
 *
 * Every case runs once as the page is, and once more for its fault, which has
 * to turn it red. Chromium's own touch, not iOS's.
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

async function tap(page, { x, y }) {
  await touch(page, "touchStart", { x, y });
  await touch(page, "touchEnd");
}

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

/** Taps a mark in the inbox row of the card, and says what came of it. */
const reaches = (mark) => async (page, cards) => {
  await page.navigate(cards.web);
  const { number, find, came } = MARKS[mark](cards);
  const row = `.todou-issue-row:has(a.todou-issue-row-title[href*="/${cards.slug}/issues/${number}"])`;
  const at = await still(page, `${row} ${find}`);
  // A card asked something opens on its question by its title as well.
  const mine = await evaluate(
    page,
    ({ x, y }, mark) => document.elementFromPoint(x, y)?.closest(mark) !== null,
    at,
    find,
  );
  await tap(page, at);
  const saw = await evaluate(
    page,
    async (row) => {
      for (const end = performance.now() + 4000; performance.now() < end; ) {
        const now = `${location.pathname}${location.hash}`;
        const unread = document.querySelector(
          `${row} .todou-mark-read-button:not([aria-hidden])`,
        );
        if (now !== "/" || unread === null) return { now, unread: false };
        await new Promise((done) => setTimeout(done, 50));
      }
      return { now: location.pathname, unread: true };
    },
    row,
  );
  return { ok: mine && came(saw), saw: { ...saw, mine } };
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

const list = (slug) => `/projects/${slug}`;
const board = (slug) => `/projects/${slug}/board`;
const search = (slug) => `/projects/${slug}/search?q=potatoes`;
const LOOKS = ["default", "luna-desk"];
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
    run: reaches(mark),
    fault: { css: UNDER },
  })),
  {
    name: `holds-the-page-${look}`,
    look,
    run: holds,
    fault: { css: ".todou-search-bar{margin-inline:-20px!important}" },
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
  const project = async (slug) => {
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
    return { slug, web: stack.webUrl, pushed, asked };
  };
  return { project, cookie: () => cookie };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, account, test, fault, slug, picture) {
  const cards = await account.project(slug);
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
    // Each has a project of its own and a window of its own.
    const left = [...runs.entries()];
    const work = async () => {
      for (let next = left.shift(); next; next = left.shift()) {
        const [i, run] = next;
        const { ok, saw } = await once(
          browser,
          stack,
          account,
          run.test,
          run.fault,
          `run-${i}`,
          args.keep
            ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
            : undefined,
        );
        if (ok !== run.wanted) exitCode = 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok ? "holds" : "red"} ${JSON.stringify(saw).slice(0, 300)}`,
        );
      }
    };
    await Promise.all(Array.from({ length: 4 }, work));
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
