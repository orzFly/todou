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
 * of the page's own inside that frame puts the longer text back, unless orz's
 * editor has read it by then (UI-739). Chromium, told that it is iOS Safari,
 * takes the same path.
 *
 * In each box, `tianqi` is composed ROUNDS times over with the two steps a
 * different while apart, and 天气 picked. A completion writes to the editor
 * whether or not it has anything to offer, a while after the last key: here it
 * writes once more after every step, where one that answers late would
 * (T-1267). Each round has to end on 天气, with nothing typed put back and with
 * the editor not reconfigured while composing.
 *
 * Sent (T-1234): with 你好吗 not picked yet, the comment went out as the
 * letters `ni hao ma`. In each box they are composed and the button that
 * sends it is pressed, which must send nothing and leave them standing with
 * the focus in the box: the word is still open and is picked, and the next
 * press sends 你好吗. Where the browser ends the word on a press all the same,
 * a second press sends the letters, which are the reader's own text by then.
 *
 * Every case runs as the page is, and each box once more for either half with
 * a fault, which has to turn it red.
 *
 * Usage: node scripts/pinyin-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every box as expected; 1 an assertion; 2 the infrastructure failed.
 * Limitations: Chromium's composition, not the iOS keyboard.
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
/** Where a comment's pencil is out of its menu. */
const TABLET = { ...PHONE, width: 834, height: 1112 };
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
    field: "#new-issue-title",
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
  {
    name: "card-title",
    path: async (at) => `/projects/${SLUG}/issues/${await at.card()}`,
    opens: /^edit title$/,
    field: 'form.todou-issue-title-form input[aria-label="Title"]',
    send: /^save title$/,
    plain: true,
  },
  {
    name: "card-body",
    path: async (at) => `/projects/${SLUG}/issues/${await at.card()}`,
    opens: /^edit body$/,
    field: '.cm-content[aria-label="Issue description"]',
    send: /^Save$/,
    plain: true,
  },
  {
    name: "comment-edit",
    path: async (at) => `/projects/${SLUG}/issues/${await at.commented()}`,
    opens: /^edit comment$/,
    field: '.cm-content[aria-label="Edit comment"]',
    send: /^Save$/,
    plain: true,
  },
  {
    name: "spec-comment",
    path: async (at) => `/projects/${SLUG}/issues/${await at.spec()}/spec`,
    // By the keys (T-1164): the first passage, taken.
    keys: ["c", "Enter"],
    field: '.cm-content[aria-label="Spec comment"]',
    send: /^Save draft$/,
    plain: true,
    // Nothing goes out until the review does: taken, the box closes over it
    // and this browser keeps it.
    closes: true,
  },
  {
    name: "review",
    path: async (at) => `/projects/${SLUG}/issues/${await at.spec()}/spec`,
    opens: /^Finish review/,
    field: '.cm-content[aria-label="Review summary"]',
    send: /^Comment$/,
    plain: true,
  },
];

const extensionsMadeAnew = () => ({
  module: "src/components/shared/markdown-editor.tsx",
  from: 'imagePairOffers: "staged"',
  to: 'imagePairOffers: "staged", extensions: [props.extensions]',
});

const askedNothing = () => ({
  module: "src/lib/unfinished-word.ts",
  from: "export function wordUnfinished() {",
  to: "export function wordUnfinished() { return false;",
});

const lettingTheFocusGo = () => ({
  module: "src/lib/unfinished-word.ts",
  from: "event.preventDefault();",
  to: "",
});

/** A browser that ends the word on a press, whatever the page says. */
const ENDS_THE_WORD = `addEventListener("mousedown", (event) => {
  if (event.target.closest?.("button")) document.activeElement.blur();
}, true);`;

/** The bodies of what the page sends, but for reads and what it keeps itself. */
const SENDS = `(() => {
  window.__sent = [];
  const { fetch } = window;
  window.fetch = (input, init) => {
    const method = init?.method ?? input?.method ?? "GET";
    const body = String(init?.body ?? "");
    if (/POST|PATCH/.test(method) && /ni hao|你好/.test(body)) window.__sent.push(body);
    return fetch(input, init);
  };
})()`;

