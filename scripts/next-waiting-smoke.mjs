#!/usr/bin/env node
/**
 * The way from one card that waits on the reader to the next (T-1189), walked
 * as they walk it: a question answered, the spec after it approved, the
 * question after that answered, each opened from the toast the one before
 * left, on a phone and in a window the inbox does not stand in. Beside the
 * inbox there is no such toast: its next row is there.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red. Each run has a project of
 * its own, since what it does is done for good.
 *
 * Usage: node scripts/next-waiting-smoke.mjs [--only <regex>] [--keep] [--help]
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

const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1 };
const WIDE = { width: 1700, height: 900, deviceScaleFactor: 1 };

/** Until `fn` answers with something, which is what it saw. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(50)) {
    const saw = await evaluate(page, fn, ...given);
    if (saw) return saw;
  }
  throw new Error(`never saw ${what}`);
}

/** A press where a finger or a mouse would land, on what is really there. */
async function press(page, { x, y }) {
  if (page.touch) {
    await page.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await page.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    return;
  }
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      clickCount: 1,
    });
}

/** The middle of the button of that name, brought into view. */
const button = (page, name) =>
  until(
    page,
    (name) => {
      const found = [...document.querySelectorAll("button")].find(
        (one) =>
          one.innerText.trim() === name &&
          one.checkVisibility() &&
          !one.disabled &&
          one.ariaDisabled !== "true",
      );
      if (found === undefined) return null;
      found.scrollIntoView({ block: "center", behavior: "instant" });
      const { left, top, width, height } = found.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    },
    name,
    name,
  );

const at = (page, path) =>
  until(page, (path) => location.pathname === path, path, path);

/** Picks the first option of the question that waits, and sends it. */
async function answer(page) {
  await until(
    page,
    () => {
      const label = document.querySelector("[data-option-row] label");
      label?.click();
      return label !== null;
    },
    "a question to answer",
  );
  await press(page, await button(page, "Submit answers"));
  await until(
    page,
    () => /Answered by/.test(document.body.innerText),
    "the answer taken",
  );
}

async function approve(page) {
  await press(page, await button(page, "Finish review"));
  await press(page, await button(page, "Approve"));
}

/** The toast and the link in it, once they stand still. */
async function toast(page, wait = 2_000) {
  // A toast comes up where the last one stood and then moves off the Comment
  // button of the page it is on, so one look does not say where to press.
  let before = null;
  for (const end = Date.now() + wait; ; await sleep(60)) {
    const saw = await evaluate(page, () => {
      const toast = document.querySelector("[data-sonner-toast]");
      const link = toast?.querySelector("a[href]");
      if (link == null) return null;
      const { left, top, width, height } = link.getBoundingClientRect();
      const x = left + width / 2;
      const y = top + height / 2;
      const over = document.elementFromPoint(x, y);
      // The button orz draws for a toast's action, put in the link's place for
      // as long as it takes to read it.
      const look = (el) => {
        const { width, height } = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return [
          ...["backgroundColor", "color", "borderRadius", "fontSize"].map(
            (name) => style[name],
          ),
          style.fontWeight,
          style.textDecorationLine,
          Math.round(width),
          Math.round(height),
        ].join(" ");
      };
      const own = look(link);
      const action = document.createElement("button");
      action.className = link.className;
      action.dataset.button = "";
      action.dataset.action = "";
      action.textContent = link.textContent;
      link.replaceWith(action);
      const orz = look(action);
      action.replaceWith(link);
      return {
        says: toast.querySelector("[data-title]").textContent,
        link: link.textContent,
        href: link.getAttribute("href"),
        x,
        y,
        height: Math.round(height),
        seen: over !== null && link.contains(over),
        own,
        orz,
      };
    });
    const still = before !== null && saw?.x === before.x && saw.y === before.y;
    if ((saw?.seen && still) || Date.now() > end) return saw;
    before = saw;
  }
}

/** Looks as the action of any toast does, and is there to press. */
const drawn = (saw) => saw?.seen && saw.height >= 24 && saw.own === saw.orz;

