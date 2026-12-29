#!/usr/bin/env node
/**
 * What only a real browser can say about the comments on a spec, drawn as the
 * card's timeline draws them (T-1282): a bubble keeps its width whatever is
 * in it, and so does the sheet it is on a phone; a long one in the page stops
 * and scrolls, its cut edge faded; a file opened from a bubble leaves the
 * bubble where it was; and in a source file, which makes its slots late, a
 * card's title is whole and the comments far off wait to be drawn.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/spec-comment-smoke.mjs [--only <regex>] [--keep] [--help]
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
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const SLUG = "said";
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const PARAGRAPHS = 60;
/** Of the card the comments name. One cut short ends in `…`. */
const TITLE = "Icons for each status";
/** The line of the source a paragraph is on. */
const lineOf = (paragraph) => 1 + 2 * paragraph;

/** Until `fn` answers with something, which is what it saw. */
async function until(page, fn, what, ...given) {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(50)) {
    const saw = await evaluate(page, fn, ...given);
    if (saw) return saw;
  }
  throw new Error(`never saw ${what}`);
}

/** The comments on the paragraph that has the `nth` count, once drawn. */
async function openBubble(page, nth) {
  await until(
    page,
    (nth) => document.querySelectorAll("[data-annotation-ui]").length > nth,
    "the counts beside the text",
    nth,
  );
  await evaluate(
    page,
    (nth) => {
      const count = document.querySelectorAll("[data-annotation-ui]")[nth];
      count.scrollIntoView({ block: "center" });
      count.click();
    },
    nth,
  );
  await until(
    page,
    () =>
      document.querySelector("[role=dialog] .todou-spec-thread-body a") !==
      null,
    "a comment in its bubble",
  );
  await sleep(400);
}

async function openSource(page) {
  await until(
    page,
    () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent.trim() === "Source")
        ?.click() === undefined &&
      document.querySelector(
        "diffs-container .todou-spec-thread-body .orz-markdown a",
      ) !== null,
    "a comment in the source",
  );
  await sleep(600);
}

/** The bubble or the sheet, and whatever in it stands out past its side. */
const keepsItsWidth = async (page) => {
  await openBubble(page, 0);
  const saw = await evaluate(page, () => {
    const surface = document.querySelector("[role=dialog]");
    const body = surface.querySelector(".todou-spec-thread-body");
    const { left, right, width } = surface.getBoundingClientRect();
    const edge = body.getBoundingClientRect().right + 1;
    /** Not one that a box in the comment scrolls or cuts for itself. */
    const free = (el) => {
      for (let up = el.parentElement; up !== body; up = up.parentElement)
        if (getComputedStyle(up).overflowX !== "visible") return false;
      return true;
    };
    return {
      width: Math.round(width),
      left: Math.round(left),
      right: Math.round(innerWidth - right),
      page: document.documentElement.scrollWidth - innerWidth,
      out: [...body.querySelectorAll("*")]
        .filter((el) => el.getBoundingClientRect().right > edge && free(el))
        .map((el) => el.tagName),
    };
  });
  return {
    ok:
      saw.width <= 408 &&
      saw.left >= 0 &&
      saw.right >= 0 &&
      saw.page <= 0 &&
      saw.out.length === 0,
    saw,
  };
};
const WIDTH_FAULTS = {
  "words-that-do-not-break": {
    css: ".todou-spec-thread-body *{overflow-wrap:normal!important;word-break:normal!important}",
  },
  "a-table-as-wide-as-it-likes": {
    css: ".todou-spec-thread-body .orz-markdown *{overflow-x:visible!important;max-width:none!important}",
  },
};

const long = (page) =>
  evaluate(page, () => {
    const body = [
      ...document.querySelectorAll(
        ".todou-spec-thread-card .todou-spec-thread-body",
      ),
    ].at(-1);
    return {
      height: Math.round(body.getBoundingClientRect().height),
      all: body.scrollHeight,
      faded: getComputedStyle(body).maskImage !== "none",
      reached: body.tabIndex === 0,
    };
  });

