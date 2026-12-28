import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { evaluate } from "../lib/browser-cdp.mjs";

/**
 * The reader's place while a card's timeline fills in (T-977). A card lands
 * on its end with only the bottom units drawn, and reveals the rest above them
 * in one commit moments later. Whatever the reader did in between — nothing, a
 * key, a click, the wheel up into the description — the unit they were looking
 * at stays where it was, or, over the description, the window does.
 */

/** Scrolling moves in whole CSS pixels (T-690). */
const TOLERANCE = 1;
const LANDING_TIMEOUT_MS = 30_000;
const REVEAL_TIMEOUT_MS = 20_000;
/** Each in-page wait returns before CDP's own 10s request timeout. */
const IN_PAGE_WAIT_MS = 5_000;
/** 1880: the card beside its collection; 800: the card a page of its own. */
const WIDTHS = [1880, 800];
const HEIGHT = 900;
const READERS = ["untouched", "key", "click", "description"];
/** Readers looking at a unit of the timeline when the fill is revealed. */
const ON_TIMELINE = new Set(["untouched", "key", "click"]);

/** Run in the page from its first script: what the reader sees, on demand. */
function probe() {
  const state = { armed: false, at: null, el: null, transitions: 0 };
  window.__fillPlace = state;
  // Until a card's opening transition is over, the screen is the old one and
  // a click lands on <html>; the card may have landed long before (T-962).
  const startViewTransition = document.startViewTransition;
  if (startViewTransition) {
    document.startViewTransition = function (...args) {
      const transition = startViewTransition.apply(this, args);
      state.transitions += 1;
      const over = () => {
        state.transitions -= 1;
      };
      transition.finished.then(over, over);
      return transition;
    };
  }
  // The first unit showing in the strip no overlay covers, as the card
  // publishes it in `scroll-padding`.
  const pick = (list) => {
    const style = getComputedStyle(document.documentElement);
    const top = Number.parseFloat(style.scrollPaddingTop) || 0;
    const bottom =
      innerHeight - (Number.parseFloat(style.scrollPaddingBottom) || 0);
    for (const child of list?.children ?? []) {
      if (child.hasAttribute("data-unfilled")) continue;
      if (child.hasAttribute("data-run-head")) continue;
      const box = child.getBoundingClientRect();
      if (box.height > 0 && box.bottom > top && box.top < bottom) return child;
    }
    return null;
  };
  state.snap = (repick) => {
    const list = document.querySelector("[data-testid=timeline-scroll]");
    const root = document.documentElement;
    const round = (value) => Math.round(value * 100) / 100;
    if (repick) state.el = pick(list);
    const el = state.el?.isConnected ? state.el : null;
    return {
      t: Math.round(performance.now()),
      unfilled: list ? list.querySelectorAll("[data-unfilled]").length : null,
      scrollY: round(scrollY),
      fromEnd: round(root.scrollHeight - root.clientHeight - scrollY),
      listTop: list ? round(list.getBoundingClientRect().top) : null,
      innerHeight,
      unit: el
        ? {
            top: round(el.getBoundingClientRect().top),
            text: el.textContent.trim().slice(0, 48),
          }
        : null,
      fault: window.__fillPlaceFault ?? null,
      shoved: window.__fillPlaceShoved === true,
    };
  };
  // Ahead of the page's own listeners, the hold's among them: where the
  // reader was before anything answered the input.
  for (const type of ["keydown", "pointerdown"]) {
    window.addEventListener(
      type,
      () => {
        if (!state.armed) return;
        state.armed = false;
        state.at = state.snap(true);
      },
      { capture: true },
    );
  }
}

/** Nothing that keeps the reader's unit in place moves the window. */
function scrollByIgnored() {
  window.__fillPlaceFault = "scroll-by-ignored";
  window.scrollBy = () => {};
}

/** The reveal throwing the window somewhere after it is laid out. */
function revealShoves() {
  window.__fillPlaceFault = "reveal-shoves";
  let filling = false;
  new MutationObserver(() => {
    const list = document.querySelector("[data-testid=timeline-scroll]");
    const now = list?.querySelector("[data-unfilled]") != null;
    // Up: a reader on the end cannot be moved any further down.
    if (filling && !now && list) {
      window.__fillPlaceShoved = true;
      window.scrollTo(0, scrollY - 400);
    }
    filling = now;
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-unfilled"],
  });
}

