#!/usr/bin/env node
/**
 * Pinyin as iOS writes it, in the boxes of a phone. Independent of
 * `pnpm test`/CI: it takes a browser's own composition, which happy-dom does
 * not have.
 *
 * Typed (T-1229): 天气 came out as 天气n.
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
 * editor not reconfigured while composing.
 *
 * Sent (T-1234): with 你好吗 not picked yet, the comment went out as the
 * letters `ni hao ma`. In each box they are composed and the button that
 * sends it is pressed, which must send nothing and leave them standing with
 * the focus in the box. Safari leaves the focus where it is on a press, so
 * the word is still open and is picked, and the next press sends 你好吗. Other
 * browsers move the focus and so end the word; there a second press sends the
 * letters, which are the reader's own text by then.
 *
 * Every case runs as the page is, and each box once more for either half with
 * a fault, which has to turn it red.
 *
 * Usage: node scripts/pinyin-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every box as expected; 1 an assertion; 2 the infrastructure failed.
 * Limitations: Chromium's composition, not the iOS keyboard. A completion
 * writes to the editor too, and is kept out of it here (T-1267).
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
    path: async (at) => `/projects/${SLUG}/issues/${await at.card()}`,
    send: /^Comment$/,
  },
  {
    name: "new-card",
    label: "Description",
    path: async () => `/projects/${SLUG}/issues/new`,
    send: /^Create issue$/,
  },
  {
    name: "new-card-title",
    label: "Title",
    path: async () => `/projects/${SLUG}/issues/new`,
    send: /^Create issue$/,
    plain: true,
  },
  {
    name: "question-other",
    label: "Other / additional thoughts",
    path: async (at) => `/projects/${SLUG}/issues/${await at.asked()}`,
    send: /^Submit answers$/,
  },
];

const redrawnOnEveryKey = () => ({
  module: "src/components/shared/markdown-editor.tsx",
  from: "memo(OrzMarkdownEditor)",
  to: "((props) => OrzMarkdownEditor({ ...props }))",
});

const askedNothing = () => ({
  module: "src/lib/unfinished-word.ts",
  from: "export function wordUnfinished() {",
  to: "export function wordUnfinished() { return false;",
});

/** Safari's press: the button is clicked and the focus stays where it is. */
const FOCUS_STAYS = `addEventListener("mousedown", (event) => {
  if (event.target.closest?.("button")) event.preventDefault();
}, true);`;

/** The bodies of what the page sends, but for reads and what it keeps itself. */
const SENDS = `(() => {
  window.__sent = [];
  const { fetch } = window;
  window.fetch = (input, init) => {
    const method = init?.method ?? input?.method ?? "GET";
    const url = String(input?.url ?? input);
    if (method === "POST" && /\\/(comments|issues|answers|commands)([/?]|$)/.test(url))
      window.__sent.push(String(init?.body ?? ""));
    return fetch(input, init);
  };
})()`;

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
    api.watching = true;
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
    // Not a completion's own write, which is orz's to keep out (UI-739): it
    // comes 100 ms after a key, and now and then undoes what was picked.
    view.dispatchTransactions = (transactions) => {
      if (api.composing && transactions.every((t) => !t.docChanged && !t.selection && !t.reconfigured)) return;
      view.update(transactions);
    };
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
  const card = async () =>
    (await call("POST", issues, { title: "A card", body: "" })).number;
  const asked = async () => {
    const number = await card();
    await call("POST", `${issues}/${number}/comments`, {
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
    return number;
  };
  // A new one for every page: an answer sent from one takes the questions
  // away from all that show them.
  return { cookie, card, asked };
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
        text: api.view(l)?.state.doc.toString() ?? "the box is gone",
        // What stands in the box's place: an error, or a page loaded anew.
        ...(api.view(l) === null && {
          page: `${api.watching ? "" : "loaded anew: "}${document.body.innerText.slice(0, 200)}`,
        }),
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
    await page.navigate(`${stack.webUrl}${await box.path(at)}`);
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
        break;
      }
    }
    return wrong;
  } finally {
    await context.close();
  }
}

