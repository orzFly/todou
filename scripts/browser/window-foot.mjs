import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { evaluate } from "../lib/browser-cdp.mjs";

/**
 * What fills or pins to the window's foot standing on it: the pane, the
 * board on its own, the card's floating comment box and its details column.
 * Under orz's window frame (T-974, gone with UI-522) each stood on the
 * frame's foot instead, 8px up, and the faults put that back. The
 * scrollbar's gutter shows the canvas, which has to go on where the page
 * ends, in the paper's colour (T-914, T-1085). That is read off the screen: a
 * gradient was declared there that Chromium never painted.
 */

const TOLERANCE = 0.5;
/** The pane stops a pixel short of the foot on purpose (`app-pane.tsx`). */
const FOOT_TOLERANCE = 1;

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 1 };
/**
 * DESKTOP made short, so the card's details column is taller than the room
 * under the header and its `maxHeight` is what ends it.
 */
const SHORT = { ...DESKTOP, height: 560 };
/** Below the pane's 1024, where the board fills the window on its own. */
const BOARD_ALONE = { width: 1000, height: 800, deviceScaleFactor: 1 };

const SAMPLES = {
  home: { viewport: DESKTOP, page: "home" },
  board: { viewport: DESKTOP, page: "board" },
  "board-alone": { viewport: BOARD_ALONE, page: "board" },
  card: { viewport: DESKTOP, page: "card" },
};

/**
 * Each fault puts back the shape something had under the frame, standing
 * 8px above the window's foot, as a stylesheet added once the document is
 * parsed; it runs only the samples that can see it, and must turn the checks
 * it names red. The pane's and the column's heights are written for
 * DESKTOP's 52px header.
 */
const FAULTS = {
  "pane-above-window-foot": {
    css: "[data-pane] { height: calc(100dvh - 52px - 8px) !important; }",
    samples: ["home"],
    red: ["pane-foot:home"],
  },
  // The frame's foot was the shell root's own bottom padding.
  "board-above-window-foot": {
    css: 'div:has(> header[data-slot="masthead"]) { padding-bottom: 8px !important; }',
    samples: ["board-alone"],
    red: ["main-foot:board-alone"],
  },
  // An image, which Chromium paints under the page and not under the gutter:
  // the strip is left in the browser's own white.
  "gutter-page-ground": {
    css: "html { background: linear-gradient(var(--orz-sidebar) 3.25rem, var(--orz-background) 0) fixed !important; }",
    samples: ["board", "board-alone"],
    red: ["gutter-ground:board", "gutter-ground:board-alone"],
  },
  "composer-above-window-foot": {
    css: 'main [data-slot="pane"][data-vv-follow] { bottom: max(var(--orz-vv-bottom, 0px), 8px) !important; }',
    samples: ["card"],
    red: ["composer-foot:card"],
  },
  // 16px under the header, the shell's 1.5rem foot below, as beside the
  // sidebar, and the 4px of room either side.
  "details-above-window-foot": {
    css: 'aside[aria-label="Details"] { max-height: calc(100dvh - 68px - 1.5rem + 8px - 8px) !important; }',
    samples: ["card"],
    red: ["details-foot:card"],
  },
};

function failure(name, detail, sample) {
  return { name, detail, ...(sample ? { sample } : {}) };
}

async function seedFixture(serverPort) {
  const base = `http://127.0.0.1:${serverPort}/api`;
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok)
      throw new Error(
        `${method} ${path} -> ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const slug = `layout-foot-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await call("POST", "/projects", {
    slug,
    name: `Window foot ${slug}`,
    description: "",
  });
  // Labels with long names, each a row of the card's details: enough of
  // them that the details column is taller than the room under the header
  // in a short window, which is where its `maxHeight` decides anything.
  const labels = [];
  for (let i = 1; i <= 16; i++) {
    labels.push(
      (
        await call("POST", `/projects/${slug}/labels`, {
          name: `a label long enough to take a row of its own ${i}`,
          color: "#3b82f6",
        })
      ).id,
    );
  }
  const issue = await call("POST", `/projects/${slug}/issues`, {
    label_ids: labels,
    title: "A card with a long timeline",
    body: Array.from(
      { length: 60 },
      (_, i) => `Paragraph ${i + 1} of a long body.`,
    ).join("\n\n"),
  });
  for (let i = 1; i <= 12; i++) {
    await call("POST", `/projects/${slug}/issues/${issue.number}/comments`, {
      body: `Comment ${i}. Another line of timeline, so the page keeps growing.`,
    });
  }
  await call("POST", `/projects/${slug}/issues`, {
    title: "A second card on the board",
    body: "One line.",
  });
  return {
    slug,
    number: issue.number,
    cookie,
    pages: {
      home: { path: "/", ready: "[data-pane-collection]" },
      board: {
        path: `/projects/${slug}/board`,
        ready: "[data-return-id]",
        text: "A second card on the board",
      },
      card: {
        path: `/projects/${slug}/issues/${issue.number}`,
        ready: 'aside[aria-label="Details"], [aria-label="Details"]',
        text: "Comment 12.",
      },
    },
  };
}

