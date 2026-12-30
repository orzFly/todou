#!/usr/bin/env node
/**
 * What only a real browser can say about reviewing a spec on a phone.
 *
 * Ending the review (T-1191): Approve has a line of its own over the other two,
 * and with an on-screen keyboard up the dialog stands in what is left of the
 * window, its buttons in sight and the summary being written with them. From
 * `sm` up the four stand in one row, as they did. A toast that comes in
 * meanwhile lies on none of the buttons, nor on the line being written
 * (T-1307).
 *
 * Reading the comments on a block (T-1178): they come up from the window's
 * foot, and the block stands over them, wherever it was, the last of the page
 * too; closed, they leave the page no longer than it was.
 *
 * The keyboard is the visual viewport saying what one would have it say: no
 * headless browser raises one. How high it is was measured on an iPhone
 * simulator (T-585).
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it, in a style, a script or one of the app's modules,
 * and has to turn it red.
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
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const SLUG = "review";
const REVIEW = "src/components/spec/review-submit.tsx";
const phone = (width) => ({
  width,
  height: 714,
  deviceScaleFactor: 2,
  mobile: true,
});
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };
/** What the keyboard leaves of the 714px. */
const LEFT = 377;
/** In the long spec, by paragraph; `staged` puts a comment on each. */
const PARAGRAPHS = 40;
const COMMENTED = [20, PARAGRAPHS];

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
async function write(page, { from = 0, text = "The order is right." } = {}) {
  await evaluate(page, () =>
    document
      .querySelector('[role="dialog"] .cm-content')
      .focus({ preventScroll: true }),
  );
  await page.send("Input.insertText", { text });
  await keyboard(page, from);
}

/** Brings the keyboard up, with the window panned by `from`. */
async function keyboard(page, from = 0) {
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

/** Raises a toast of the app's own, and says where it is once it is at rest. */
async function toast(page) {
  await evaluate(page, async () => {
    // At the address the app has it from, and so with the app's own toasts.
    const { toastFailure } = await import("/src/lib/failure-toast.ts");
    toastFailure("Couldn't move the issue", new Error("It has moved since."));
  });
  await until(
    page,
    async () => {
      const top = () =>
        document.querySelector("[data-sonner-toast]")?.getBoundingClientRect()
          .top;
      const was = top();
      for (let i = 0; i < 15; i++)
        await new Promise((r) => requestAnimationFrame(r));
      return was !== undefined && top() === was;
    },
    "a toast at rest",
  );
  return evaluate(page, () => {
    const { top, bottom } = document
      .querySelector("[data-sonner-toast]")
      .getBoundingClientRect();
    return [Math.round(top), Math.round(bottom)];
  });
}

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
  dialog.top >= from + 7 &&
  dialog.bottom <= from + LEFT - 7 &&
  Math.abs(dialog.top - from - (from + LEFT - dialog.bottom)) <= 1 &&
  buttons.length === 3 &&
  buttons.every(({ seen }) => seen) &&
  line.seen;

/** The counts of comments, once all of them are placed. */
const counted = (page) =>
  until(
    page,
    () => document.querySelectorAll("[data-annotation-ui]").length === 2,
    "the blocks' comment counts",
  );

/**
 * Taps the count beside paragraph `n` of the long spec, brought to `at` px from
 * the window's top, or as near as the page's end lets it.
 */
async function comments(page, n, at) {
  const spot = await evaluate(
    page,
    async (nth, top) => {
      const count = document.querySelectorAll("[data-annotation-ui]")[nth];
      const box = () => count.getBoundingClientRect();
      if (top !== undefined)
        window.scrollBy({ top: box().top - top, behavior: "instant" });
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      const { left, top: y, width, height } = box();
      return { x: left + width / 2, y: y + height / 2 };
    },
    COMMENTED.indexOf(n),
    at,
  );
  await page.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [spot],
  });
  await page.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await sleep(500);
}

/** The sheet, the block it is about, what is pinned over that, and the page. */
const sheet = (page) =>
  evaluate(page, () => {
    const at = (el) => {
      const box = el?.getBoundingClientRect();
      return box && [Math.round(box.top), Math.round(box.bottom)];
    };
    const open = document.querySelector('[role="dialog"][data-state="open"]');
    const line = /L(\d+)/.exec(open?.innerText ?? "")?.[1];
    const block =
      line === undefined
        ? null
        : document.querySelector(`[data-loc="${line}-${line}"]`);
    const pinned = [...document.querySelectorAll("header, .sticky")]
      .filter((el) => el.getBoundingClientRect().top < 100)
      .map((el) => el.getBoundingClientRect().bottom);
    const root = document.documentElement;
    return {
      sheet: at(open),
      block: at(block),
      paragraph: line === undefined ? null : (Number(line) - 1) / 2,
      pinned: Math.round(Math.max(0, ...pinned)),
      page: [Math.round(scrollY), root.scrollHeight - innerHeight],
    };
  });

const over = ({ sheet: up, block, pinned }) =>
  up !== undefined &&
  up[1] === 714 &&
  block !== undefined &&
  block[0] >= pinned &&
  block[1] < up[0];

