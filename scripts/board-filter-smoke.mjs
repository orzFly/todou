#!/usr/bin/env node
/**
 * What only a real browser can say about a board under a filter (T-1190): the
 * two numbers of a column's head, what the filter leaves and what there is,
 * have room beside its name and its buttons on a phone, in the narrowest
 * column and in a folded one, and a column that was scrolled shows its cards
 * once the filter has made it short. And of the list's bar, which has the same
 * filters, that they have room for their words beside the sidebar (T-1187).
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/board-filter-smoke.mjs [--only <regex>] [--keep] [--help]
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

const SLUG = "sorted";
const phone = (width) => ({
  width,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
});
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };

/** Until `fn` holds in the page, or an error saying what never came. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...given)) return;
  throw new Error(`never saw ${what}`);
}

/** Until every column's head says two numbers, and as many as it has cards. */
const filtered = (page) =>
  until(
    page,
    () => {
      const heads = [...document.querySelectorAll(".todou-group-count")];
      return (
        heads.length > 0 &&
        heads.every((one) => / \/ /.test(one.textContent)) &&
        document.querySelectorAll("[data-sweep-key]").length > 0
      );
    },
    "a board under its filter",
  );

/**
 * Each column's head: what is in it from left to right (from top to bottom
 * where the column is folded), and what of it runs into the next thing.
 */
const heads = (page) =>
  evaluate(page, () =>
    [...document.querySelectorAll('[data-testid^="column-"]')].map((column) => {
      const head = column.querySelector(".todou-status-heading");
      const count = head.querySelector(".todou-group-count");
      const folded = column.hasAttribute("data-folded");
      const words = document.createRange();
      const name = document
        .createTreeWalker(head.querySelector("h2"), NodeFilter.SHOW_TEXT)
        .nextNode();
      words.selectNodeContents(name.parentElement);
      const box = (at) => {
        const r = at.getBoundingClientRect();
        return folded ? [r.top, r.bottom] : [r.left, r.right];
      };
      // The name is cut short where it has no room, by its own box.
      const parts = [
        ["name", box(name.parentElement)],
        ["count", box(count)],
        ...[...head.querySelectorAll("button")]
          .filter((one) => one.checkVisibility() && !one.closest("h2"))
          .map((one) => [one.ariaLabel, box(one)]),
      ].sort((a, b) => a[1][0] - b[1][0]);
      const edge = box(column);
      return {
        folded,
        status: name.data,
        says: count.textContent,
        lines: count.getClientRects().length,
        across: Math.round(
          folded
            ? count.getBoundingClientRect().width
            : count.getBoundingClientRect().height,
        ),
        run: parts.flatMap(([what, [from, to]], i) =>
          (i > 0 && from < parts[i - 1][1][1] - 0.5) ||
          to > edge[1] + 0.5 ||
          from < edge[0] - 0.5
            ? [`${what} ${Math.round(from)}-${Math.round(to)}`]
            : [],
        ),
      };
    }),
  );

