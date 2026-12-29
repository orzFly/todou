#!/usr/bin/env node
/**
 * What only a real browser can say about commenting on a spec by the keys
 * alone (T-1164): the button hangs from the block the keys are on, a line of
 * the source has a ring, Tab comes in where the reader is and moves nothing,
 * a fence taller than the window is gone through before it is left, folded
 * lines are seen to be the place and open, words typed to say where are
 * painted, and a press gives the arrows back to the page.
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

/** `run` says whether the case holds, and what it saw. */
const CASES = [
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
      viewport: { deviceScaleFactor: 1, ...VIEWPORT },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: fault?.script
        ? [fault.script]
        : fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : [],
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${fixture.path}${test.search}`);
      await until(page, test.ready, "the document");
      await sleep(600);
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
