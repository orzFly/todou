#!/usr/bin/env node
/**
 * Pinyin as iOS writes it, in the markdown boxes of a phone (T-1229): 天气
 * came out as 天气n. Independent of `pnpm test`/CI: it takes a browser's own
 * composition, which happy-dom does not have.
 *
 * iOS writes a key in two steps, the letter and then the word cut into
 * syllables again, so `ti an` becomes `tian` a few milliseconds later. On iOS
 * CodeMirror reads a composition that got shorter a frame late, and a write
 * of the page's own inside that frame puts the longer text back. Chromium,
 * told that it is iOS Safari, takes the same path.
 *
 * In each box, `tianqi` is composed ROUNDS times over with the two steps a
 * different while apart, and 天气 picked. Each round has to end on 天气, with
 * nothing typed put back and, whatever the timing did this once, with the
 * editor not reconfigured while composing. Each box runs once as it is and
 * once with its editor drawn again on every keystroke, which has to turn it
 * red.
 *
 * Usage: node scripts/pinyin-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every box as expected; 1 an assertion; 2 the infrastructure failed.
 * Limitations: Chromium's composition, not the iOS keyboard. A completion
 * that answers inside that frame is a write too, and is orz's to keep out.
 */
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

const PHONE = { width: 393, height: 852, deviceScaleFactor: 2, mobile: true };
const SLUG = "pinyin";
const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1";
const AS_IOS = `
  Object.defineProperty(Navigator.prototype, "vendor", { get: () => "Apple Computer, Inc." });
  Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 });
`;

const KEYS = [
  ["t"],
  ["ti"],
  ["tia", "ti a"],
  ["ti an", "tian"],
  ["tianq", "tian q"],
  ["tian qi"],
];
const PICKED = "天气";
/** Milliseconds between a key's two steps, one round each. */
const ROUNDS = [2, 5, 8, 11, 14, 17];

const BOXES = [
  {
    name: "comment",
    label: "Write a comment",
    path: (at) => `/projects/${SLUG}/issues/${at.card}`,
  },
  {
    name: "new-card",
    label: "Description",
    path: () => `/projects/${SLUG}/issues/new`,
  },
  {
    name: "question-other",
    label: "Other / additional thoughts",
    path: (at) => `/projects/${SLUG}/issues/${at.asked}`,
  },
];

const redrawnOnEveryKey = () => ({
  module: "src/components/shared/markdown-editor.tsx",
  from: "memo(OrzMarkdownEditor)",
  to: "((props) => OrzMarkdownEditor({ ...props }))",
});

/** What the page's own code writes to an editor while a word is composed. */
const WATCH = `(() => {
  const api = (window.__pinyin = { putBack: [], reconfigured: 0 });
  api.view = (label) => {
    const content = [...document.querySelectorAll(".cm-content")].find(
      (el) => el.getAttribute("aria-label") === label,
    );
    let tile = content?.cmTile;
    while (tile && !tile.view) tile = tile.parent;
    return tile?.view ?? null;
  };
  api.watch = (label) => {
    const view = api.view(label);
    const { update } = Object.getPrototypeOf(view);
    const text = () =>
      [...view.contentDOM.querySelectorAll(".cm-line")]
        .map((line) => line.textContent)
        .join("\\n");
    view.update = function (transactions) {
      const typed = text();
      const unread = api.composing && typed !== view.state.doc.toString();
      update.call(this, transactions);
      if (!api.composing || transactions.some((t) => t.docChanged)) return;
      if (transactions.some((t) => t.reconfigured)) api.reconfigured++;
      if (unread && text() !== typed) api.putBack.push(typed + " → " + text());
    };
    view.dispatchTransactions = (transactions) => view.update(transactions);
  };
})()`;

async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...given)) return;
  throw new Error(`never saw ${what}`);
}

