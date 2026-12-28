#!/usr/bin/env node
/**
 * The questions of a comment on a phone (T-1183): their frame reaches the
 * sides and the foot of the comment's card, and the box for other words is one
 * line until it is entered. What only a browser can say of the second: neither
 * entering the box nor leaving it moves what is being pressed.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red. Nothing is sent, so they
 * share one card, several at a time.
 *
 * Usage: node scripts/question-card-smoke.mjs [--only <regex>] [--keep] [--help]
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

const phone = (width) => ({
  width,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
});
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1 };
const AT_ONCE = 3;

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
  } else {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: type === "mouseMoved" ? "none" : "left",
        clickCount: 1,
      });
  }
  await sleep(150);
}

async function key(page, name, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: name,
      code: name,
      windowsVirtualKeyCode: { Tab: 9 }[name],
      modifiers,
    });
  await sleep(80);
}

/** The frame against the card it is in, and the words of its first option. */
const frame = (page) =>
  evaluate(page, () => {
    const frame = document.querySelector(".todou-questions-card");
    const card = frame.closest(".orz-card");
    const words = frame.querySelector(".todou-question-option-text");
    const [f, c] = [frame, card].map((el) => el.getBoundingClientRect());
    const corners = (el) => {
      const style = getComputedStyle(el);
      return ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((at) =>
        Number.parseFloat(style[`border${at}Radius`]),
      );
    };
    const round = (n) => Math.round(n * 10) / 10;
    return {
      left: round(f.left - c.left),
      right: round(c.right - f.right),
      foot: round(c.bottom - f.bottom),
      frame: corners(frame),
      card: corners(card),
      words: round(words.getBoundingClientRect().width),
      over: document.documentElement.scrollWidth - innerWidth,
    };
  });

const flush = async (page) => {
  const saw = await frame(page);
  const ok =
    [saw.left, saw.right, saw.foot].every((gap) => Math.abs(gap) < 0.6) &&
    saw.frame.join() === [0, 0, saw.card[2], saw.card[3]].join() &&
    saw.over <= 0;
  return { ok, saw };
};

/** The box of one question, and the option of the next, as they stand. */
const stand = (page) =>
  evaluate(page, () => {
    const at = (el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return { x: left + 40, y: top + height / 2, top, width, height };
    };
    const [first, second] = document.querySelectorAll(".todou-question");
    const box = first.querySelector(".todou-question-editor");
    const field = box.querySelector("[role=textbox]");
    const option = second.querySelector("[data-option-row]");
    const line = Number.parseFloat(getComputedStyle(field).lineHeight);
    return {
      box: at(box),
      lines: Math.round((box.getBoundingClientRect().height - 16) / line),
      prompt: at(first.querySelector(".todou-question-prompt")).top,
      option: at(option),
      picked: option.hasAttribute("data-selected"),
      field: `${field.getAttribute("role")} ${field.getAttribute("aria-label")}`,
      inside: field === document.activeElement,
    };
  });

/** Brings both into the window, clear of what floats over its edges. */
const bring = (page) =>
  evaluate(page, () =>
    document
      .querySelector(".todou-question-editor")
      .scrollIntoView({ block: "center", behavior: "instant" }),
  );

/** In by a press, out by pressing the first answer of the next question. */
const entered = async (page) => {
  await bring(page);
  await sleep(150);
  const rest = await stand(page);
  await press(page, rest.box);
  const open = await stand(page);
  await press(page, open.option);
  const left = await stand(page);
  const still = (a, b) => Math.abs(a - b) < 0.6;
  const ok =
    rest.lines === 1 &&
    rest.box.height >= (page.touch ? 36 : 28) &&
    open.inside &&
    open.box.height - rest.box.height >= 10 &&
    still(open.box.top, rest.box.top) &&
    still(open.prompt, rest.prompt) &&
    left.picked &&
    still(left.option.top, open.option.top) &&
    still(left.box.height, open.box.height);
  const heights = [rest, open, left].map(({ box }) => Math.round(box.height));
  return {
    ok,
    saw: {
      heights,
      lines: rest.lines,
      picked: left.picked,
      moved: Math.round((left.option.top - open.option.top) * 10) / 10,
    },
  };
};