/** Presses the box's button with its word unfinished; what went wrong, if any. */
async function press(browser, stack, at, box, { stays, fault }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: PHONE,
      cookie: at.cookie,
      scripts: [AS_IOS, SENDS, ...(stays ? [FOCUS_STAYS] : [])],
    });
    await page.send("Emulation.setUserAgentOverride", {
      userAgent: USER_AGENT,
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (fault !== undefined) await rewriteModules(page, [fault]);
    const field = box.plain
      ? "#new-issue-title"
      : `.cm-content[aria-label="${box.label}"]`;
    await page.navigate(`${stack.webUrl}${await box.path(at)}`);
    await until(
      page,
      (css) => document.querySelector(css) !== null,
      `the ${box.name} box`,
      field,
    );
    if (fault !== undefined && fault.applied !== true)
      throw new Error(`the fault found nothing to rewrite in ${fault.module}`);
    await evaluate(page, (css) => document.querySelector(css).focus(), field);
    await sleep(300);
    for (const text of ["n", "ni", "ni h", "ni hao", "ni hao m", "ni hao ma"]) {
      await page.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await sleep(40);
    }
    const look = () =>
      evaluate(
        page,
        (css) => {
          const el = document.querySelector(css);
          return {
            text: el === null ? null : (el.value ?? el.textContent),
            focused: el !== null && document.activeElement === el,
            sent: window.__sent,
          };
        },
        field,
      );
    const click = async () => {
      const spot = await evaluate(
        page,
        (source) => {
          const button = [...document.querySelectorAll("button")].find(
            (el) =>
              new RegExp(source).test(el.innerText.trim()) &&
              el.getBoundingClientRect().width > 0,
          );
          button?.scrollIntoView({ block: "nearest" });
          const box = button?.getBoundingClientRect();
          return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        },
        box.send.source,
      );
      if (!spot) throw new Error(`no button ${box.send} for ${box.name}`);
      for (const type of ["mousePressed", "mouseReleased"])
        await page.send("Input.dispatchMouseEvent", {
          type,
          ...spot,
          button: "left",
          clickCount: 1,
        });
      await sleep(250);
    };
    await click();
    const held = await look();
    const wrong = [];
    if (held.sent.length > 0) wrong.push("sent with the word unfinished");
    if (held.text !== "ni hao ma" || !held.focused) wrong.push("not left be");
    const wants = stays ? "你好吗" : "ni hao ma";
    if (wrong.length === 0) {
      if (stays) await page.send("Input.insertText", { text: wants });
      await sleep(100);
      await click();
      const { sent } = await look();
      if (sent.length !== 1 || !sent[0].includes(wants))
        wrong.push("not sent by the next press");
    }
    return wrong.length === 0 ? [] : [{ wrong, held, after: await look() }];
  } finally {
    await context.close();
  }
}

/** At most this many pages at once. */
const AT_ONCE = 6;

async function main() {
  const boxes = BOXES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || boxes.length === 0) {
    console.log(
      `node scripts/pinyin-smoke.mjs [--only <regex>] [--keep]\n\n${BOXES.map(({ name }) => `  ${name}`).join("\n")}`,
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
    // Vite finds a page's dependencies as it is visited, the late ones too,
    // and reloads every page over each: until one has stood for a while.
    await Promise.all(
      boxes.map(async (box) => {
        const path = await box.path(at);
        const context = await browser.newContext();
        const page = await context.newPage({ cookie: at.cookie });
        await page.navigate(`${stack.webUrl}${path}`);
        const editor = () =>
          document.querySelector(".cm-content[aria-label]") !== null;
        await until(page, editor, `an editor on ${path}`);
        for (let stood = false; !stood; ) {
          await evaluate(page, () => {
            window.__stood = true;
          });
          await sleep(1500);
          stood = await evaluate(page, () => window.__stood === true);
          await until(page, editor, `an editor on ${path}`);
        }
        await context.close();
      }),
    );
    const runs = boxes.flatMap((box) => [
      ...(box.plain
        ? []
        : [undefined, redrawnOnEveryKey()].map((fault) => ({
            name: `${box.name} typed${fault ? " / redrawn-on-every-key" : ""}`,
            fault,
            run: () => once(browser, stack, at, box, fault),
          }))),
      ...[
        { stays: true },
        { stays: false },
        { stays: false, fault: askedNothing() },
      ].map(({ stays, fault }) => ({
        name: `${box.name} sent, focus ${stays ? "stays" : "goes"}${fault ? " / asked-nothing" : ""}`,
        fault,
        run: () => press(browser, stack, at, box, { stays, fault }),
      })),
    ]);
    // Side by side: a page to each, and what one page does is its own.
    const seen = [];
    for (let i = 0; i < runs.length; i += AT_ONCE)
      seen.push(
        ...(await Promise.all(
          runs.slice(i, i + AT_ONCE).map(({ run }) => run()),
        )),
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
