#!/usr/bin/env node
/**
 * The sidebar from one page to the next (T-1186): a spec opened from its card
 * and a person opened from there keep it, the same one in the same place, and
 * a spec has it only where it gives no width away for it, its way back whole
 * beside it. And of the person's page: their cards stand on the face of their
 * module, in line with its title, and nothing moves as they come in.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red. Nothing is written, so they
 * share one card, several at a time.
 *
 * Usage: node scripts/kept-sidebar-smoke.mjs [--only <regex>] [--keep] [--help]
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

const window = (width) => ({ width, height: 900, deviceScaleFactor: 1 });
const AT_ONCE = 3;

/** Until `fn` answers with something, which is what it saw. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(50)) {
    const saw = await evaluate(page, fn, ...given);
    if (saw) return saw;
  }
  throw new Error(`never saw ${what}`);
}

/** The sidebar and the page beside it, as they are drawn. */
const frame = (page) =>
  evaluate(page, () => {
    const at = (el) => {
      if (!el?.checkVisibility()) return null;
      const { x, y, width } = el.getBoundingClientRect();
      return [x, y, width].map(Math.round).join(" ");
    };
    const sidebar = document.querySelector("nav[aria-label=Home]");
    const main = document.querySelector("main").getBoundingClientRect();
    return {
      sidebar: at(sidebar),
      same: sidebar?.__probe === true,
      from: Math.round(main.x),
      main: Math.round(main.width),
    };
  });

const PROBE = () => {
  const sidebar = document.querySelector("nav[aria-label=Home]");
  if (!sidebar?.checkVisibility()) return false;
  sidebar.__probe = true;
  return true;
};

const SPEC = "main .todou-spec-document";
const PERSON = "main .todou-user-profile-identity h1";

/** Presses the first link to `href`, and waits for `there`. */
async function follow(page, href, there) {
  await until(
    page,
    (href) => {
      const link = [
        ...document.querySelectorAll(`main a[href^="${href}"]`),
      ].find((one) => one.checkVisibility());
      link?.click();
      return link !== undefined;
    },
    href,
    href,
  );
  await until(
    page,
    (there) => document.querySelector(there) !== null,
    there,
    there,
  );
  await sleep(300);
}

/** From the card to what `href` opens, the sidebar being the one it was. */
const keeps = (href, there) => async (page, card) => {
  await until(page, PROBE, "the sidebar beside the card");
  const before = await frame(page);
  await follow(page, href(card), there);
  const after = await frame(page);
  return {
    ok:
      after.same && after.sidebar !== null && after.sidebar === before.sidebar,
    saw: { before, after },
  };
};
const GONE = {
  "drawn-anew": {
    script: `addEventListener("click",()=>setTimeout(()=>{for(const one of document.querySelectorAll("nav[aria-label=Home]"))delete one.__probe},100),true)`,
  },
  "taken-away": {
    css: ":root:not(:has(main .todou-issue-header)) nav[aria-label=Home]{display:none}",
  },
};

/** Their cards: the title of the module, and the words of the first row. */
const cards = (page) =>
  evaluate(page, () => {
    const list = document.querySelector("main .todou-issue-rows");
    const card = list.closest(".orz-card");
    const [title, words, box] = [
      card.querySelector("h2"),
      list.querySelector(".todou-issue-row-title"),
      card,
    ].map((el) => el.getBoundingClientRect());
    const style = getComputedStyle(list);
    return {
      title: Math.round((title.left - box.left) * 10) / 10,
      words: Math.round((words.left - box.left) * 10) / 10,
      ground: style.backgroundColor,
      edge: style.boxShadow,
    };
  });

/** The first rows and the page, whether their words are in or on the way. */
const rows = (page) =>
  evaluate(page, () => ({
    main: Math.round(document.querySelector("main").getBoundingClientRect().x),
    rows: [...document.querySelectorAll("main .todou-issue-row")]
      .slice(0, 3)
      .map((row) => {
        const { x, y, width, height } = row.getBoundingClientRect();
        return [x, y, width, height].map(Math.round).join(" ");
      }),
    waits: document.querySelectorAll("main .todou-issue-row .orz-skeleton")
      .length,
  }));