/** In the page: CodeMirror left to read what is typed in its own time. */
function readsLate(label) {
  const api = window.__pinyin;
  const { observer } = api.view(label);
  const { forceFlush } = observer;
  observer.forceFlush = function () {
    if (/^(input|compositionend)$/.test(window.event?.type))
      api.readLate = true;
    else forceFlush.call(this);
  };
}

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
    // A completion's own write says nothing but what it found.
    view.dispatchTransactions = (transactions) => {
      if (api.composing && transactions.every((t) => t.effects.length > 0 && !t.docChanged && !t.selection && !t.reconfigured))
        api.found = transactions.flatMap((t) => t.effects);
      view.update(transactions);
    };
    // In a task of its own, as an answer comes: after the change has been
    // noticed, and before the next frame.
    view.contentDOM.addEventListener("input", () => {
      setTimeout(() => {
        if (api.composing && api.found) view.update([view.state.update({ effects: api.found })]);
      });
    });
  };
})()`;

const SEEN_WITHIN_MS = 40_000;

async function until(page, fn, what, ...given) {
  const end = Date.now() + SEEN_WITHIN_MS;
  for (; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...given)) return;
  // A page still on its way, or one that says it could not be drawn.
  const instead = await evaluate(page, () =>
    document.readyState === "complete"
      ? document.body.innerText.replace(/\s+/g, " ").slice(0, 200)
      : "a page still loading",
  );
  throw new Error(`never saw ${what}, but ${instead}`);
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
  const commented = async () => {
    const number = await card();
    await call("POST", `${issues}/${number}/comments`, { body: "Said." });
    return number;
  };
  const spec = async () => {
    const number = await card();
    await call("POST", `${issues}/${number}/spec/push`, {
      files: [{ path: "design.md", body: "# Design\n\nWhat it opens with.\n" }],
    });
    return number;
  };
  // A new one for every page: an answer sent from one takes the questions
  // away from all that show them.
  return { cookie, card, asked, commented, spec };
}

/** Composes 天气 once; `apart` is the time between a key's two steps. */
async function compose(page, label, apart) {
  await evaluate(
    page,
    (l) => {
      const api = window.__pinyin;
      const view = api.view(l);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
      Object.assign(api, { putBack: [], reconfigured: 0, found: null });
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
  for (const [i, [letter, recut]] of KEYS.entries()) {
    await step(letter);
    // The first letter stands until a completion has looked for it.
    if (i === 0)
      await until(
        page,
        () => window.__pinyin.found !== null,
        `a completion's write in ${label}`,
      );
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

async function once(browser, stack, at, box, { fault, late } = {}) {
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
    if (late) await evaluate(page, readsLate, box.label);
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
    if (
      late &&
      !(await evaluate(page, () => window.__pinyin.readLate === true))
    )
      throw new Error("nothing read early that could have been read late");
    return wrong;
  } finally {
    await context.close();
  }
}

/** In the page: clicks the button `source` names, once there is one to see. */
function pressNamed(source) {
  const button = [...document.querySelectorAll("button")].find(
    (el) =>
      new RegExp(source).test(el.ariaLabel ?? el.innerText.trim()) &&
      el.getBoundingClientRect().width > 0,
  );
  button?.click();
  return button !== undefined;
}