/**
 * Each fault puts back one way the reader used to be moved, runs only the
 * readers that can see it, and must turn the checks it names red at every
 * width. Neither runs the untouched reader: the hold puts the end back with
 * `scrollTo` a frame later, whatever the fault.
 */
const FAULTS = {
  "scroll-by-ignored": {
    script: scrollByIgnored,
    readers: ["key", "click"],
    red: [
      "place-kept:key",
      "place-kept:click",
      "end-kept:key",
      "end-kept:click",
    ],
  },
  "reveal-shoves": {
    script: revealShoves,
    readers: ["description", "key", "click"],
    red: [
      "window-still:description",
      "place-kept:key",
      "place-kept:click",
      "end-kept:key",
      "end-kept:click",
    ],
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
  const slug = `layout-fill-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await call("POST", "/projects", {
    slug,
    name: `Timeline fill ${slug}`,
    description: "",
  });
  // A description taller than the window, so a reader can be up in it with
  // the whole timeline below the window.
  const issue = await call("POST", `/projects/${slug}/issues`, {
    title: "A long description over a long discussion",
    body: Array.from(
      { length: 30 },
      (_, i) =>
        `Paragraph ${i + 1}. ${"The description goes on about the format. ".repeat(6)}`,
    ).join("\n\n"),
  });
  // Lengths that differ, so the units the fill reveals are not one height.
  for (let k = 0; k < 40; k++) {
    await call("POST", `/projects/${slug}/issues/${issue.number}/comments`, {
      body: `Reply ${k + 1}. ${"Another sentence about the format. ".repeat(5 + (k % 7) * 6)}`,
    });
  }
  return {
    slug,
    number: issue.number,
    cookie,
    list: `/projects/${slug}`,
    card: `/projects/${slug}/issues/${issue.number}`,
  };
}

async function waitFor(page, fn, arg, what, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(page, fn, arg).catch(() => null);
    if (value) return value;
    await sleep(120);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Run in the page: the centre of the card's link in the list, in view. */
function cardLink(card) {
  const link = [...document.querySelectorAll("a[href]")].find((a) =>
    new RegExp(`^${card}(\\?from=\\w+)?$`).test(a.getAttribute("href")),
  );
  if (!link) return null;
  link.scrollIntoView({ block: "center" });
  const box = link.getBoundingClientRect();
  if (box.width === 0) return null;
  return {
    x: box.left + Math.min(box.width / 2, 30),
    y: box.top + box.height / 2,
  };
}

async function click(page, { x, y }) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
}

/**
 * Run in the page, a frame at a time for at most `maxMs`: whether the card
 * has landed on its end with nothing still moving. On landing it takes the
 * untouched reader's reading, arms the input's, and finds plain text in the
 * last comment for a click; null while it has not.
 */
async function landed({ reader, maxMs }) {
  const state = window.__fillPlace;
  const until = performance.now() + maxMs;
  while (performance.now() < until) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const list = document.querySelector("[data-testid=timeline-scroll]");
    if (!list || !/\/issues\/\d+$/.test(location.pathname)) continue;
    const root = document.documentElement;
    if (root.scrollHeight - root.clientHeight - scrollY > 1) continue;
    if (state.transitions > 0) continue;
    // Anything else on its way in; a skeleton's shimmer runs forever.
    const moving = document
      .getAnimations()
      .some(
        (a) =>
          a.playState === "running" &&
          a.effect?.getTiming().iterations !== Infinity,
      );
    if (moving) continue;
    let target = null;
    if (reader === "untouched") state.at = state.snap(true);
    if (reader === "key" || reader === "click") state.armed = true;
    if (reader === "click") {
      const style = getComputedStyle(root);
      const bottom =
        innerHeight - (Number.parseFloat(style.scrollPaddingBottom) || 0);
      const p = [...list.querySelectorAll("[data-comment-id] p")].at(-1);
      const box = p?.getBoundingClientRect();
      if (box) {
        const x = Math.round(box.left + 40);
        const y = Math.round(Math.min(box.bottom, bottom) - 8);
        const hit = document.elementFromPoint(x, y);
        target = {
          x,
          y,
          onText: hit?.closest("p") === p,
          hit: hit ? `${hit.tagName} ${hit.className}`.slice(0, 80) : null,
          box: { top: box.top, bottom: box.bottom, left: box.left },
          bottom,
        };
      }
    }
    return {
      unfilled: list.querySelectorAll("[data-unfilled]").length,
      target,
    };
  }
  return null;
}

/** Run in the page: whether the timeline starts below the window, or can't. */
function inDescription() {
  const list = document.querySelector("[data-testid=timeline-scroll]");
  return list.getBoundingClientRect().top > innerHeight || scrollY === 0;
}

/** Run in the page: the reading once the wheel's scroll has come to rest. */
async function restingReading() {
  let last = scrollY;
  let still = 0;
  const until = performance.now() + 4_000;
  while (still < 10 && performance.now() < until) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    still = scrollY === last ? still + 1 : 0;
    last = scrollY;
  }
  return window.__fillPlace.snap(false);
}

/**
 * Run in the page, a frame at a time for at most `maxMs`: the reading two
 * frames after the last placeholder has gone, once the hold and the list's
 * observer have had their frame; null while placeholders remain.
 */
async function revealed(maxMs) {
  const until = performance.now() + maxMs;
  while (performance.now() < until) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (document.querySelector("[data-testid=timeline-scroll] [data-unfilled]"))
      continue;
    for (let i = 0; i < 2; i++)
      await new Promise((resolve) => requestAnimationFrame(resolve));
    return window.__fillPlace.snap(false);
  }
  return null;
}

/** Up with the wheel over the card's column until the timeline is below. */
async function wheelIntoDescription(page) {
  const x = await evaluate(page, () => {
    const box = document
      .querySelector("[data-testid=timeline-scroll]")
      .getBoundingClientRect();
    return Math.round(box.left + box.width / 2);
  });
  for (let i = 0; i < 40; i++) {
    if (await evaluate(page, inDescription)) break;
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y: HEIGHT / 2,
      deltaX: 0,
      deltaY: -800,
    });
    await sleep(40);
  }
  return await evaluate(page, restingReading);
}

async function act(page, reader, landing) {
  if (reader === "key") {
    for (const type of ["keyDown", "keyUp"])
      await page.send("Input.dispatchKeyEvent", {
        type,
        key: "Shift",
        code: "ShiftLeft",
        windowsVirtualKeyCode: 16,
      });
  } else if (reader === "click") {
    if (!landing.target?.onText)
      throw new Error(
        `no plain text of the last comment to click: ${JSON.stringify(landing.target)}`,
      );
    await click(page, landing.target);
  } else if (reader === "description") {
    return await wheelIntoDescription(page);
  }
  const at = await evaluate(page, () => window.__fillPlace.at);
  if (at === null) throw new Error(`the ${reader} never reached the page`);
  return at;
}

async function sample(browser, stack, fixture, reader, width, fault) {
  const url = `http://127.0.0.1:${stack.webPort}${fixture.list}`;
  const equals = fixture.cookie.indexOf("=");
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { width, height: HEIGHT, deviceScaleFactor: 1 },
      cookie: {
        name: fixture.cookie.slice(0, equals),
        value: fixture.cookie.slice(equals + 1),
        url,
      },
      scripts: [
        `(${probe})();`,
        ...(fault ? [`(${FAULTS[fault].script})();`] : []),
      ],
    });
    await page.navigate(url);
    const link = await waitFor(
      page,
      cardLink,
      fixture.card,
      `${reader}:${width} the card in the list`,
    );
    await click(page, link);
    const deadline = Date.now() + LANDING_TIMEOUT_MS;
    let landing = null;
    while (landing === null && Date.now() < deadline)
      landing = await evaluate(page, landed, {
        reader,
        maxMs: IN_PAGE_WAIT_MS,
      });
    if (landing === null)
      throw new Error(`${reader}:${width}: the card never landed on its end`);
    const at = await act(page, reader, landing);
    let after = null;
    const revealBy = Date.now() + REVEAL_TIMEOUT_MS;
    while (after === null && Date.now() < revealBy)
      after = await evaluate(page, revealed, IN_PAGE_WAIT_MS);
    return {
      result: {
        name: `${reader}:${width}`,
        reader,
        width,
        landingUnfilled: landing.unfilled,
        at,
        after,
        revealedAfterMs: after ? after.t - at.t : null,
        faultApplied: fault ? at.fault === fault : undefined,
      },
      page,
      context,
    };
  } catch (error) {
    await context.close();
    throw error;
  }
}