/** Every read is held until the page says `letGo()`. */
const HELD = `{const get=window.fetch;const gate=new Promise((go)=>{window.letGo=go});window.fetch=async(...a)=>{if(/\\/api\\//.test(String(a[0]?.url??a[0])))await gate;return get(...a)}}`;

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    name: "from-a-card-to-its-spec",
    viewport: window(1420),
    run: keeps(({ path }) => `${path}/spec`, SPEC),
    faults: GONE,
  },
  {
    name: "from-a-card-to-a-person",
    viewport: window(1300),
    run: keeps(() => "/users/", PERSON),
    faults: GONE,
  },
  {
    // Too narrow for both, the window is all the spec's.
    name: "a-spec-gives-no-width-away",
    viewport: window(1300),
    at: ({ path }) => `${path}/spec`,
    run: async (page) => {
      await until(
        page,
        (at) => document.querySelector(at) !== null,
        SPEC,
        SPEC,
      );
      const saw = await frame(page);
      // Where the page starts, as the sidebar's own words come in later.
      return { ok: saw.from < 200 && saw.main === 1152, saw };
    },
    faults: { "where-both-fit": { viewport: window(1420) } },
  },
  {
    // Its pages are wider, and leave no gutter beside the sidebar.
    name: "the-way-back-is-whole-in-luna-desk",
    viewport: window(1500),
    script: `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ theme: "luna-desk", mode: "light" }))})`,
    at: ({ path }) => `${path}/spec`,
    run: async (page) => {
      await until(
        page,
        (at) => document.querySelector(at) !== null,
        SPEC,
        SPEC,
      );
      await sleep(400);
      const saw = await until(
        page,
        () => {
          const icon = document.querySelector("main svg.lucide-arrow-left");
          const sidebar = document.querySelector("nav[aria-label=Home]");
          if (icon === null || !sidebar?.checkVisibility()) return null;
          const { left, top, height } = icon.getBoundingClientRect();
          const over = document.elementFromPoint(left + 2, top + height / 2);
          return {
            left: Math.round(left),
            sidebar: Math.round(sidebar.getBoundingClientRect().right),
            seen: icon.closest("a, button").contains(over),
          };
        },
        "the way back beside the sidebar",
      );
      return { ok: saw.seen && saw.left >= saw.sidebar, saw };
    },
    faults: {
      "hung-over-the-sidebar": {
        css: ".todou-return-link--with-ref{margin-left:-3rem!important}",
      },
    },
  },
  {
    name: "their-cards-stand-on-the-module",
    viewport: window(1280),
    at: ({ person }) => `/users/${person}`,
    run: async (page) => {
      await until(
        page,
        () => document.querySelector("main .todou-issue-row a") !== null,
        "their cards",
      );
      const saw = await cards(page);
      return {
        ok:
          Math.abs(saw.title - saw.words) < 0.6 &&
          saw.ground === "rgba(0, 0, 0, 0)" &&
          !/\d/.test(saw.edge.replaceAll(/rgba?\([^)]*\)|\b0px|\b0\b/g, "")),
        saw,
      };
    },
    faults: {
      "set-in": { css: ".todou-issue-rows{margin-inline:0!important}" },
      "in-a-groove": {
        css: ".todou-issue-rows{background:#ddd!important;box-shadow:inset 0 0 0 5px #ccc!important}",
      },
    },
  },
  {
    name: "nothing-moves-as-they-come-in",
    viewport: window(1280),
    at: ({ person }) => `/users/${person}`,
    script: HELD,
    run: async (page) => {
      const held = await until(
        page,
        () => document.querySelectorAll("main .todou-issue-row").length >= 3,
        "the placeholder",
      ).then(() => rows(page));
      await evaluate(page, () => window.letGo());
      await until(
        page,
        () => document.querySelectorAll("main .todou-issue-row a").length >= 3,
        "their cards",
      );
      await sleep(300);
      const landed = await rows(page);
      return {
        ok:
          held.waits > 0 &&
          landed.waits === 0 &&
          held.main === landed.main &&
          held.rows.join() === landed.rows.join(),
        saw: { held, landed },
      };
    },
    faults: {
      "a-lower-placeholder": {
        css: ".todou-issue-row[data-loading]{padding-block:3px!important}",
      },
    },
  },
];

/** A card with a spec, and the agent who pushed it, who is on two more. */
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
  const slug = "kept";
  await request("POST", "/projects", { slug, name: slug, description: "" });
  await request("POST", `/projects/${slug}/members`, { login, role: "writer" });
  const numbers = [];
  for (const title of ["One more", "Another", "What has a spec"])
    numbers.push(
      (
        await request("POST", `/projects/${slug}/issues`, {
          title,
          body: "",
          assignee_ids: [agent.id],
        })
      ).number,
    );
  const path = `/projects/${slug}/issues/${numbers.at(-1)}`;
  await request(
    "POST",
    `${path}/spec/push`,
    { files: [{ path: "design.md", body: "# Design\n\nWhat it says.\n" }] },
    token,
  );
  return { cookie, path, person: login };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, card, test, fault, picture) {
  const {
    viewport,
    css,
    script,
    at = ({ path }) => path,
  } = {
    ...test,
    ...fault,
  };
  const { cookie } = card;
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport,
      cookie: {
        name: cookie.split("=")[0],
        value: cookie.slice(cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        script,
        css &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${at(card)}`);
      return await test.run(page, card);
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
      `node scripts/kept-sidebar-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ") || "none"})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "kept-sidebar-smoke-",
      keep: args.keep,
    });
    const card = await seed(stack);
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
    const waiting = runs.values();
    const work = async () => {
      for (const run of waiting) {
        const { ok, saw } = await once(
          browser,
          stack,
          card,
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
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } catch (error) {
    exitCode = 2;
    console.error(`kept-sidebar-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`kept-sidebar-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