function faultScript(css) {
  return `document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.dataset.footFault = "";
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
  });`;
}

/** Run in the page: whether the page has arrived and stopped moving. */
function settled({ ready, text }) {
  if (!document.querySelector(ready)) return false;
  if (text && !document.body.textContent.includes(text)) return false;
  return document
    .getAnimations()
    .every(
      (a) =>
        a.playState !== "running" ||
        a.effect?.getTiming().iterations === Infinity,
    );
}

/** Run in the page: what stands on the window's foot. */
function geometry() {
  const header = document.querySelector('header[data-slot="masthead"]');
  if (!header) return null;
  const round = (value) => Math.round(value * 100) / 100;
  const px = (value) => round(Number.parseFloat(value));
  const bottomOf = (element) =>
    element ? round(element.getBoundingClientRect().bottom) : null;
  const composer = [
    ...document.querySelectorAll(
      ".orz-pane:not(.orz-pane--variant-sidebar, .orz-pane--variant-toolbar, .orz-pane--variant-statusbar)",
    ),
  ].find(
    (element) =>
      element.tagName !== "ASIDE" &&
      getComputedStyle(element).position === "sticky",
  );
  const details = document.querySelector('aside[aria-label="Details"]');
  const main = document.querySelector("main");
  /** The colour behind `element`: its own, or the nearest one around it. */
  const groundOf = (element) => {
    for (let at = element; at; at = at.parentElement) {
      const { backgroundColor } = getComputedStyle(at);
      if (backgroundColor !== "rgba(0, 0, 0, 0)") return backgroundColor;
    }
    return null;
  };
  const board =
    document.querySelector('[data-pane-collection="board"]') ??
    document.querySelector("main[data-fills-viewport]");
  return {
    innerHeight,
    scrollY: round(scrollY),
    faultApplied: document.querySelector("style[data-foot-fault]") !== null,
    headerBottom: round(header.getBoundingClientRect().bottom),
    pane: bottomOf(document.querySelector("[data-pane]")),
    composer: bottomOf(composer),
    composerStuck: composer
      ? round(composer.getBoundingClientRect().bottom) >= innerHeight - 40
      : null,
    details: details
      ? {
          top: round(details.getBoundingClientRect().top),
          pinsAt: px(getComputedStyle(details).top),
          bottom: bottomOf(details),
          // The grid it stands in, whose end the column's box may not pass.
          gridBottom: bottomOf(details.parentElement),
          scrollHeight: details.scrollHeight,
          clientHeight: details.clientHeight,
        }
      : null,
    // Shown, which a `<main>` hidden in the card's column is not.
    main: main?.getClientRects().length ? bottomOf(main) : null,
    ground: {
      header: groundOf(header),
      board: board ? groundOf(board) : null,
    },
  };
}

async function waitFor(page, fn, arg, what, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(page, fn, arg).catch(() => false)) return;
    await sleep(120);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Two reads 250ms apart that agree. */
async function stableGeometry(page, what) {
  let last = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const next = await evaluate(page, geometry);
    if (next && last && JSON.stringify(next) === JSON.stringify(last))
      return next;
    last = next;
    await sleep(250);
  }
  throw new Error(`${what}: the page never held still`);
}

async function scrollTo(page, y) {
  await evaluate(
    page,
    async (target) => {
      window.scrollTo(0, target);
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    },
    y,
  );
}

/**
 * A reader's key press: until the reader's first input the card holds the
 * place it landed on, and puts the window back there each time the page
 * resizes under it (a late font is enough), wherever a script scrolled it.
 */