/** Where it is without a keyboard, whatever orz writes on it for one. */
const UNFOLLOWED = {
  css: '[role="dialog"]{top:50%!important;max-height:calc(100dvh - 2rem)!important;translate:-50% -50%!important}',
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
        script: `{
          const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
          Object.defineProperty(Element.prototype, "scrollTop", {
            configurable: true,
            get,
            set(to) { if (this.closest("[role=dialog]") === null) set.call(this, to); },
          });
        }`,
      },
      "all-of-it-scrolls": {
        css: ".todou-review-submit-body{overflow:visible!important;flex-shrink:0!important}",
      },
    },
  },
  // The comments with it leave room over the box; a long summary fills all
  // there is between the title and the buttons.
  ...[
    ["with-comments", { drafts: 8 }, undefined],
    ["with-a-long-summary", {}, "And one more thing.\n".repeat(20)],
  ].map(([what, more, text]) => ({
    name: `clear-of-a-toast-${what}`,
    viewport: phone(390),
    ...more,
    run: async (page) => {
      await write(page, { text });
      const at = await toast(page);
      const saw = await look(page);
      return {
        ok: at[0] >= 0 && inTwoLines(saw) && clear(saw),
        saw: { toast: at, ...brief(saw) },
      };
    },
    faults: {
      "buttons-nobody-tells-of": {
        module: REVIEW,
        from: "useKeepClear(actions);",
        to: "",
      },
      "a-box-nobody-tells-of": {
        module: REVIEW,
        from: "useKeepClear(written);",
        to: "",
      },
    },
  })),
  ...[
    ["low-in-the-window", 20, 600],
    ["at-the-page's-end", PARAGRAPHS, undefined],
  ].map(([where, n, at]) => ({
    name: `a-block-stands-over-its-comments-${where}`,
    viewport: phone(390),
    begin: counted,
    spec: "long",
    run: async (page) => {
      if (at === undefined)
        await evaluate(page, () =>
          window.scrollTo({ top: 1e6, behavior: "instant" }),
        );
      const before = await sheet(page);
      await comments(page, n, at);
      const saw = await sheet(page);
      await evaluate(page, () =>
        document.querySelector('[role="dialog"] [aria-label="Close"]').click(),
      );
      await sleep(400);
      const after = await sheet(page);
      return {
        ok:
          over(saw) &&
          saw.paragraph === n &&
          after.sheet === undefined &&
          after.page[1] === before.page[1] &&
          after.page[0] <= after.page[1],
        saw: { ...saw, after: after.page },
      };
    },
    faults: {
      "left-where-it-was": {
        script: "Element.prototype.scrollIntoView = () => {}",
      },
      ...(at === undefined && {
        "no-room-under-it": {
          css: "body > div[aria-hidden]{display:none!important}",
        },
      }),
    },
  })),
  {
    name: "a-block's-comments-clear-of-the-keyboard",
    viewport: phone(390),
    begin: counted,
    spec: "long",
    run: async (page) => {
      await keyboard(page);
      await comments(page, 20, 300);
      const saw = await sheet(page);
      const { sheet: up, block, pinned } = saw;
      // With both up there is less than a paragraph between them and the
      // header: the block shows where it begins.
      return {
        ok:
          up !== undefined &&
          Math.abs(up[1] - LEFT) <= 1 &&
          block[0] >= pinned &&
          block[0] < up[0],
        saw,
      };
    },
    faults: {
      "at-the-window's-foot": {
        css: '[role="dialog"]{bottom:0!important;translate:none!important}',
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
          // One height, orz's own (T-1184).
          buttons.every(
            ({ top, bottom }) =>
              top === buttons[1].top && bottom === buttons[1].bottom,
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
      "a-lower-cancel": {
        css: ".todou-review-submit-actions>:first-child{height:24px!important}",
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
  const { number: long } = await call("POST", `/projects/${SLUG}/issues`, {
    title: "A card with a long spec",
    body: "",
  });
  // By an agent: nobody gives a verdict on a version they pushed themselves.
  const login = "claude-agent";
  const agent = await call("POST", "/agents", { login, display_name: login });
  await call("POST", `/projects/${SLUG}/members`, { login, role: "writer" });
  ({ token } = await call("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  }));
  for (const [card, body] of [
    [number, "# Design\n\nWhat it says.\n"],
    [
      long,
      `# Long\n\n${Array.from({ length: PARAGRAPHS }, (_, i) => `Paragraph ${i + 1} says something that takes two or three lines on a phone, and there are enough of them to scroll.\n`).join("\n")}`,
    ],
  ])
    await call("POST", `/projects/${SLUG}/issues/${card}/spec/push`, {
      files: [{ path: "design.md", body }],
    });
  return { cookie, cards: { short: number, long } };
}

const draft = (line, i) => ({
  id: `d${i}`,
  anchor: { path: "design.md", version: 1, line_start: line, line_end: line },
  quote: "What it says.",
  body: `Say it another way (${i + 1})`,
});
/** What the case has written before: on the one paragraph, or as `COMMENTED`. */
const staged = ({ spec, drafts = 0 }) =>
  spec === "long"
    ? COMMENTED.map((n, i) => draft(2 * n + 1, i))
    : Array.from({ length: drafts }, (_, i) => draft(3, i));

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  const card = fixture.cards[test.spec ?? "short"];
  try {
    const page = await context.newPage({
      viewport: test.viewport,
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        `localStorage.setItem("todou-spec-review:${SLUG}:${card}", ${JSON.stringify(JSON.stringify(staged(test)))})`,
        ...(fault?.script ? [fault.script] : []),
        ...(fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    if (fault?.module) await rewriteModules(page, [fault]);
    if (test.viewport.mobile)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}/issues/${card}/spec`,
      );
      await (test.begin ?? open)(page);
      const answer = await test.run(page);
      if (fault?.module && !fault.applied)
        throw new Error(`${fault.module} has no ${fault.from}`);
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
