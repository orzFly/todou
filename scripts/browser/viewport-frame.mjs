import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { evaluate } from "../lib/browser-cdp.mjs";

/**
 * The window frame (T-974): orz's `Pane purpose="viewport"` draws it as its
 * `::before`, fixed to the window, from `--viewport-top` down and
 * `--viewport-gap` in from the sides and the foot. What todou owes it is
 * measured here: the frame's top on the header's foot, at rest and while a
 * phone's header settles, and what fills or pins to the window's foot
 * standing on the frame's foot instead.
 */

/** The default style's `--viewport-gap` from `md` up. */
const GAP = 8;
const TOLERANCE = 0.5;
/** The pane stops a pixel short of the foot on purpose (`app-pane.tsx`). */
const FOOT_TOLERANCE = 1;
/** A settling frame may read the two a frame apart mid-transition. */
const SETTLE_TOLERANCE = 1;

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 1 };
/**
 * DESKTOP made short, so the card's details column is taller than the room
 * under the header and its `maxHeight` is what ends it.
 */
const SHORT = { ...DESKTOP, height: 560 };
/** Below the pane's 1024, where the board fills the window on its own. */
const BOARD_ALONE = { width: 1000, height: 800, deviceScaleFactor: 1 };
/**
 * A phone's size in a desktop window: `newPage` would emulate a phone below
 * 640, and the header slides away below `sm` in either.
 */
const PHONE_SIZED = {
  width: 390,
  height: 844,
  deviceScaleFactor: 1,
  mobile: false,
};

const SAMPLES = {
  home: { viewport: DESKTOP, page: "home" },
  board: { viewport: DESKTOP, page: "board" },
  "board-alone": { viewport: BOARD_ALONE, page: "board" },
  card: { viewport: DESKTOP, page: "card" },
  "phone-card": { viewport: PHONE_SIZED, page: "card" },
};

/**
 * Each fault puts back one pre-fix shape as a stylesheet added once the
 * document is parsed, runs only the samples that can see it, and must turn
 * the checks it names red.
 */