/** Presses the box's button with its word unfinished; what went wrong, if any. */
async function press(browser, stack, at, box, { ends, fault }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: box.opens || box.keys ? TABLET : PHONE,
      cookie: at.cookie,
      scripts: [AS_IOS, SENDS, ...(ends ? [ENDS_THE_WORD] : [])],
    });
    await page.send("Emulation.setUserAgentOverride", {
      userAgent: USER_AGENT,
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (fault !== undefined) await rewriteModules(page, [fault]);
    const field = box.field ?? `.cm-content[aria-label="${box.label}"]`;
    await page.navigate(`${stack.webUrl}${await box.path(at)}`);
    if (box.opens !== undefined) {
      await until(page, pressNamed, `what opens ${box.name}`, box.opens.source);
      await sleep(200);
    }
    if (box.keys !== undefined) {
      await until(
        page,
        () =>
          document.querySelector("[data-testid=annotated-markdown]") !== null,
        "the document",
      );
      await sleep(500);
      for (const key of box.keys) {
        const text = key === "Enter" ? "\r" : key;
        const windowsVirtualKeyCode = text.toUpperCase().charCodeAt(0);
        for (const type of ["keyDown", "keyUp"])
          await page.send("Input.dispatchKeyEvent", {
            type,
            key,
            windowsVirtualKeyCode,
            ...(type === "keyDown" ? { text } : {}),
          });
        await sleep(200);
      }
    }
    await until(
      page,
      (css) => document.querySelector(css) !== null,
      `the ${box.name} box`,
      field,
    );
    if (fault !== undefined && fault.applied !== true)
      throw new Error(`the fault found nothing to rewrite in ${fault.module}`);
    // What it opened with is typed over.
    await evaluate(
      page,
      (css) => {
        document.querySelector(css).focus();
        document.execCommand("selectAll");
      },
      field,
    );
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
        (css, closes) => {
          const el = document.querySelector(css);
          return {
            text: el === null ? null : (el.value ?? el.textContent),
            focused: el !== null && document.activeElement === el,
            sent:
              closes && el === null
                ? Object.values(localStorage).filter((kept) =>
                    /ni hao|你好/.test(kept),
                  )
                : window.__sent,
          };
        },
        field,
        box.closes === true,
      );
    const click = async () => {
      const spot = await evaluate(
        page,
        (source) => {
          const button = [...document.querySelectorAll("button")].find(
            (el) =>
              new RegExp(source).test(el.ariaLabel ?? el.innerText.trim()) &&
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
    const wants = ends ? "ni hao ma" : "你好吗";
    if (wrong.length === 0) {
      if (!ends) await page.send("Input.insertText", { text: wants });
      await sleep(100);
      await click();
      const { sent } = await look();
      if (
        sent.length !== 1 ||
        !sent[0].includes(wants) ||
        (!ends && sent[0].includes("ni hao"))
      )
        wrong.push("not sent by the next press");
    }
    return wrong.length === 0 ? [] : [{ wrong, held, after: await look() }];
  } finally {
    await context.close();
  }
}

/**
 * Opens a box's page until it has stood for a while: Vite finds a page's
 * dependencies as it is visited, the late ones too, and reloads every page
 * over each. Answers how long the page took to be drawn.
 */
async function warm(browser, stack, at, box) {
  const path = await box.path(at);
  const context = await browser.newContext();
  const page = await context.newPage({ cookie: at.cookie });
  const from = Date.now();
  await page.navigate(`${stack.webUrl}${path}`);
  const drawn = () =>
    document.querySelector(".cm-content[aria-label], .orz-markdown") !== null;
  await until(page, drawn, `what stands on ${path}`);
  const took = Date.now() - from;
  for (let stood = false; !stood; ) {
    await evaluate(page, () => {
      window.__stood = true;
    });
    await sleep(1500);
    stood = await evaluate(page, () => window.__stood === true);
    await until(page, drawn, `what stands on ${path}`);
  }
  await context.close();
  return took;
}

/** At most this many pages at once. */
const AT_ONCE = 6;

/** What `doIt` answers for each of `all`, with so many of them under way. */
async function inTurns(all, atOnce, doIt) {
  const answers = [];
  const left = [...all.entries()];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let next = left.shift(); next; next = left.shift())
        answers[next[0]] = await doIt(next[1]);
    }),
  );
  return answers;
}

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
    // Each page asks Vite's one process for the whole client, a thousand
    // files, and waits for what the others have asked too: nine at once on a
    // busy machine, and none was drawn in time (T-1292). So the first is alone
    // while Vite transforms the client, the second says how long a page takes
    // by itself, and from there on there are as many at once as are drawn in
    // half of the time each has.
    const [first, second, ...others] = boxes;
    let took = await warm(browser, stack, at, first);
    if (second) took = await warm(browser, stack, at, second);
    const atOnce = Math.min(
      AT_ONCE,
      Math.max(1, Math.floor(SEEN_WITHIN_MS / 2 / took)),
    );
    console.log(`a page by itself: ${took} ms; ${atOnce} at once`);
    await inTurns(others, atOnce, (box) => warm(browser, stack, at, box));
    const runs = boxes.flatMap((box) => [
      ...(box.plain
        ? []
        : [
            { name: "typed" },
            { name: "typed / read-late", late: true },
            {
              name: "typed / extensions-made-anew",
              fault: extensionsMadeAnew(),
            },
          ].map(({ name, ...how }) => ({
            name: `${box.name} ${name}`,
            fault: how.late ?? how.fault,
            run: () => once(browser, stack, at, box, how),
          }))),
      ...[
        { name: "sent" },
        { name: "sent / letting-the-focus-go", fault: lettingTheFocusGo() },
        // The rest is the module's, which every box asks alike.
        ...(box.name === "comment"
          ? [
              { name: "sent, the word ended", ends: true },
              {
                name: "sent, the word ended / asked-nothing",
                ends: true,
                fault: askedNothing(),
              },
            ]
          : []),
      ].map(({ name, ends, fault }) => ({
        name: `${box.name} ${name}`,
        fault,
        run: () => press(browser, stack, at, box, { ends, fault }),
      })),
    ]);
    // Side by side: a page to each, and what one page does is its own.
    const seen = await inTurns(runs, atOnce, ({ run }) => run());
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