function checks(results) {
  const out = [];
  for (const { name, reader, at, after } of results) {
    if (ON_TIMELINE.has(reader)) {
      out.push(
        {
          name: `place-kept:${name}`,
          ok: Boolean(
            at.unit &&
              after?.unit &&
              Math.abs(after.unit.top - at.unit.top) <= TOLERANCE,
          ),
          detail: { at: at.unit, after: after?.unit ?? null },
        },
        {
          name: `end-kept:${name}`,
          ok: Boolean(after && after.fromEnd <= TOLERANCE),
          detail: { at: at.fromEnd, after: after?.fromEnd ?? null },
        },
      );
    } else {
      out.push({
        name: `window-still:${name}`,
        ok: Boolean(after && Math.abs(after.scrollY - at.scrollY) <= TOLERANCE),
        detail: { at: at.scrollY, after: after?.scrollY ?? null },
      });
    }
  }
  return out;
}

/** What has to hold for a run to have measured anything at all. */
function coverage(results, fault) {
  const failures = [];
  for (const { name, reader, at, after, faultApplied } of results) {
    if (fault && !faultApplied)
      failures.push(failure("fault-injection-not-confirmed", fault, name));
    if (at.unfilled === 0)
      failures.push(failure("fill-done-before-input", at, name));
    else if (after === null)
      failures.push(failure("fill-never-revealed", at, name));
    if (ON_TIMELINE.has(reader) && at.unit === null)
      failures.push(failure("reading-unit-missing", at, name));
    if (reader === "description" && !(at.listTop > at.innerHeight))
      failures.push(failure("description-not-reached", at, name));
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

async function runPass({ browser, stack, fixture, readers, fault, label }) {
  const results = [];
  for (const width of WIDTHS) {
    for (const reader of readers) {
      const { result, page, context } = await sample(
        browser,
        stack,
        fixture,
        reader,
        width,
        fault,
      );
      results.push(result);
      console.log(
        `  fill ${label} ${result.name}: unfilled ${result.landingUnfilled} at landing, ${result.at.unfilled} at the input; revealed ${result.revealedAfterMs}ms after it`,
      );
      try {
        if (checks([result]).some((c) => !c.ok))
          await screenshot(
            page,
            join(
              stack.dir,
              `timeline-fill-place-${label}-${result.name.replace(":", "-")}.png`,
            ),
          );
      } finally {
        await context.close();
      }
    }
  }
  const outcome = checks(results);
  const covered = coverage(results, fault);
  const red = outcome.filter((c) => !c.ok);
  const required = fault
    ? FAULTS[fault].red.flatMap((check) =>
        WIDTHS.map((width) => `${check}:${width}`),
      )
    : [];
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
    name: `timeline-fill-place:${label}`,
    failures,
    injectionConfirmed: fault
      ? results.every((r) => r.faultApplied)
      : undefined,
    checks: outcome,
    samples: results,
  };
  for (const c of outcome)
    console.log(
      `  ${c.ok ? "ok  " : "RED "} ${label} ${c.name} ${JSON.stringify(c.detail)}`,
    );
  if (failures.length)
    writeFileSync(
      join(stack.dir, `timeline-fill-place-${label}.json`),
      `${JSON.stringify(pass, null, 2)}\n`,
    );
  return pass;
}

export async function runTimelineFillPlace(options) {
  const fixture = await seedFixture(options.stack.serverPort);
  const clean = await runPass({
    ...options,
    fixture,
    readers: READERS,
    fault: null,
    label: options.selfTest ? "baseline" : "clean",
  });
  if (!options.selfTest)
    return { name: "timeline-fill-place", passes: [clean] };
  const passes = [clean];
  for (const [fault, { readers }] of Object.entries(FAULTS)) {
    passes.push(
      await runPass({
        ...options,
        fixture,
        readers,
        fault,
        label: `fault-${fault}`,
      }),
    );
  }
  const restored = await runPass({
    ...options,
    fixture,
    readers: READERS,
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
  return { name: "timeline-fill-place", passes, failures };
}
