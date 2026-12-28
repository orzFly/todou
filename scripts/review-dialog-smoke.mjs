#!/usr/bin/env node
/**
 * What only a real browser can say about ending a review of a spec (T-1191):
 * on a phone Approve has a line of its own over the other two, and with an
 * on-screen keyboard up the dialog stands in what is left of the window, its
 * buttons in sight and the summary being written with them. From `sm` up the
 * four stand in one row, as they did.
 *
 * The keyboard is the visual viewport saying what one would have it say: no
 * headless browser raises one. How high it is was measured on an iPhone
 * simulator (T-585).
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/review-dialog-smoke.mjs [--only <regex>] [--keep] [--help]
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

const SLUG = "review";
const phone = (width) => ({
  width,
  height: 714,
  deviceScaleFactor: 2,
  mobile: true,
});
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };
/** What the keyboard leaves of the 714px. */
const LEFT = 377;

/** Until `fn` holds in the page, or an error saying what never came. */
async function until(page, fn, what) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn)) return;
  throw new Error(`never saw ${what}`);
}

async function open(page) {
  await until(
    page,
    () =>
      [...document.querySelectorAll("button")].some((one) =>
        one.innerText.trim().startsWith("Finish review"),
      ),
    "Finish review",
  );
  await evaluate(page, () =>
    [...document.querySelectorAll("button")]
      .find((one) => one.innerText.trim().startsWith("Finish review"))
      .click(),
  );
  await until(
    page,
    () => document.querySelector('[role="dialog"] .cm-content') !== null,
    "the summary's box",
  );
  await sleep(200);
}

/** Writes in the summary, and only then brings the keyboard up. */
async function write(page, { from = 0 } = {}) {
  await evaluate(page, () =>
    document
      .querySelector('[role="dialog"] .cm-content')
      .focus({ preventScroll: true }),
  );
  await page.send("Input.insertText", { text: "The order is right." });
  await evaluate(
    page,
    (top, height) => {
      for (const [name, value] of Object.entries({ offsetTop: top, height }))
        Object.defineProperty(visualViewport, name, {
          configurable: true,
          get: () => value,
        });
      visualViewport.dispatchEvent(new Event("resize"));
    },
    from,
    LEFT,
  );
  await sleep(200);
}