async function letGoOfLanding(page) {
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: "Shift",
      code: "ShiftLeft",
      windowsVirtualKeyCode: 16,
    });
}

/** One pixel of the gutter, and one each of the paper and the header beside it. */
async function gutterPixels(page, headerBottom) {
  const edge = await evaluate(
    page,
    () => document.body.getBoundingClientRect().right,
  );
  const pixel = async (x, y) => {
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      clip: { x, y, width: 1, height: 1, scale: 1 },
    });
    return data;
  };
  return {
    edge,
    gutter: await pixel(edge + 4, headerBottom + 4),
    paper: await pixel(edge - 3, headerBottom + 4),
    header: await pixel(edge - 3, headerBottom - 4),
  };
}

async function sample(browser, stack, fixture, name, fault) {
  const { viewport, page: pageName } = SAMPLES[name];
  const target = fixture.pages[pageName];
  const url = `http://127.0.0.1:${stack.webPort}${target.path}`;
  const equals = fixture.cookie.indexOf("=");
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport,
      cookie: {
        name: fixture.cookie.slice(0, equals),
        value: fixture.cookie.slice(equals + 1),
        url,
      },
      scripts: fault ? [faultScript(FAULTS[fault].css)] : [],
    });
    await page.navigate(url);
    await waitFor(page, settled, target, `${name} content`);
    const rest = await stableGeometry(page, name);
    const result = { name, viewport: viewport.width, rest };
    if (name === "board" || name === "board-alone")
      result.gutter = await gutterPixels(page, rest.headerBottom);
    if (name === "card") {
      await letGoOfLanding(page);
      // A screen up from the end, where the composer floats on the window's
      // foot rather than resting in the flow under the timeline.
      const end = await evaluate(
        page,
        () => document.documentElement.scrollHeight - innerHeight,
      );
      await scrollTo(page, Math.max(0, end - 1000));
      result.middle = await stableGeometry(page, `${name} middle`);
      await page.send("Emulation.setDeviceMetricsOverride", {
        ...SHORT,
        mobile: false,
      });
      await sleep(300);
      await scrollTo(page, 1e6);
      result.end = await stableGeometry(page, `${name} end`);
    }
    if (fault) result.faultApplied = rest.faultApplied;
    return { result, page, context };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** The details column's room past the grid's end: its `-my-1`. */
const DETAILS_RISE = 4;

function checks(results) {
  const out = [];
  const near = (a, b, tolerance = TOLERANCE) =>
    a !== null && b !== null && Math.abs(a - b) <= tolerance;
  for (const result of Object.values(results)) {
    const { name, rest } = result;
    if (name === "home" || name === "board")
      out.push({
        name: `pane-foot:${name}`,
        ok: near(rest.pane, rest.innerHeight, FOOT_TOLERANCE),
        detail: { pane: rest.pane, expected: rest.innerHeight },
      });
    if (name === "board" || name === "board-alone")
      out.push({
        name: `gutter-ground:${name}`,
        ok:
          result.gutter.edge < result.viewport &&
          result.gutter.paper !== result.gutter.header &&
          result.gutter.gutter === result.gutter.paper,
        detail: {
          edge: result.gutter.edge,
          asPaper: result.gutter.gutter === result.gutter.paper,
          paperIsHeader: result.gutter.paper === result.gutter.header,
          ...rest.ground,
        },
      });
    if (name === "board-alone")
      out.push({
        name: `main-foot:${name}`,
        ok: near(rest.main, rest.innerHeight, FOOT_TOLERANCE),
        detail: { main: rest.main, expected: rest.innerHeight },
      });
    if (name === "card") {
      const { middle, end } = result;
      out.push(
        {
          name: `composer-foot:${name}`,
          ok: near(middle.composer, middle.innerHeight, FOOT_TOLERANCE),
          detail: {
            composer: middle.composer,
            expected: middle.innerHeight,
            scrollY: middle.scrollY,
          },
        },
        // As tall as it can be: at the page's end, scrolled to the window's
        // foot, it ends where its grid does.
        {
          name: `details-foot:${name}`,
          ok:
            end.details !== null &&
            near(
              end.details.bottom,
              end.details.gridBottom + DETAILS_RISE,
              FOOT_TOLERANCE,
            ) &&
            end.details.bottom <= end.innerHeight,
          detail: { details: end.details, innerHeight: end.innerHeight },
        },
        {
          name: `details-pinned:${name}`,
          ok:
            end.details !== null &&
            near(end.details.top, end.details.pinsAt, FOOT_TOLERANCE),
          detail: end.details,
        },
      );
    }
  }
  return out;
}