/** The same by Tab, there and back, with a word written. */
const byKeys = async (page) => {
  await bring(page);
  await evaluate(page, () =>
    document.querySelector(".todou-question [role=radio]").focus(),
  );
  await key(page, "Tab");
  const open = await stand(page);
  await page.send("Input.insertText", { text: "a third way" });
  await key(page, "Tab", 8);
  const left = await stand(page);
  const kept = await evaluate(
    page,
    () => document.querySelector("[role=textbox]").textContent,
  );
  return {
    ok:
      open.inside &&
      open.field === "textbox Other / additional thoughts" &&
      open.box.height >= 56 &&
      !left.inside &&
      left.box.height === open.box.height &&
      kept === "a third way",
    saw: { field: open.field, inside: open.inside, kept },
  };
};

const PHONE_FRAME = {
  "a-groove-of-its-own": {
    css: ".todou-questions-card{margin-inline:0!important}",
  },
  "room-under-it": { css: ".todou-questions-card{margin-bottom:0!important}" },
  "round-under-the-words": {
    css: ".todou-questions-card{border-radius:12px!important}",
  },
};
const BOX = {
  "three-lines-at-rest": {
    css: ".todou-question-editor{min-height:5.5rem!important}",
  },
  "closes-when-left": {
    css: ".todou-question-editor:not(:focus-within){min-height:0!important}",
  },
  "never-opens": { css: ".todou-question-editor{min-height:0!important}" },
};

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    name: "to-the-edges-390",
    viewport: phone(390),
    run: flush,
    faults: PHONE_FRAME,
  },
  { name: "to-the-edges-320", viewport: phone(320), run: flush, faults: {} },
  {
    // Where a comment has room for it, a frame stands inside the card's edge.
    name: "inside-the-card-1280",
    viewport: DESKTOP,
    run: async (page) => {
      const saw = await frame(page);
      return {
        ok:
          [saw.left, saw.right, saw.foot].every((gap) => gap >= 12) &&
          new Set(saw.frame).size === 1,
        saw,
      };
    },
    faults: { "as-on-a-phone": { viewport: phone(700) } },
  },
  {
    // The balloon hangs from the words, a box of its own at every width.
    name: "a-balloon-in-luna-desk",
    viewport: phone(390),
    theme: "luna-desk",
    run: async (page) => {
      const saw = await frame(page);
      return {
        ok:
          [saw.left, saw.right].every((gap) => gap >= 8) &&
          saw.foot > 0 &&
          saw.frame.every((corner) => corner > 0),
        saw,
      };
    },
    faults: { "to-the-edges": { theme: undefined } },
  },
  {
    name: "one-line-until-entered-touch",
    viewport: phone(390),
    run: entered,
    faults: BOX,
  },
  {
    name: "one-line-until-entered-mouse",
    viewport: DESKTOP,
    run: entered,
    faults: { "closes-when-left": BOX["closes-when-left"] },
  },
  {
    name: "by-the-keyboard",
    viewport: DESKTOP,
    run: byKeys,
    faults: {
      "hidden-until-pressed": {
        css: ".todou-question-editor:not(.todou-question-editor--entered){visibility:hidden}",
      },
    },
  },
];

/** A card whose questions an agent asked, as a visitor finds it. */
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
  const slug = "asked";
  await request("POST", "/projects", { slug, name: slug, description: "" });
  await request("POST", `/projects/${slug}/members`, { login, role: "writer" });
  const { number } = await request("POST", `/projects/${slug}/issues`, {
    title: "What waits here",
    body: "",
  });
  await request(
    "POST",
    `/projects/${slug}/issues/${number}/comments`,
    {
      body: "Something to settle.",
      component: {
        type: "questions",
        questions: ["Which way?", "How far?", "How fast?"].map((question) => ({
          question,
          options: [
            { label: "As it is now", description: "Nothing moves." },
            { label: "Another way" },
          ],
        })),
      },
    },
    token,
  );
  return { cookie, path: `/projects/${slug}/issues/${number}` };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, { cookie, path }, test, fault, picture) {
  const { viewport, theme, css } = { ...test, ...fault };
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
        theme &&
          `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ theme, mode: "light" }))})`,
        css &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    page.touch = viewport.mobile === true;
    if (page.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${path}`);
      // The editors are up, the letters are in and nothing moves any more.
      await until(
        page,
        async (theme) => {
          await document.fonts.ready;
          const fields = document.querySelectorAll(
            ".todou-question-editor [role=textbox]",
          );
          if (fields.length !== 3) return false;
          if (theme && document.documentElement.dataset.theme !== theme)
            return false;
          const at = () => fields[2].getBoundingClientRect().top;
          const before = at();
          await new Promise((done) => setTimeout(done, 250));
          return at() === before;
        },
        "the questions",
        theme ?? null,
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
      `node scripts/question-card-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ") || "none"})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "question-card-smoke-",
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
    console.error(`question-card-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`question-card-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