const roomFor = (folded) => async (page) => {
  await filtered(page);
  // Where a mouse is over a head it has its box and its button to fold too.
  const at = await evaluate(page, () => {
    const box = document
      .querySelector(".todou-status-heading")
      .getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await sleep(200);
  const saw = (await heads(page)).filter((one) => one.folded === folded);
  return {
    ok:
      saw.length > 0 &&
      saw.every(
        ({ says, lines, across, run }) =>
          /^\d+ \/ \d+$/.test(says) &&
          lines === 1 &&
          across < 24 &&
          run.length === 0,
      ),
    saw: saw.map(
      ({ status, says, across, run }) =>
        `${status} ${says} ${across}px${run.length ? ` RUNS ${run}` : ""}`,
    ),
  };
};
const CROWDED = {
  "wider-than-its-room": {
    css: ".todou-group-count{padding-inline:140px!important}",
  },
  "on-two-lines": {
    css: ".todou-group-count{white-space:normal!important;width:3ch}",
  },
};

/** Each part of the list's bar, by its name, and the words it shows. */
const bar = (page) =>
  evaluate(page, () =>
    Object.fromEntries(
      [
        ...document.querySelectorAll(
          '[role="toolbar"][aria-label="Issues"] button',
        ),
      ].flatMap((button) => {
        const name = button.getAttribute("aria-label") ?? button.innerText;
        return button.checkVisibility({ visibilityProperty: true })
          ? [[name.trim(), button.innerText.trim()]]
          : [];
      }),
    ),
  );

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    // What asks for the least room, beside the sidebar (T-1187).
    name: "the-list-says-its-filters-in-words",
    viewport: { ...DESKTOP, width: 1100 },
    path: "",
    run: async (page) => {
      await until(
        page,
        () => document.querySelector("[data-return-id]") !== null,
        "the list",
      );
      await sleep(300);
      const saw = await bar(page);
      return {
        ok:
          ["Status", "Labels", "Assignee"].every(
            (name) => saw[name] === name,
          ) &&
          saw.Sort === "" &&
          saw["Mark all read in this project"] === "",
        saw,
      };
    },
    faults: {
      "as-wide-as-its-words": {
        css: 'button[aria-label^="Mark all read"]{min-width:140px}',
      },
    },
  },
  {
    name: "room-on-a-phone",
    viewport: phone(390),
    run: roomFor(false),
    faults: CROWDED,
  },
  {
    name: "room-on-a-small-phone",
    viewport: phone(320),
    run: roomFor(false),
    faults: CROWDED,
  },
  {
    name: "room-in-the-narrowest-column",
    viewport: DESKTOP,
    narrow: true,
    run: roomFor(false),
    faults: CROWDED,
  },
  {
    name: "room-on-a-folded-column",
    viewport: DESKTOP,
    folded: true,
    run: roomFor(true),
    faults: {
      "longer-than-the-strip": {
        css: ".todou-group-count{padding-inline:400px!important}",
      },
    },
  },
  {
    name: "a-scrolled-column-shows-what-is-left",
    viewport: DESKTOP,
    search: "",
    run: async (page) => {
      const TODO = '[data-testid="column-Todo"] .todou-board-cards';
      await until(
        page,
        (list) => document.querySelector(list)?.scrollHeight > 1500,
        "a long column",
        TODO,
      );
      const scrolled = await evaluate(
        page,
        (list) => {
          const el = document.querySelector(list);
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        },
        TODO,
      );
      await sleep(300);
      await evaluate(page, () =>
        [...document.querySelectorAll('[role="toolbar"] button')]
          .find((one) => one.innerText.trim() === "Labels")
          .click(),
      );
      await until(
        page,
        () => document.querySelector('[role="option"]') !== null,
        "the labels",
      );
      await evaluate(page, () =>
        [...document.querySelectorAll('[role="option"]')]
          .find((one) => /rare/.test(one.textContent))
          .click(),
      );
      await filtered(page);
      await sleep(300);
      const saw = await evaluate(
        page,
        (list) => {
          const el = document.querySelector(list);
          const view = el.getBoundingClientRect();
          return {
            top: Math.round(el.scrollTop),
            seen: [...el.querySelectorAll("[data-sweep-key]")].filter((one) => {
              const at = one.getBoundingClientRect();
              return at.top >= view.top - 1 && at.bottom <= view.bottom + 1;
            }).length,
          };
        },
        TODO,
      );
      return {
        ok: scrolled > 500 && saw.top === 0 && saw.seen === 2,
        saw: { scrolled, ...saw },
      };
    },
    faults: {
      "as-long-as-it-was": {
        css: ".todou-board-cards>li[aria-hidden]{height:4000px!important}",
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
  const { id: me } = await call("GET", "/me");
  const { id: project } = await call("POST", "/projects", {
    slug: SLUG,
    name: "Sorted",
    description: "",
  });
  const P = `/projects/${SLUG}`;
  const { id: common } = await call("POST", `${P}/labels`, {
    name: "common",
    color: "#ef4444",
  });
  const { id: rare } = await call("POST", `${P}/labels`, {
    name: "rare",
    color: "#22c55e",
  });
  const statuses = await call("GET", `${P}/statuses`);
  const id = (name) => statuses.find((one) => one.name === name).id;
  const cards = async (status, count) => {
    for (let i = 0; i < count; i++)
      await call("POST", `${P}/issues`, {
        title: `Card ${i + 1} of ${status}`,
        body: "",
        status_id: id(status),
        label_ids: [...(i % 3 === 0 ? [] : [common]), ...(i < 2 ? [rare] : [])],
      });
  };
  await cards("Todo", 34);
  await cards("Ready to Ship", 12);
  return { cookie, me, project, common, folded: id("Ready to Ship") };
}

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
        ...Object.entries({
          ...(test.narrow && {
            [`todou:board-width:v1:${fixture.me}`]: "narrow",
          }),
          ...(test.folded && {
            [`todou:board-folds:v1:${fixture.me}:${fixture.project}`]:
              JSON.stringify([fixture.folded]),
          }),
        }).map(
          ([key, value]) =>
            `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`,
        ),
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
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}${test.path ?? `/board${test.search ?? `?label=${fixture.common}`}`}`,
      );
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
      `node scripts/board-filter-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "board-filter-smoke-",
      keep: args.keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      // A headless window has no mouse, and what has none has no buttons to
      // come up under one.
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
    console.error(`board-filter-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`board-filter-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