/** `run` says whether the case holds, and what it saw. */
const CASES = [
  {
    name: "a-bubble-keeps-its-width",
    viewport: DESKTOP,
    run: keepsItsWidth,
    faults: WIDTH_FAULTS,
  },
  {
    name: "a-sheet-keeps-its-width",
    viewport: PHONE,
    run: keepsItsWidth,
    faults: WIDTH_FAULTS,
  },
  {
    name: "a-long-one-scrolls-in-the-page",
    viewport: DESKTOP,
    run: async (page) => {
      await until(
        page,
        () =>
          document.querySelector(
            ".todou-spec-thread-card .todou-spec-thread-body[data-more]",
          ) !== null,
        "a comment with more under it",
      ).catch(() => {});
      const begun = await long(page);
      await evaluate(page, () => {
        const bodies = document.querySelectorAll(
          ".todou-spec-thread-card .todou-spec-thread-body",
        );
        bodies[bodies.length - 1].scrollTop = 1e6;
      });
      await sleep(200);
      const ended = await long(page);
      return {
        ok:
          begun.height <= 384 &&
          begun.all > 800 &&
          begun.faded &&
          begun.reached &&
          !ended.faded,
        saw: { begun, ended },
      };
    },
    faults: {
      "as-long-as-it-is": {
        css: ".todou-spec-thread-body{max-height:none!important}",
      },
      "cut-clean": {
        css: ".todou-spec-thread-body{mask-image:none!important}",
      },
    },
  },
  {
    name: "a-file-opens-over-its-bubble",
    viewport: DESKTOP,
    run: async (page) => {
      await openBubble(page, 1);
      const at = await evaluate(page, () => {
        const name = document.querySelector(
          "[role=dialog] .todou-spec-thread-body a[href*='/attachments/']",
        );
        const { left, top, width, height } = name.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
      });
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await page.send("Input.dispatchMouseEvent", {
          type,
          ...at,
          button: type === "mouseMoved" ? "none" : "left",
          clickCount: 1,
        });
      await until(
        page,
        () => document.querySelector(".orz-attachment-viewer") !== null,
        "the viewer",
      );
      await sleep(400);
      for (const type of ["keyDown", "keyUp"])
        await page.send("Input.dispatchKeyEvent", {
          type,
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
        });
      await until(
        page,
        () => document.querySelector(".orz-attachment-viewer") === null,
        "the viewer gone",
      );
      await sleep(300);
      const saw = await evaluate(page, () => ({
        bubble:
          document.querySelector("[role=dialog] .todou-spec-thread-body") !==
          null,
        focus: document.activeElement.textContent.trim().slice(0, 20),
      }));
      return { ok: saw.bubble && saw.focus === "run.log", saw };
    },
    faults: {
      "closed-as-the-focus-leaves": {
        rewrite: {
          module: "src/components/spec/comments-sheet.tsx",
          from: "event.preventDefault()",
          to: "void 0",
        },
      },
    },
  },
  {
    name: "a-title-is-whole-in-the-source",
    viewport: DESKTOP,
    run: async (page) => {
      await openSource(page);
      const saw = await evaluate(page, () =>
        [...document.querySelectorAll("diffs-container [data-ref-title]")].map(
          (title) => title.innerText,
        ),
      );
      return {
        ok: saw.length > 0 && saw.every((title) => title === TITLE),
        saw: saw.slice(0, 2),
      };
    },
    faults: {
      "drawn-before-it-has-a-slot": {
        rewrite: {
          module: "src/components/spec/annotation-body.tsx",
          from: "if (isUnslotted(el))",
          to: "if (false)",
        },
      },
    },
  },
  {
    name: "far-ones-wait-in-the-source",
    viewport: DESKTOP,
    run: async (page) => {
      await openSource(page);
      const drawn = () =>
        evaluate(page, () => {
          const bodies = [
            ...document.querySelectorAll(
              "diffs-container .todou-spec-thread-body",
            ),
          ];
          const is = (body) => body.querySelector(".orz-markdown") !== null;
          const seen = bodies.filter((body) => {
            const { top, bottom } = body.getBoundingClientRect();
            return bottom > 0 && top < innerHeight;
          });
          return {
            all: bodies.length,
            drawn: bodies.filter(is).length,
            seen: seen.length,
            seenDrawn: seen.filter(is).length,
          };
        });
      const top = await drawn();
      await evaluate(page, () =>
        scrollTo({ top: document.body.scrollHeight, behavior: "instant" }),
      );
      await sleep(500);
      const foot = await drawn();
      return {
        ok:
          top.drawn < top.all / 2 &&
          top.seenDrawn === top.seen &&
          foot.seen > 0 &&
          foot.seenDrawn === foot.seen,
        saw: { top, foot },
      };
    },
    faults: {
      "all-at-once": {
        rewrite: {
          module: "src/components/spec/annotation-body.tsx",
          from: "rootMargin:",
          to: "rootMargin: '100000px', was:",
        },
      },
      "never-again": {
        rewrite: {
          module: "src/components/spec/annotation-body.tsx",
          from: "entry.isIntersecting",
          to: "false",
        },
      },
    },
  },
];

