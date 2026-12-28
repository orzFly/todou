#!/usr/bin/env node
/**
 * What only a real browser can say about a page used without a mouse, or by
 * a reader who has asked it for less (orz's Accessibility page, T-1162): what
 * Tab brings into view lies under nothing, a glide is a jump under reduced
 * motion, a page 320px wide does not scroll sideways, and the tree a screen
 * reader reads has one title for each page and a name for the field a title
 * is changed in.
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

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const DESK = { width: 1280, height: 800 };
/** WCAG 2.2 SC 1.4.10's window. */
const NARROW = { width: 320, height: 640 };
const SLUG = "keys";
const HOME = `/projects/${SLUG}`;

async function press(page, key, modifiers = 0) {
  const codes = { Tab: 9, Enter: 13, Escape: 27 };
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
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(50))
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
    ready: '[aria-label="Remove the block clear line"]',
    run: async (page) => {
      const saw = await evaluate(page, () => ({
        page: document.documentElement.scrollWidth,
        window: document.documentElement.clientWidth,
      }));
      return { ok: saw.page <= saw.window, saw };
    },
    faults: {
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
    ready: "h1, [role=heading][aria-level='1']",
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
  const push = (body, message) =>
    call("POST", `/projects/${SLUG}/issues/${spec}/spec/push`, {
      message,
      files: [{ path: "design.md", body }],
    });
  const lines = (word) =>
    `# Design\n\n${Array.from({ length: 40 }, (_, i) => `Line ${i + 1}, ${i % 4 === 0 ? word : "the same"}, with words enough to push its link over to the right, to where the toast stands: [link ${i + 1}](https://example.com/${i}).`).join("\n\n")}\n`;
  await push(lines("old"), "The first round.");
  await push(lines("new"), "The second round.");
  const statuses = await call("GET", `/projects/${SLUG}/statuses`);
  await call("PATCH", `/projects/${SLUG}`, {
    block_clear_status_id: statuses.at(-2).id,
  });
  return { cookie, at: { long, spec } };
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
      scripts: fault?.script
        ? [fault.script]
        : fault?.css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
            ]
          : [],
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
      await page.navigate(`${stack.webUrl}${test.path(fixture.at)}`);
      await until(
        page,
        (q) => document.querySelector(q) !== null,
        test.ready,
        test.ready,
      );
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
    const [first] = runs;
    await once(browser, stack, fixture, first.test, first.fault);
    await Promise.all([turn(), turn(), turn(), turn()]);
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