async function seed({ serverUrl }) {
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(`${serverUrl}/api${path}`, {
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
  await call("POST", "/projects", { slug: SLUG, name: "Pinyin" });
  const issues = `/projects/${SLUG}/issues`;
  const card = await call("POST", issues, { title: "A card", body: "" });
  const asked = await call("POST", issues, { title: "Asked", body: "" });
  await call("POST", `${issues}/${asked.number}/comments`, {
    body: "Something to settle.",
    component: {
      type: "questions",
      questions: [
        {
          question: "Which way?",
          options: [{ label: "As it is now" }, { label: "Another way" }],
        },
      ],
    },
  });
  return { cookie, card: card.number, asked: asked.number };
}

/** Composes 天气 once; `apart` is the time between a key's two steps. */
async function compose(page, label, apart) {
  await evaluate(
    page,
    (l) => {
      const api = window.__pinyin;
      const view = api.view(l);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
      Object.assign(api, { putBack: [], reconfigured: 0 });
    },
    label,
  );
  // The frame the selection is read in, so the word starts where the box is.
  await sleep(60);
  await evaluate(page, () => {
    window.__pinyin.composing = true;
  });
  const step = (text) =>
    page.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  for (const [letter, recut] of KEYS) {
    await step(letter);
    if (recut !== undefined) {
      await sleep(apart);
      await step(recut);
    }
    await sleep(60);
  }
  await page.send("Input.insertText", { text: PICKED });
  await sleep(80);
  return await evaluate(
    page,
    (l) => {
      const api = window.__pinyin;
      api.composing = false;
      return {
        text: api.view(l)?.state.doc.toString() ?? "the page broke down",
        putBack: api.putBack,
        reconfigured: api.reconfigured,
      };
    },
    label,
  );
}

async function once(browser, stack, at, box, fault) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: PHONE,
      cookie: at.cookie,
      scripts: [AS_IOS, WATCH],
    });
    await page.send("Emulation.setUserAgentOverride", {
      userAgent: USER_AGENT,
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (fault !== undefined) await rewriteModules(page, [fault]);
    await page.navigate(`${stack.webUrl}${box.path(at)}`);
    await until(
      page,
      (l) => window.__pinyin.view(l) !== null,
      `the ${box.name} box`,
      box.label,
    );
    if (fault !== undefined && fault.applied !== true)
      throw new Error(`the fault found nothing to rewrite in ${fault.module}`);
    await evaluate(
      page,
      (l) => {
        window.__pinyin.watch(l);
        window.__pinyin.view(l).focus();
      },
      box.label,
    );
    await sleep(300);
    const wrong = [];
    for (const apart of ROUNDS) {
      const saw = await compose(page, box.label, apart);
      if (
        saw.text !== PICKED ||
        saw.putBack.length > 0 ||
        saw.reconfigured > 0
      ) {
        wrong.push({ apart, ...saw });
        // Broken down, it has no box to type the next round in.
        if (saw.text === "the page broke down") break;
      }
    }
    return wrong;
  } finally {
    await context.close();
  }
}

async function main() {
  const boxes = BOXES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || boxes.length === 0) {
    console.log(
      `node scripts/pinyin-smoke.mjs [--only <regex>] [--keep]\n\n${BOXES.map(({ name }) => `  ${name}  (faults: redrawn-on-every-key)`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let failed = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "pinyin-smoke-",
      keep: args.keep,
    });
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const at = await seed(stack);
    // Vite finds a page's dependencies on its first visit and reloads it.
    for (const box of boxes) {
      const context = await browser.newContext();
      const page = await context.newPage({ cookie: at.cookie });
      await page.navigate(`${stack.webUrl}${box.path(at)}`);
      await until(
        page,
        (l) => document.querySelector(`[aria-label="${l}"]`) !== null,
        `the ${box.name} box`,
        box.label,
      );
      await sleep(500);
      await context.close();
    }
    const runs = boxes.flatMap((box) => [
      { name: box.name, box },
      {
        name: `${box.name} / redrawn-on-every-key`,
        box,
        fault: redrawnOnEveryKey(),
      },
    ]);
    // Side by side: a page to each, and what one page does is its own.
    const seen = await Promise.all(
      runs.map(({ box, fault }) => once(browser, stack, at, box, fault)),
    );
    for (const [i, { name, fault }] of runs.entries()) {
      const red = seen[i].length > 0;
      const expected = red === (fault !== undefined);
      if (!expected) failed++;
      console.log(
        `${expected ? "PASS" : "FAIL"} ${name}${red ? ` ${JSON.stringify(seen[i][0])}` : ""}`,
      );
    }
    return failed === 0 ? 0 : 1;
  } catch (error) {
    console.error(`pinyin-smoke: ${error.stack ?? error}`);
    return 2;
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      console.error(`pinyin-smoke: ${error.stack ?? error}`);
      failed++;
    }
  }
}

process.exitCode = await main();