/** What has to hold for a run to have measured anything at all. */
function coverage(results, fault) {
  const failures = [];
  for (const result of Object.values(results)) {
    const { name, rest } = result;
    if (fault && !result.faultApplied)
      failures.push(failure("fault-injection-not-confirmed", fault, name));
    if ((name === "home" || name === "board") && rest.pane === null)
      failures.push(failure("foot-pane-missing", rest, name));
    if (name === "board-alone" && rest.main === null)
      failures.push(failure("foot-main-missing", rest, name));
    if ((name === "board" || name === "board-alone") && !rest.ground.board)
      failures.push(failure("foot-board-missing", rest, name));
    if (name === "card") {
      if (!result.middle.composerStuck)
        failures.push(
          failure("foot-composer-not-floating", result.middle, name),
        );
      const details = result.end.details;
      if (details === null)
        failures.push(failure("foot-details-missing", result.end, name));
      // A column shorter than the room ends wherever its rows do, whatever
      // its `maxHeight`.
      else if (!(details.scrollHeight > details.clientHeight))
        failures.push(failure("foot-details-short", result.end, name));
    }
  }
  return failures;
}

async function screenshot(page, file) {
  const shot = await page.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  writeFileSync(file, Buffer.from(shot.data, "base64"));
}

async function runPass({ browser, stack, fixture, names, fault, label }) {
  const results = {};
  for (const name of names) {
    const { result, page, context } = await sample(
      browser,
      stack,
      fixture,
      name,
      fault,
    );
    results[name] = result;
    try {
      const red = checks({ [name]: result }).filter((c) => !c.ok);
      if (red.length)
        await screenshot(
          page,
          join(stack.dir, `window-foot-${label}-${name}.png`),
        );
    } finally {
      await context.close();
    }
  }
  const outcome = checks(results);
  const covered = coverage(results, fault);
  const red = outcome.filter((c) => !c.ok);
  const required = fault ? FAULTS[fault].red : [];
  const failures = [
    ...covered,
    ...(fault
      ? required
          .filter((name) => !red.some((c) => c.name === name))
          .map((name) =>
            failure(
              "fault-did-not-turn-red",
              `${fault} left ${name} green`,
              name,
            ),
          )
      : red.map((c) => failure(c.name, c.detail))),
  ];
  const pass = {
    name: `window-foot:${label}`,
    failures,
    injectionConfirmed: fault
      ? Object.values(results).every((r) => r.faultApplied)
      : undefined,
    checks: outcome,
    results,
  };
  for (const c of outcome)
    console.log(
      `  ${c.ok ? "ok  " : "RED "} ${label} ${c.name} ${JSON.stringify(c.detail)}`,
    );
  if (failures.length)
    writeFileSync(
      join(stack.dir, `window-foot-${label}.json`),
      `${JSON.stringify(pass, null, 2)}\n`,
    );
  return pass;
}

export async function runWindowFoot(options) {
  const fixture = await seedFixture(options.stack.serverPort);
  const all = Object.keys(SAMPLES);
  const clean = await runPass({
    ...options,
    fixture,
    names: all,
    fault: null,
    label: options.selfTest ? "baseline" : "clean",
  });
  if (!options.selfTest) return { name: "window-foot", passes: [clean] };
  const passes = [clean];
  for (const [fault, { samples }] of Object.entries(FAULTS)) {
    passes.push(
      await runPass({
        ...options,
        fixture,
        names: samples,
        fault,
        label: `fault-${fault}`,
      }),
    );
  }
  const restored = await runPass({
    ...options,
    fixture,
    names: all,
    fault: null,
    label: "restored",
  });
  passes.push(restored);
  const failures = [];
  if (clean.failures.length)
    failures.push(
      failure(
        "self-test-baseline-not-clean",
        clean.failures.map((item) => item.name).join(", "),
      ),
    );
  for (const pass of passes.slice(1, -1)) failures.push(...pass.failures);
  if (restored.failures.length)
    failures.push(
      failure(
        "self-test-fresh-restoration",
        restored.failures.map((item) => item.name).join(", "),
      ),
    );
  return { name: "window-foot", passes, failures };
}