/** The dialog, its buttons in the order they are seen, and the summary's box. */
const look = (page) =>
  evaluate(page, () => {
    const box = (el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const dialog = document.querySelector('[role="dialog"]');
    const buttons = [...dialog.querySelectorAll("button")]
      .filter((one) => one.innerText.trim() !== "" && one.checkVisibility())
      .map((one) => {
        const at = box(one);
        const over = document.elementFromPoint(
          (at.left + at.right) / 2,
          (at.top + at.bottom) / 2,
        );
        return {
          ...at,
          name: one.innerText.trim(),
          fits: one.scrollWidth <= one.clientWidth,
          enabled: !one.disabled,
          // One that is disabled lets the pointer through to its row.
          seen: one.contains(over) || over === one.parentElement,
        };
      })
      .sort((a, b) => a.top - b.top || a.left - b.left);
    const line = dialog.querySelector(".cm-line:last-child");
    const at = box(line);
    const over = document.elementFromPoint(at.left + 4, at.bottom - 4);
    return {
      dialog: box(dialog),
      buttons,
      line: { ...at, seen: over !== null && line.contains(over) },
    };
  });

const brief = ({ dialog, buttons, line }) => ({
  dialog: [dialog.top, dialog.bottom].map(Math.round),
  buttons: buttons.map(
    ({ name, left, top, right, bottom, seen }) =>
      `${name} ${[left, top, right, bottom].map(Math.round)}${seen ? "" : " unseen"}`,
  ),
  line: [Math.round(line.top), Math.round(line.bottom), line.seen],
});

const inTwoLines = ({ buttons: [approve, comment, changes, ...more] }) =>
  more.length === 0 &&
  approve.name === "Approve" &&
  comment.name === "Comment" &&
  changes.name === "Request changes" &&
  comment.top === changes.top &&
  comment.top - approve.bottom >= 12 &&
  changes.left - comment.right >= 12 &&
  Math.abs(approve.left - comment.left) < 1 &&
  Math.abs(approve.right - changes.right) < 1 &&
  [approve, comment, changes].every(({ fits, seen }) => fits && seen);

/** In the middle of the strip that starts at `from`, and all of it reachable. */
const clear = ({ dialog, buttons, line }, from = 0) =>
  dialog.top >= from + 15 &&
  dialog.bottom <= from + LEFT - 15 &&
  Math.abs(dialog.top - from - (from + LEFT - dialog.bottom)) <= 1 &&
  buttons.length === 3 &&
  buttons.every(({ seen }) => seen) &&
  line.seen;

const UNFOLLOWED = {
  css: '[role="dialog"]{top:50%!important;max-height:calc(100dvh - 2rem)!important}',
};

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  ...[390, 320].map((width) => ({
    name: `approve-has-a-line-${width}`,
    viewport: phone(width),
    run: async (page) => {
      const saw = await look(page);
      // Changes may be asked for without a word (T-1191); a comment may not
      // be sent without one.
      const enabled = saw.buttons.map((one) => one.enabled).join();
      return {
        ok: inTwoLines(saw) && enabled === "true,false,true",
        saw: { ...brief(saw), enabled },
      };
    },
    faults: {
      "in-one-row": {
        css: ".todou-review-submit-actions{display:flex!important}",
      },
    },
  })),
  {
    name: "clear-of-the-keyboard",
    viewport: phone(390),
    run: async (page) => {
      await write(page);
      const saw = await look(page);
      return { ok: inTwoLines(saw) && clear(saw), saw: brief(saw) };
    },
    faults: { "in-the-middle-of-the-window": UNFOLLOWED },
  },
  {
    name: "clear-of-it-where-the-window-is-panned",
    viewport: phone(390),
    run: async (page) => {
      await write(page, { from: 120 });
      const saw = await look(page);
      return { ok: clear(saw, 120), saw: brief(saw) };
    },
    faults: { "in-the-middle-of-the-window": UNFOLLOWED },
  },
  {
    name: "the-summary-stays-in-sight",
    viewport: phone(390),
    drafts: 8,
    run: async (page) => {
      await write(page);
      const saw = await look(page);
      return { ok: inTwoLines(saw) && clear(saw), saw: brief(saw) };
    },
    faults: {
      "left-under-the-edge": {
        script: "Element.prototype.scrollIntoView = () => {}",
      },
      "all-of-it-scrolls": {
        css: ".todou-review-submit-body{overflow:visible!important;flex-shrink:0!important}",
      },
    },
  },
  {
    name: "one-row-from-sm-up",
    viewport: DESKTOP,
    run: async (page) => {
      const saw = await look(page);
      const { buttons } = saw;
      return {
        ok:
          buttons.map(({ name }) => name).join() ===
            "Cancel,Comment,Request changes,Approve" &&
          buttons.every(
            ({ bottom }, i) => i === 0 || bottom === buttons[1].bottom,
          ) &&
          buttons.every(
            ({ left }, i) => i === 0 || left - buttons[i - 1].right === 8,
          ),
        saw: brief(saw),
      };
    },
    faults: {
      "in-two-lines": {
        css: ".todou-review-submit-actions{display:grid!important}",
      },
    },
  },
];

async function seed(stack) {
  let cookie = "";
  let token = null;
  const call = async (method, path, body) => {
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
  await call("POST", "/auth/login");
  await call("POST", "/projects", {
    slug: SLUG,
    name: "Review",
    description: "",
  });
  const { number } = await call("POST", `/projects/${SLUG}/issues`, {
    title: "A card with a spec",
    body: "",
  });
  // By an agent: nobody gives a verdict on a version they pushed themselves.
  const login = "claude-agent";
  const agent = await call("POST", "/agents", { login, display_name: login });
  await call("POST", `/projects/${SLUG}/members`, { login, role: "writer" });
  ({ token } = await call("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  }));
  await call("POST", `/projects/${SLUG}/issues/${number}/spec/push`, {
    files: [{ path: "design.md", body: "# Design\n\nWhat it says.\n" }],
  });
  return { cookie, number, path: `/projects/${SLUG}/issues/${number}/spec` };
}

const staged = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: `d${i}`,
    anchor: { path: "design.md", version: 1, line_start: 3, line_end: 3 },
    quote: "What it says.",
    body: `Say it another way (${i + 1})`,
  }));

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: test.viewport,
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        `localStorage.setItem("todou-spec-review:${SLUG}:${fixture.number}", ${JSON.stringify(JSON.stringify(staged(test.drafts ?? 0)))})`,
        ...(fault?.script ? [fault.script] : []),
        ...(fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    if (test.viewport.mobile)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${fixture.path}`);
      await open(page);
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
      `node scripts/review-dialog-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "review-dialog-smoke-",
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
    console.error(`review-dialog-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`review-dialog-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