/** A card whose spec has a comment on most of its paragraphs. */
async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, token) => {
    const form = body instanceof FormData;
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        ...(form ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : { cookie }),
      },
      body: form || body === undefined ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  await call("POST", "/projects", { slug: SLUG, name: "Said" });
  const login = "claude-agent";
  const agent = await call("POST", "/agents", { login, display_name: login });
  await call("POST", `/projects/${SLUG}/members`, { login, role: "writer" });
  const { token } = await call("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  });
  const card = async (title) =>
    (await call("POST", `/projects/${SLUG}/issues`, { title, body: "" }))
      .number;
  const named = await card(TITLE);
  const number = await card("A card with a spec");
  const file = new FormData();
  file.append(
    "file",
    new Blob(["one\ntwo\n"], { type: "text/plain" }),
    "run.log",
  );
  file.append("issue_number", String(number));
  const log = await call("POST", `/projects/${SLUG}/attachments`, file);
  await call("POST", `/projects/${SLUG}/issues/${number}/spec/push`, {
    files: [
      {
        path: "design.md",
        body: `# Design\n\n${Array.from({ length: PARAGRAPHS }, (_, i) => `Paragraph ${i + 1} of the design.`).join("\n\n")}\n`,
      },
    ],
  });
  const plain = `See #${named}, then [run.log](/api/projects/${SLUG}/attachments/${log.id}/download/run.log).\n\n- one\n- two`;
  const wide = [
    plain,
    `| ${Array.from({ length: 12 }, (_, i) => `column ${i + 1}`).join(" | ")} |\n|${"---|".repeat(12)}\n| ${Array.from({ length: 12 }, (_, i) => `value-${i + 1}`).join(" | ")} |`,
    `\`\`\`ts\nconst answer = await ${"aVeryLongName".repeat(12)}();\n\`\`\``,
    `https://todou.example/${"a/very/long/path/".repeat(12)}`,
    "x".repeat(200),
  ].join("\n\n");
  const many = Array.from({ length: 60 }, (_, i) => `${i + 1}. Point ${i + 1}`);
  const on = (body, paragraph) => ({
    anchor: {
      path: "design.md",
      version: 1,
      ...(paragraph === undefined
        ? {}
        : { line_start: lineOf(paragraph), line_end: lineOf(paragraph) }),
    },
    body,
  });
  await call(
    "POST",
    `/projects/${SLUG}/issues/${number}/spec/reviews`,
    {
      version: 1,
      verdict: "comment",
      comments: [
        on(many.join("\n")),
        on(wide, 1),
        ...Array.from({ length: PARAGRAPHS - 2 }, (_, i) => on(plain, i + 2)),
      ],
    },
    token,
  );
  return { cookie, path: `/projects/${SLUG}/issues/${number}/spec` };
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
      scripts: fault?.css
        ? [
            `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
          ]
        : [],
    });
    const rewrites = fault?.rewrite ? [{ ...fault.rewrite }] : [];
    if (rewrites.length > 0) await rewriteModules(page, rewrites);
    if (test.viewport.mobile)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await page.navigate(`${stack.webUrl}${fixture.path}`);
      const answer = await test.run(page);
      if (rewrites.some(({ applied }) => !applied))
        throw new Error(`${test.name}: the fault was never put in`);
      return answer;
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
      `node scripts/spec-comment-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "spec-comment-smoke-",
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
    console.error(`spec-comment-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`spec-comment-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