const walk = async (page, { slug, first, spec, last }) => {
  const saw = [];
  const path = (number) => `/projects/${slug}/issues/${number}`;
  await answer(page);
  saw.push(await toast(page));
  if (!drawn(saw[0])) return { ok: false, saw };
  await press(page, saw[0]);
  await at(page, `${path(spec)}/spec`);
  await approve(page);
  await at(page, path(spec));
  saw.push(await toast(page));
  if (!drawn(saw[1])) return { ok: false, saw };
  await press(page, saw[1]);
  await at(page, path(last));
  // On its question, which is what waits there.
  const asked = await until(
    page,
    () => {
      const box = document
        .querySelector("[data-option-row]")
        ?.getBoundingClientRect();
      return box && box.top > 0 && box.bottom < innerHeight ? "in sight" : null;
    },
    "the question in sight",
  );
  await answer(page);
  saw.push(await toast(page, 800));
  return {
    ok:
      saw[0].says === "Answered 1 question" &&
      saw[0].link === `Next: #${spec}` &&
      saw[1].says === "Approved spec v1" &&
      saw[1].link === `Next: #${last}` &&
      asked === "in sight" &&
      // Nothing is left, and nothing is said of it.
      saw[2] === null,
    saw: [...saw, first],
  };
};

const FAULTS = {
  "no-toasts": { css: "[data-sonner-toaster]{display:none!important}" },
  "a-bare-link": {
    css: "[data-sonner-toast] a{background:none!important;height:auto!important}",
  },
};

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    name: "from-one-to-the-next",
    viewport: DESKTOP,
    run: walk,
    faults: FAULTS,
  },
  { name: "on-a-phone", viewport: PHONE, run: walk, faults: FAULTS },
  {
    name: "not-beside-the-inbox",
    viewport: WIDE,
    run: async (page, { slug, first }) => {
      await until(
        page,
        () => document.querySelector("[data-option-row]") !== null,
        "the card",
      );
      const beside = await evaluate(
        page,
        () => document.querySelector('[data-pane-collection="inbox"]') !== null,
      );
      await answer(page);
      const saw = await toast(page, 1_200);
      return { ok: beside && saw === null, saw: { beside, saw, slug, first } };
    },
    // Too narrow for both, so that the inbox is not there.
    faults: { "in-a-narrower-window": { viewport: DESKTOP } },
  },
];

async function api(stack) {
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
  return { request, token, login, cookie: () => cookie };
}

/**
 * A project with a question, a spec and a question, in that order down the
 * inbox. The others of its account are read by then, but what waits in them
 * waits still, so each run has the inbox to itself by muting those.
 */
async function seed({ request, token, login }, slug) {
  for (const { slug: other } of await request("GET", "/projects"))
    await request("PUT", `/projects/${other}/mute`, { mode: "forever" });
  await request("POST", "/projects", { slug, name: slug, description: "" });
  await request("POST", `/projects/${slug}/members`, { login, role: "writer" });
  const statuses = await request("GET", `/projects/${slug}/statuses`);
  const status_id = statuses.find((one) => one.name === "In Progress").id;
  const card = async (title) =>
    (
      await request("POST", `/projects/${slug}/issues`, {
        title,
        body: "",
        status_id,
      })
    ).number;
  const ask = (number) =>
    request(
      "POST",
      `/projects/${slug}/issues/${number}/comments`,
      {
        body: "Something to settle.",
        component: {
          type: "questions",
          questions: [
            {
              question: "Which way?",
              options: [{ label: "Left" }, { label: "Right" }],
            },
          ],
        },
      },
      token,
    );
  const [last, spec, first] = [
    await card("Asked first"),
    await card("Pushed"),
    await card("Asked last"),
  ];
  // The newest is at the top.
  await ask(last);
  await request(
    "POST",
    `/projects/${slug}/issues/${spec}/spec/push`,
    { files: [{ path: "design.md", body: "# Design\n\nWhat it says.\n" }] },
    token,
  );
  await ask(first);
  return { slug, first, spec, last };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, account, test, fault, slug, picture) {
  const cards = await seed(account, slug);
  const viewport = fault?.viewport ?? test.viewport;
  const cookie = account.cookie();
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport,
      cookie: {
        name: cookie.split("=")[0],
        value: cookie.slice(cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: fault?.css
        ? [
            `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
          ]
        : [],
    });
    page.touch = viewport.mobile === true;
    if (page.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(
        `${stack.webUrl}/projects/${slug}/issues/${cards.first}?from=inbox`,
      );
      return await test.run(page, cards);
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
      `node scripts/next-waiting-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "next-waiting-smoke-",
      keep: args.keep,
    });
    const account = await api(stack);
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
    // One at a time: they share the account whose inbox they go down.
    for (const [i, run] of runs.entries()) {
      const { ok, saw } = await once(
        browser,
        stack,
        account,
        run.test,
        run.fault,
        `run-${i}`,
        args.keep
          ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
          : undefined,
      );
      if (ok !== run.wanted) exitCode = 1;
      console.log(
        `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
      );
    }
  } catch (error) {
    exitCode = 2;
    console.error(`next-waiting-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`next-waiting-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