const FAULTS = {
  "frame-from-top": {
    css: '[data-slot="pane"][data-purpose="viewport"] { --viewport-top: 0px !important; }',
    samples: ["home"],
    red: ["frame-top:home"],
  },
  "frame-jumps-settling": {
    css: 'html[data-header-settling] [data-slot="pane"][data-purpose="viewport"]::before { transition: box-shadow 200ms ease-out !important; }',
    samples: ["phone-card"],
    red: ["frame-follows-settling:phone-card"],
  },
  "pane-to-window-foot": {
    css: "[data-pane] { height: calc(100dvh - 57px) !important; }",
    samples: ["home"],
    red: ["pane-foot:home"],
  },
  "composer-on-window-foot": {
    css: 'main [data-slot="pane"][data-purpose="panel"][style*="bottom"] { bottom: var(--vv-bottom, 0px) !important; }',
    samples: ["card"],
    red: ["composer-foot:card"],
  },
  // The column's height before the frame, at DESKTOP's 44px header: 16px
  // under it, the shell's 4rem foot below, the 4px of room either side.
  "details-to-window-foot": {
    css: 'aside[aria-label="Details"] { max-height: calc(100dvh - 60px - 4rem + 8px) !important; }',
    samples: ["card"],
    red: ["details-pinned:card"],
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
  const slug = `layout-frame-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await call("POST", "/projects", {
    slug,
    name: `Window frame ${slug}`,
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
    style.dataset.frameFault = "";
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

/** Run in the page: the frame, the header, and what stands on the foot. */
function geometry() {
  const frame = document.querySelector(
    '[data-slot="pane"][data-purpose="viewport"]',
  );
  const header = document.querySelector('header[data-purpose="banner"]');
  if (!frame || !header) return null;
  const round = (value) => Math.round(value * 100) / 100;
  const px = (value) => round(Number.parseFloat(value));
  const before = getComputedStyle(frame, "::before");
  const style = getComputedStyle(frame);
  const bottomOf = (element) =>
    element ? round(element.getBoundingClientRect().bottom) : null;
  const composer = [
    ...document.querySelectorAll('[data-slot="pane"][data-purpose="panel"]'),
  ].find(
    (element) =>
      element.tagName !== "ASIDE" &&
      getComputedStyle(element).position === "sticky",
  );
  const details = document.querySelector('aside[aria-label="Details"]');
  const main = document.querySelector("main");
  return {
    innerHeight,
    scrollY: round(scrollY),
    faultApplied: document.querySelector("style[data-frame-fault]") !== null,
    frameTop: px(before.top),
    frameRight: px(before.right),
    frameBottom: px(before.bottom),
    frameLeft: px(before.left),
    paddingLeft: px(style.paddingLeft),
    paddingRight: px(style.paddingRight),
    headerBottom: round(header.getBoundingClientRect().bottom),
    headerHeight: round(header.getBoundingClientRect().height),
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
        }
      : null,
    // Shown, which a `<main>` hidden in the card's column is not.
    main: main?.getClientRects().length ? bottomOf(main) : null,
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
  throw new Error(`${what}: the frame never held still`);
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

/** The reader's own wheel, which is what slides the header (orz). */
async function wheel(page, deltaY) {
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: 195,
    y: 500,
    deltaX: 0,
    deltaY,
  });
}

/** Run in the page: sample the frame's top and the header's foot every frame. */
function startSettleSampler(durationMs) {
  const frame = document.querySelector(
    '[data-slot="pane"][data-purpose="viewport"]',
  );
  const header = document.querySelector('header[data-purpose="banner"]');
  const root = document.documentElement;
  window.__frameSamples = [];
  window.__frameSamplesDone = false;
  const start = performance.now();
  const step = () => {
    window.__frameSamples.push({
      t: Math.round(performance.now() - start),
      settling: root.hasAttribute("data-header-settling"),
      hide: root.style.getPropertyValue("--header-hide"),
      frameTop:
        Math.round(
          Number.parseFloat(getComputedStyle(frame, "::before").top) * 100,
        ) / 100,
      headerBottom:
        Math.round(header.getBoundingClientRect().bottom * 100) / 100,
    });
    if (performance.now() - start < durationMs) requestAnimationFrame(step);
    else window.__frameSamplesDone = true;
  };
  requestAnimationFrame(step);
  return true;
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

async function measureSettling(page, name) {
  await letGoOfLanding(page);
  // Far enough down that the header can be all the way out.
  await scrollTo(page, 1200);
  await sleep(300);
  for (let i = 0; i < 8; i++) {
    await wheel(page, 60);
    await sleep(40);
  }
  await waitFor(
    page,
    () => !document.documentElement.hasAttribute("data-header-settling"),
    null,
    `${name}: the header to settle out`,
    5_000,
  );
  await sleep(400);
  const hidden = await stableGeometry(page, `${name} hidden`);
  // Back by most of the header and let go: it settles the rest of the way
  // in, on its 150ms transition.
  await evaluate(page, startSettleSampler, 1200);
  await wheel(page, -Math.round(hidden.headerHeight * 0.6));
  await waitFor(
    page,
    () => window.__frameSamplesDone === true,
    null,
    `${name}: the settle samples`,
    10_000,
  );
  const samples = await evaluate(page, () => window.__frameSamples);
  await sleep(300);
  const shown = await stableGeometry(page, `${name} settled`);
  return { hidden, samples, shown };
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
    if (name === "card") {
      await letGoOfLanding(page);
      // A screen up from the end, where the composer floats on the frame's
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
    if (name === "phone-card")
      Object.assign(result, await measureSettling(page, name));
    if (fault) result.faultApplied = rest.faultApplied;
    return { result, page, context };
  } catch (error) {
    await context.close();
    throw error;
  }
}

function checks(results) {
  const out = [];
  const near = (a, b, tolerance = TOLERANCE) =>
    a !== null && b !== null && Math.abs(a - b) <= tolerance;
  for (const result of Object.values(results)) {
    const { name, rest } = result;
    out.push({
      name: `frame-top:${name}`,
      ok: near(rest.frameTop, rest.headerBottom),
      detail: { frameTop: rest.frameTop, headerBottom: rest.headerBottom },
    });
    if (name === "home" || name === "card")
      out.push({
        name: `frame-sides:${name}`,
        ok: rest.paddingLeft === GAP && rest.paddingRight === GAP,
        detail: { left: rest.paddingLeft, right: rest.paddingRight },
      });
    if (name === "home" || name === "board")
      out.push({
        name: `pane-foot:${name}`,
        ok: near(rest.pane, rest.innerHeight - GAP, FOOT_TOLERANCE),
        detail: { pane: rest.pane, expected: rest.innerHeight - GAP },
      });
    if (name === "board-alone")
      out.push({
        name: `main-foot:${name}`,
        ok: near(rest.main, rest.innerHeight - GAP, FOOT_TOLERANCE),
        detail: { main: rest.main, expected: rest.innerHeight - GAP },
      });
    if (name === "card") {
      const { middle, end } = result;
      out.push(
        {
          name: `composer-foot:${name}`,
          ok: near(middle.composer, middle.innerHeight - GAP, FOOT_TOLERANCE),
          detail: {
            composer: middle.composer,
            expected: middle.innerHeight - GAP,
            scrollY: middle.scrollY,
          },
        },
        {
          name: `details-foot:${name}`,
          ok:
            end.details !== null &&
            end.details.bottom <= end.innerHeight - GAP + FOOT_TOLERANCE,
          detail: { details: end.details, limit: end.innerHeight - GAP },
        },
        {
          name: `details-pinned:${name}`,
          ok:
            end.details !== null &&
            near(end.details.top, end.details.pinsAt, FOOT_TOLERANCE),
          detail: end.details,
        },
        {
          name: `frame-top-scrolled:${name}`,
          ok: near(end.frameTop, end.headerBottom),
          detail: { frameTop: end.frameTop, headerBottom: end.headerBottom },
        },
      );
    }
    if (name === "phone-card") {
      const { hidden, samples, shown } = result;
      const moving = samples.filter((s) => s.settling);
      const worst = samples.reduce(
        (most, s) =>
          Math.abs(s.frameTop - s.headerBottom) >
          Math.abs(most.frameTop - most.headerBottom)
            ? s
            : most,
        samples[0] ?? { frameTop: 0, headerBottom: 0 },
      );
      out.push(
        {
          name: `frame-top-hidden:${name}`,
          ok: near(hidden.frameTop, 0) && near(hidden.headerBottom, 0),
          detail: {
            frameTop: hidden.frameTop,
            headerBottom: hidden.headerBottom,
          },
        },
        {
          name: `frame-follows-settling:${name}`,
          ok: Math.abs(worst.frameTop - worst.headerBottom) <= SETTLE_TOLERANCE,
          detail: { worst, settlingFrames: moving.length },
        },
        {
          name: `frame-top-settled:${name}`,
          ok: near(shown.frameTop, shown.headerBottom),
          detail: {
            frameTop: shown.frameTop,
            headerBottom: shown.headerBottom,
          },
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
      failures.push(failure("frame-pane-missing", rest, name));
    if (name === "board-alone" && rest.main === null)
      failures.push(failure("frame-main-missing", rest, name));
    if (name === "card") {
      if (!result.middle.composerStuck)
        failures.push(
          failure("frame-composer-not-floating", result.middle, name),
        );
      const details = result.end.details;
      if (details === null)
        failures.push(failure("frame-details-missing", result.end, name));
      // A column shorter than the room ends wherever its rows do, whatever
      // its `maxHeight`.
      else if (!(details.bottom - details.top >= result.end.innerHeight - 160))
        failures.push(failure("frame-details-short", result.end, name));
    }
    if (name === "phone-card") {
      const hiddenBy = Number.parseFloat(result.hidden.headerHeight);
      if (!(result.hidden.headerBottom <= TOLERANCE && hiddenBy > 0))
        failures.push(failure("frame-header-never-hid", result.hidden, name));
      // Frames caught with the header part of the way in: what the check
      // compares the frame against.
      const between = result.samples.filter(
        (s) =>
          s.settling &&
          s.headerBottom > 1 &&
          s.headerBottom < result.shown.headerBottom - 1,
      );
      if (between.length < 2)
        failures.push(
          failure(
            "frame-settling-not-sampled",
            { between: between.length, samples: result.samples.length },
            name,
          ),
        );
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
          join(stack.dir, `viewport-frame-${label}-${name}.png`),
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
    name: `viewport-frame:${label}`,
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
      join(stack.dir, `viewport-frame-${label}.json`),
      `${JSON.stringify(pass, null, 2)}\n`,
    );
  return pass;
}

export async function runViewportFrame(options) {
  const fixture = await seedFixture(options.stack.serverPort);
  const all = Object.keys(SAMPLES);
  const clean = await runPass({
    ...options,
    fixture,
    names: all,
    fault: null,
    label: options.selfTest ? "baseline" : "clean",
  });
  if (!options.selfTest) return { name: "viewport-frame", passes: [clean] };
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
  return { name: "viewport-frame", passes, failures };
}
