#!/usr/bin/env node
/**
 * What only a real browser can say about the menu of macros beside the comment
 * box (T-1188): a pointer that rests on one has it beside the menu as it is
 * written, and on a greyed one the reason, though a disabled item takes no
 * pointer; a finger held on one has the same over it, inside the window, and
 * lifting it sends nothing.
 *
 * Every case runs once as the page is, and once more for its fault, which has
 * to turn it red.
 *
 * Usage: node scripts/macro-menu-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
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

const SLUG = "macros";
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const HANDS_OVER = "Hand over";
const APPROVES = "Approve it";
const WRITTEN = "Over to you.\n/close";
/** The seeded card has no spec. */
const REASON = "/approve: this card has no spec";

async function until(page, fn, what) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn)) return;
  throw new Error(`never saw ${what}`);
}

/** The middle of the ⚡, or of the row of the macro called `name`. */
const middle = (page, name) =>
  evaluate(
    page,
    (wanted) => {
      const el =
        wanted === null
          ? document.querySelector('button[aria-label="Macros"]')
          : [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
              item.textContent.startsWith(wanted),
            );
      const { left, top, width, height } = el.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    },
    name,
  );

async function open(page, touch) {
  await until(
    page,
    () => {
      const button = document.querySelector('button[aria-label="Macros"]');
      if (button === null || button.disabled) return false;
      button.scrollIntoView({ block: "center" });
      return true;
    },
    "the macros' button",
  );
  await sleep(300);
  const at = await middle(page, null);
  if (touch)
    for (const [type, touchPoints] of [
      ["touchStart", [at]],
      ["touchEnd", []],
    ])
      await page.send("Input.dispatchTouchEvent", { type, touchPoints });
  else
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        ...(type !== "mouseMoved" && { button: "left", clickCount: 1 }),
      });
  await until(
    page,
    () => document.querySelectorAll('[role="menuitem"]').length >= 3,
    "the menu",
  );
  await sleep(400);
}

/** The preview, where it is by the menu's row called `name`, and the page. */
const look = (page, name) =>
  evaluate(
    page,
    (wanted) => {
      const menu = document.querySelector('[role="menu"]');
      const card = document.querySelector('[data-slot="hover-card-content"]');
      const row = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].find(
        (item) => item.textContent === wanted,
      );
      const at = card?.getBoundingClientRect();
      return {
        menu: menu !== null,
        text: card?.innerText.split(/\n+/) ?? null,
        beside: at && at.right <= menu.getBoundingClientRect().left,
        over: at && at.bottom <= row.getBoundingClientRect().top,
        inside: at && at.left >= 0 && at.right <= innerWidth && at.top >= 0,
      };
    },
    name,
  );

async function pointAt(page, name) {
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...(await middle(page, name)),
  });
  await sleep(500);
  return look(page, name);
}

/** Holds a finger on it, and looks once it has been lifted. */
async function hold(page, name) {
  const at = await middle(page, name);
  await page.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [at],
  });
  await sleep(700);
  await page.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await sleep(500);
  return look(page, name);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const lines = WRITTEN.split("\n");
/** As if the item itself, which takes no pointer, were what is watched. */
const ITEM_ALONE = {
  css: '[role="menu"] :has(> [data-disabled]){pointer-events:none}',
};

const CASES = [
  {
    name: "beside-the-one-pointed-at",
    run: async (page) => {
      const saw = await pointAt(page, HANDS_OVER);
      return { ok: same(saw.text, lines) && saw.beside, saw };
    },
    fault: {
      css: '[data-slot="hover-card-content"]{translate:40px 0}',
    },
  },
  {
    name: "the-reason-beside-a-greyed-one",
    run: async (page) => {
      const saw = await pointAt(page, APPROVES);
      return { ok: same(saw.text, [REASON, "/approve"]) && saw.beside, saw };
    },
    fault: ITEM_ALONE,
  },
  {
    name: "over-the-one-a-finger-holds",
    touch: true,
    run: async (page) => {
      const saw = await hold(page, HANDS_OVER);
      return {
        ok: saw.menu && same(saw.text, lines) && saw.over && saw.inside,
        saw,
      };
    },
    // A press that is never long: lifting it sends the macro.
    fault: {
      script:
        "const t=setTimeout;window.setTimeout=(f,ms,...a)=>t(f,ms===500?1e6:ms,...a)",
    },
  },
  {
    name: "the-reason-over-a-greyed-one",
    touch: true,
    run: async (page) => {
      const saw = await hold(page, APPROVES);
      return {
        ok:
          saw.menu &&
          same(saw.text, [REASON, "/approve"]) &&
          saw.over &&
          saw.inside,
        saw,
      };
    },
    fault: ITEM_ALONE,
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
    name: "Macros",
    description: "",
  });
  const { number } = await call("POST", `/projects/${SLUG}/issues`, {
    title: "A card without a spec",
    body: "",
  });
  for (const [name, body] of [
    [HANDS_OVER, WRITTEN],
    [APPROVES, "/approve"],
  ])
    await call("POST", "/me/macros", {
      kind: "comment",
      name,
      body,
      project_id: null,
    });
  return { cookie, path: `/projects/${SLUG}/issues/${number}` };
}

async function once(browser, stack, fixture, test, fault) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: test.touch ? PHONE : DESKTOP,
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        ...(fault?.script ? [fault.script] : []),
        ...(fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    if (test.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.navigate(`${stack.webUrl}${fixture.path}`);
    await open(page, test.touch);
    return await test.run(page);
  } finally {
    await context.close();
  }
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/macro-menu-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name }) => `  ${name}`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "macro-menu-smoke-",
      keep: args.keep,
    });
    const fixture = await seed(stack);
    // A browser for each pointer: what `hover` answers is the browser's own.
    for (const touch of [false, true]) {
      const wanted = tests.filter((test) => Boolean(test.touch) === touch);
      if (wanted.length === 0) continue;
      const browser = await startBrowser({
        dir: stack.dir,
        chromium: stack.chromium,
        registerChild: stack.registerChild,
        args: [
          `--blink-settings=${
            touch
              ? "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"
              : "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"
          }`,
        ],
      });
      try {
        for (const test of wanted)
          for (const fault of [undefined, test.fault]) {
            const { ok, saw } = await once(
              browser,
              stack,
              fixture,
              test,
              fault,
            );
            const right = ok === (fault === undefined);
            if (!right) exitCode = 1;
            console.log(
              `${right ? "ok  " : "FAIL"} ${test.name}${fault ? " / fault" : ""}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
            );
          }
      } finally {
        await browser.close();
      }
    }
  } catch (error) {
    exitCode = 2;
    console.error(`macro-menu-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`macro-menu-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
