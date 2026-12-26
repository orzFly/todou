#!/usr/bin/env node
/**
 * Real-browser geometry for a scope's labels that outgrow a line (T-1004).
 * The chips of one scope wrap inside their group, each line starting under
 * the first chip, with the scope's name beside the first line; nothing that
 * draws a run of labels scrolls sideways, and neither does the issue page's
 * details column under an assignee with a very long display name.
 * Usage: node scripts/label-wrap-smoke.mjs [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every check as expected; 1 an assertion; 2 a coverage check or the
 * infrastructure failed.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `label-wrap-smoke — a scope's labels wrap beside their name

Usage: node scripts/label-wrap-smoke.mjs [--keep] [--help]

Seeds a project with eleven area: labels, one overlong area: label, plain
and kind: labels, five cards wearing different sets of them, a sixth that
gains ten area: labels in one write, and a 200-character display name on the
signed-in user, assigned to one card. Then measures, in a fresh browser
context each:

  issue-1280      the five cards' details column at 1280
  sheet-390       the Details sheet at 390, on the card with every label
  new-issue-1280  the new-issue page's sidebar, every label and the user
                  picked through its pickers
  board-1280      the board's cards with the most labels
  list-390/1280   every row of the project's list
  timeline-390    the timeline event that added ten labels at once

Checks, wherever they apply:

  no-sideways          the measured box and the page do not scroll
                       sideways; where the box does not scroll (a field's
                       value on the new-issue page, a board card's meta
                       row, which clips), nothing drawn inside it reaches
                       past its edges
  chips-whole          no chip's text is cut short but the overlong one's,
                       which stays inside its scope's block and is cut only
                       once it has the block's whole width
  scope-on-first-line  a scope's name, as text, is one line tall and level
                       with the first chip
  scope-unseen         on the board, where a lane has no room for it, a
                       scope's name is there for a screen reader alone, and
                       everywhere else it is drawn
  hanging-indent       every wrapped line of a scope's chips starts where
                       its first chip does
  assignee-truncated   the long display name is cut short inside the
                       measured box (issue-1280 on the card with every
                       label, sheet-390, new-issue-1280)

Then five fault runs each put back one part of the old layout as an injected
stylesheet and must turn the checks that part answers for red, so a pass is
evidence the checks can fail.

Not covered: the hover card and the move dialog's dropped labels, which
draw labels through the same component as the places above.

--keep  Retain isolated artifacts under .tmp/ after cleanup.
Exit codes: 0 pass, 1 assertion, 2 coverage or infrastructure error.
`;

const WIDE = { width: 1280, height: 800, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1 };
const TOLERANCE = 0.5;

const AREAS = [
  "a11y",
  "cli",
  "design",
  "docs",
  "i18n",
  "infra",
  "perf",
  "server",
  "shared",
  "theme",
  "web",
];
const OVERLONG = "area:CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP";
const LONG_NAME = "Alice Neutral ".repeat(15).slice(0, 200);
const area = (value) => `area:${value}`;

/**
 * Each card's labels, and its title, which is what finds it on a page that
 * holds several. `first`: what the card is created with, before one write
 * takes it to `labels`, so its timeline draws one event adding the rest.
 */
const CARDS = {
  many: {
    title: "Eleven area labels and a kind",
    labels: [...AREAS.map(area), "kind:chore"],
  },
  mixed: {
    title: "A plain label, seven area labels and a kind",
    labels: ["needs-brainstorm", ...AREAS.slice(0, 7).map(area), "kind:bug"],
  },
  few: {
    title: "The usual three labels",
    labels: ["needs-brainstorm", "area:web", "kind:bug"],
  },
  long: {
    title: "An overlong area label first",
    labels: [OVERLONG, "area:web", "kind:bug"],
  },
  stress: {
    title: "Every label and a long display name",
    labels: ["needs-brainstorm", ...AREAS.map(area), OVERLONG, "kind:chore"],
    assigned: true,
  },
  added: {
    title: "Ten area labels added at once",
    first: ["needs-brainstorm", "area:web", "kind:bug"],
    labels: ["needs-brainstorm", ...AREAS.map(area), "kind:bug"],
  },
};
/** The labels the timeline event on `added` adds. */
const ADDED = CARDS.added.labels.filter(
  (name) => !CARDS.added.first.includes(name),
);

/**
 * `assignee`: where `assignee-truncated` applies. `wraps`: where some
 * scope's chips have to have come out on more than one line, or the run
 * measured nothing that wraps.
 */
const SAMPLES = {
  ...Object.fromEntries(
    ["many", "mixed", "few", "long", "stress"].map((card) => [
      `issue-1280:${card}`,
      {
        kind: "issue",
        viewport: WIDE,
        cards: [card],
        assignee: CARDS[card].assigned === true,
        wraps: card === "many",
      },
    ]),
  ),
  "sheet-390": {
    kind: "sheet",
    viewport: PHONE,
    cards: ["stress"],
    assignee: true,
    wraps: true,
  },
  "new-issue-1280": {
    kind: "new-issue",
    viewport: WIDE,
    cards: ["stress"],
    assignee: true,
  },
  "board-1280": {
    kind: "board",
    viewport: WIDE,
    cards: ["many", "stress"],
    wraps: true,
  },
  "list-390": { kind: "list", viewport: PHONE, cards: Object.keys(CARDS) },
  "list-1280": { kind: "list", viewport: WIDE, cards: Object.keys(CARDS) },
  "timeline-390": {
    kind: "timeline",
    viewport: PHONE,
    cards: ["added"],
    wraps: true,
  },
};

/**
 * Each fault puts back one part of the old layout as a stylesheet added once
 * the document is parsed, and runs only the samples that can see it.
 */
const FAULTS = {
  // The chips in one unbreakable row, as before: they squeeze.
  "values-nowrap": {
    css: "[data-label-values]{flex-wrap:nowrap!important}",
    samples: ["issue-1280:many", "board-1280"],
    red: ["chips-whole:issue-1280:many", "chips-whole:board-1280"],
  },
  // And with no give in them they spill, where eleven squeezed flat would just
  // fit the details column as wide as it is now (T-1085).
  "values-rigid": {
    css: "[data-label-values]{flex-wrap:nowrap!important}[data-label-values]>*{flex-shrink:0!important}",
    samples: ["issue-1280:many", "board-1280"],
    red: ["no-sideways:issue-1280:many", "no-sideways:board-1280"],
  },
  // The scope's name gives way to the chips, as it did in a sentence.
  "scope-shrinks": {
    css: "[data-label-scope]{flex-shrink:1!important;white-space:normal!important}",
    samples: ["timeline-390"],
    red: ["scope-on-first-line:timeline-390"],
  },
  // Wrapped lines start under the scope's name rather than its first chip.
  "wrap-from-group-edge": {
    css: "[data-label-group]{flex-wrap:wrap!important}[data-label-values]{display:contents!important}",
    samples: ["issue-1280:many", "issue-1280:long"],
    red: [
      "hanging-indent:issue-1280:many",
      "scope-on-first-line:issue-1280:long",
    ],
  },
  // The box around the assignee chips may not narrow below its content.
  "assignee-no-shrink": {
    css: '[data-sidebar-section="assignees"] [data-field-value]>span{min-width:auto!important}',
    samples: ["issue-1280:stress"],
    red: [
      "no-sideways:issue-1280:stress",
      "assignee-truncated:issue-1280:stress",
    ],
  },
};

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
  const me = await call("GET", "/me");
  const slug = "label-wrap";
  await call("POST", "/projects", {
    slug,
    name: "Label wrap",
    description: "",
  });
  const colors = ["#3b82f6", "#22c55e", "#f97316", "#a855f7", "#ef4444"];
  const ids = new Map();
  const names = [
    "needs-brainstorm",
    "kind:bug",
    "kind:chore",
    ...AREAS.map(area),
    OVERLONG,
  ];
  for (const [i, name] of names.entries()) {
    const label = await call("POST", `/projects/${slug}/labels`, {
      name,
      color: colors[i % colors.length],
    });
    ids.set(name, label.id);
  }
  await call("PATCH", "/me", { display_name: LONG_NAME });
  const numbers = {};
  for (const [card, { title, first, labels, assigned }] of Object.entries(
    CARDS,
  )) {
    const path = `/projects/${slug}/issues`;
    const issue = await call("POST", path, {
      title,
      body: "One line.",
      label_ids: (first ?? labels).map((name) => ids.get(name)),
      assignee_ids: assigned ? [me.id] : [],
    });
    numbers[card] = issue.number;
    // One write, so the timeline draws one event that adds a whole run.
    if (first)
      await call("PATCH", `${path}/${issue.number}`, {
        label_ids: labels.map((name) => ids.get(name)),
      });
  }
  if (!cookie.includes("="))
    throw new Error("seed did not receive an auth cookie");
  const project = `${stack.webUrl}/projects/${slug}`;
  return {
    cookie,
    project,
    issueUrl: (card) => `${project}/issues/${numbers[card]}`,
  };
}

/**
 * Run inside Chromium: everything the checks read for one sample, or a
 * string naming what is not on the page yet.
 *
 * A region is a box that must not grow sideways: the details column, the
 * sheet's scroller, a board card's meta row, a list row, the timeline's
 * event. On the new-issue page each field's value is one. Where the box
 * does not scroll (that sidebar, and the meta row, which clips), what is
 * measured is how far anything drawn inside it reaches past its edges, each
 * element cut down to what the boxes between it and the region let show: a
 * long name's inline box runs on past the box that clips it.
 */
function probe({ kind, titles, overlong }) {
  const round = (n) => Math.round(n * 64) / 64;
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return {
      left: round(r.left),
      right: round(r.right),
      top: round(r.top),
      bottom: round(r.bottom),
    };
  };
  const spill = (el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  });
  const groupsIn = (region) =>
    [...region.querySelectorAll("[data-label-group]")].map((group) => {
      const scope = group.querySelector(":scope > [data-label-scope]");
      const values = group.querySelector(":scope > [data-label-values]");
      // The name's text and not its box: the box is a chip's height
      // whatever the text inside it does.
      const range = document.createRange();
      if (scope) range.selectNodeContents(scope);
      return {
        scope: scope && { ...rect(range), text: scope.textContent },
        unseen:
          scope !== null &&
          getComputedStyle(scope).clipPath !== "none" &&
          scope.getBoundingClientRect().width <= 1,
        values: values && rect(values),
        chips: [...group.querySelectorAll('[data-slot="badge"]')].map(
          (chip) => ({
            title: chip.title,
            ...rect(chip),
            textScroll: chip.firstElementChild.scrollWidth,
            textClient: chip.firstElementChild.clientWidth,
          }),
        ),
      };
    });
  /** What reaches past `field`'s left or right edge, as it is drawn. */
  const outside = (field) => {
    const edge = field.getBoundingClientRect();
    const out = [];
    for (const el of field.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      let left = r.left;
      let right = r.right;
      for (let a = el.parentElement; a && a !== field; a = a.parentElement) {
        if (getComputedStyle(a).overflowX === "visible") continue;
        const clip = a.getBoundingClientRect();
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      if (right <= left) continue;
      if (left < edge.left - 0.5 || right > edge.right + 0.5)
        out.push({
          tag: el.tagName.toLowerCase(),
          className: String(el.className).slice(0, 80),
          left: round(left),
          right: round(right),
          edge: { left: round(edge.left), right: round(edge.right) },
        });
    }
    return out;
  };
  const assigneeIn = (root, box) => {
    const chip = root.querySelector(
      '[data-sidebar-section="assignees"] [data-field-value] > span > :first-child',
    );
    if (!chip) return null;
    const name = [...chip.children].find(
      (child) => getComputedStyle(child).overflowX === "clip",
    );
    return {
      ...rect(chip),
      nameScroll: name ? name.scrollWidth : null,
      nameClient: name ? name.clientWidth : null,
      box: rect(box),
    };
  };
  /** The nearest ancestor of `el` that scrolls, `el` included. */
  const scroller = (el) => {
    for (let a = el; a; a = a.parentElement) {
      if (["auto", "scroll"].includes(getComputedStyle(a).overflowY)) return a;
    }
    return null;
  };
  /** The nearest ancestor of `el` whose text holds `title`. */
  const holding = (el, title) => {
    for (let a = el; a; a = a.parentElement)
      if (a.textContent.includes(title)) return a;
    return null;
  };

  const root = document.documentElement;
  const page = spill(root);
  let regions = [];
  let assignee = null;
  if (kind === "issue") {
    const aside = document.querySelector('aside[aria-label="Details"]');
    if (!aside) return "the details column";
    regions = [
      { name: "details", spill: spill(aside), groups: groupsIn(aside) },
    ];
    assignee = assigneeIn(aside, aside);
  } else if (kind === "sheet") {
    const labels = document.querySelector(
      '[data-slot="sheet-content"] [data-sidebar-section="labels"]',
    );
    const box = labels && scroller(labels);
    if (!box) return "the Details sheet's scroller";
    regions = [{ name: "sheet", spill: spill(box), groups: groupsIn(box) }];
    assignee = assigneeIn(box, box);
  } else if (kind === "new-issue") {
    const fields = [
      ...document.querySelectorAll("[data-sidebar-section] [data-field-value]"),
    ];
    if (fields.length === 0) return "the sidebar's fields";
    regions = fields.map((field) => ({
      name: field.closest("[data-sidebar-section]").dataset.sidebarSection,
      outside: outside(field),
      groups: groupsIn(field),
    }));
    const field = document.querySelector(
      '[data-sidebar-section="assignees"] [data-field-value]',
    );
    assignee = field && assigneeIn(document, field);
  } else if (kind === "board") {
    const metas = [...document.querySelectorAll("[data-card-meta]")];
    for (const title of titles) {
      // A card is the nearest box around its meta row that holds its title;
      // another card's meta row first reaches a box holding several.
      const meta = metas.find(
        (m) =>
          holding(m, title)?.querySelectorAll("[data-card-meta]").length === 1,
      );
      if (!meta) return `the board card "${title}"`;
      // The row clips (T-303) rather than scrolling, so what counts is what
      // it would cut off at its edge.
      regions.push({
        name: title,
        outside: outside(meta),
        groups: groupsIn(meta),
      });
    }
  } else if (kind === "list") {
    const rows = [...document.querySelectorAll("li[data-return-id]")];
    for (const title of titles) {
      const row = rows.find((r) => r.textContent.includes(title));
      if (!row) return `the list row "${title}"`;
      regions.push({ name: title, spill: spill(row), groups: groupsIn(row) });
    }
  } else if (kind === "timeline") {
    const event = [
      ...document.querySelectorAll('[data-testid="event-group"]'),
    ].find((e) => e.querySelector("[data-label-group]"));
    if (!event) return "the timeline's label event";
    regions = [{ name: "event", spill: spill(event), groups: groupsIn(event) }];
  }
  const chips = regions.flatMap((r) => r.groups.flatMap((g) => g.chips));
  return {
    page,
    regions,
    assignee,
    chipCount: chips.length,
    overlongCut: chips.some(
      (chip) => chip.title === overlong && chip.textScroll > chip.textClient,
    ),
  };
}

/**
 * Run inside Chromium: whether `text` and `selector` are on the page and no
 * finite animation is still running (an endless one, a spinner, would never
 * settle).
 */
function settled({ text = "", selector = "body" }) {
  return (
    document.body.textContent.includes(text) &&
    document.querySelector(selector) !== null &&
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== "running" ||
          a.effect?.getTiming().iterations === Infinity,
      )
  );
}

/**
 * Run inside Chromium: the centre of the first element `selector` finds,
 * holding an element titled `title` when one is named, that a pointer at its
 * centre reaches. The issue page holds a second Details button under another
 * layer.
 */
function centreOf({ selector, title }) {
  for (const target of document.querySelectorAll(selector)) {
    if (
      title !== undefined &&
      !target.querySelector(`[title="${CSS.escape(title)}"]`)
    )
      continue;
    target.scrollIntoView({ block: "center" });
    const r = target.getBoundingClientRect();
    const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (target.contains(document.elementFromPoint(at.x, at.y))) return at;
  }
  return null;
}

async function until(page, fn, arg, what) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(page, fn, arg).catch(() => false)) return;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function click(page, target, what) {
  const at = await evaluate(page, centreOf, target);
  if (!at) throw new Error(`nothing to click for ${what}`);
  // Radix opens on pointerdown, which an element.click() never sends.
  for (const type of ["mousePressed", "mouseReleased"])
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
}

async function pressEscape(page) {
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
}

/**
 * Picks rows in a sidebar picker on the new-issue page: opens it from its
 * field, clicks each row, waits for what `shown` names (`settled`'s
 * argument) to say the field behind shows the pick, and closes it again.
 */
async function pickAll(page, section, rows) {
  const field = `[data-sidebar-section="${section}"] [data-field-value]`;
  await click(page, { selector: field }, `the ${section} field`);
  await until(
    page,
    () => document.querySelector('[role="option"]') !== null,
    undefined,
    `the ${section} picker`,
  );
  for (const { title, shown } of rows) {
    await click(
      page,
      { selector: '[role="option"]', title },
      `the ${section} row ${title ?? "first"}`,
    );
    await until(page, settled, shown, `${title ?? shown.text} in its field`);
  }
  await pressEscape(page);
  await until(
    page,
    () => document.querySelector('[role="option"]') === null,
    undefined,
    `the ${section} picker to close`,
  );
}

/** Two reads 300ms apart that agree: layout has stopped moving. */
async function stableProbe(page, arg, what) {
  let last = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const next = await evaluate(page, probe, arg);
    if (
      typeof next === "object" &&
      next.chipCount > 0 &&
      JSON.stringify(next) === JSON.stringify(last)
    )
      return next;
    last = next;
    await sleep(300);
  }
  throw new Error(
    `${what}: no still reading (${typeof last === "string" ? `missing ${last}` : "kept moving"})`,
  );
}

function faultScript(fault) {
  return `document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = ${JSON.stringify(FAULTS[fault].css)};
    document.head.append(style);
  });`;
}

async function sample(browser, fixture, name, fault) {
  const { kind, viewport, cards } = SAMPLES[name];
  const titles = cards.map((card) => CARDS[card].title);
  const url =
    kind === "issue" || kind === "sheet" || kind === "timeline"
      ? fixture.issueUrl(cards[0])
      : kind === "new-issue"
        ? `${fixture.project}/issues/new`
        : kind === "board"
          ? `${fixture.project}/board`
          : fixture.project;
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
      scripts: fault ? [faultScript(fault)] : [],
    });
    await page.navigate(url);
    await until(
      page,
      settled,
      kind === "new-issue"
        ? { selector: '[data-sidebar-section="labels"] [data-field-value]' }
        : { text: titles.at(-1) },
      `${name} content`,
    );
    if (kind === "sheet") {
      await click(
        page,
        { selector: 'button[aria-label="Details"]' },
        "the Details button",
      );
      await until(
        page,
        () =>
          document.querySelector(
            '[data-slot="sheet-content"] [data-sidebar-section="labels"]',
          ) !== null,
        undefined,
        "the Details sheet",
      );
      await until(page, settled, {}, "the Details sheet to settle");
    }
    if (kind === "new-issue") {
      await pickAll(
        page,
        "labels",
        CARDS.stress.labels.map((title) => ({
          title,
          shown: {
            selector: `[data-sidebar-section="labels"] [data-field-value] [title="${title}"]`,
          },
        })),
      );
      // The only member, so the first row; it has no title to find it by.
      await pickAll(page, "assignees", [
        {
          shown: {
            text: LONG_NAME,
            selector:
              '[data-sidebar-section="assignees"] [data-field-value] > span',
          },
        },
      ]);
    }
    return await stableProbe(page, { kind, titles, overlong: OVERLONG }, name);
  } finally {
    await context.close();
  }
}

async function sweep(browser, fixture, names, fault) {
  const results = {};
  for (const name of names) {
    results[name] = await sample(browser, fixture, name, fault);
    console.log(
      `  SAMPLE ${fault ?? "layout"} ${name} chips=${results[name].chipCount} page=${JSON.stringify(results[name].page)}`,
    );
  }
  return results;
}

/** Chips in DOM order, split into lines by where they start vertically. */
function linesOf(chips) {
  const lines = [];
  for (const chip of chips) {
    const line = lines.at(-1);
    if (line && Math.abs(chip.top - line[0].top) <= TOLERANCE) line.push(chip);
    else lines.push([chip]);
  }
  return lines;
}

/**
 * What has to hold for the run to have measured anything at all. `layout`:
 * the run without a fault, where something also has to have wrapped.
 */
function coverage(results, layout) {
  const failures = [];
  for (const [name, result] of Object.entries(results)) {
    const { cards, assignee, wraps } = SAMPLES[name];
    const expected = cards.reduce(
      (sum, card) =>
        sum +
        (SAMPLES[name].kind === "timeline"
          ? ADDED.length
          : CARDS[card].labels.length),
      0,
    );
    if (result.chipCount !== expected)
      failures.push({
        name: "chips-not-found",
        detail: { name, found: result.chipCount, expected },
      });
    if (assignee && result.assignee === null)
      failures.push({ name: "assignee-not-found", detail: name });
    if (
      layout &&
      wraps &&
      !result.regions.some((region) =>
        region.groups.some(
          (group) => group.values && linesOf(group.chips).length > 1,
        ),
      )
    )
      failures.push({ name: "nothing-wrapped", detail: name });
  }
  // Where the column is narrower than the overlong chip, so its cut is
  // measured somewhere.
  for (const name of ["issue-1280:long", "issue-1280:stress"])
    if (results[name] && !results[name].overlongCut)
      failures.push({ name: "overlong-not-cut", detail: name });
  return failures;
}

function checks(results) {
  const out = [];
  for (const [name, { page, regions, assignee }] of Object.entries(results)) {
    const groups = regions.flatMap((region) => region.groups);
    const chips = groups.flatMap((group) =>
      group.chips.map((chip) => ({ chip, values: group.values })),
    );

    const wide = regions.filter(
      (region) =>
        (region.spill && region.spill.scrollWidth > region.spill.clientWidth) ||
        (region.outside && region.outside.length > 0),
    );
    out.push({
      name: `no-sideways:${name}`,
      ok: wide.length === 0 && page.scrollWidth <= page.clientWidth,
      detail: {
        page,
        wide: wide.map(({ name, spill, outside }) => ({
          name,
          spill,
          outside: outside?.slice(0, 3),
        })),
      },
    });

    // The overlong chip may be cut short, but only inside its scope's block
    // and only once it has the whole width of that block to itself.
    const clipped = chips.filter(({ chip, values }) => {
      const cut = chip.textScroll > chip.textClient;
      if (chip.title !== OVERLONG) return cut;
      return !(
        values !== null &&
        chip.left >= values.left - TOLERANCE &&
        chip.right <= values.right + TOLERANCE &&
        (!cut ||
          (Math.abs(chip.left - values.left) <= TOLERANCE &&
            Math.abs(chip.right - values.right) <= TOLERANCE))
      );
    });
    out.push({
      name: `chips-whole:${name}`,
      ok: clipped.length === 0,
      detail: {
        chips: chips.length,
        wrong: clipped.slice(0, 4).map(({ chip, values }) => ({
          ...chip,
          values,
        })),
      },
    });

    const scoped = groups.filter((group) => group.scope);
    const drawn = scoped.filter((group) => !group.unseen);
    const adrift = drawn.filter(({ scope, chips: [first] }) => {
      const middle = (scope.top + scope.bottom) / 2;
      return !(
        first &&
        scope.bottom - scope.top <= first.bottom - first.top + TOLERANCE &&
        middle >= first.top &&
        middle <= first.bottom
      );
    });
    out.push({
      name: `scope-on-first-line:${name}`,
      ok: adrift.length === 0,
      detail: {
        scopes: drawn.length,
        wrong: adrift
          .slice(0, 3)
          .map(({ scope, chips: [first] }) => ({ scope, first })),
      },
    });

    const onBoard = name.startsWith("board-");
    const mistaken = scoped.filter((group) => group.unseen !== onBoard);
    out.push({
      name: `scope-unseen:${name}`,
      ok: mistaken.length === 0,
      detail: {
        scopes: scoped.length,
        wrong: mistaken.slice(0, 3).map(({ scope }) => scope),
      },
    });

    const wrapped = groups.filter(
      (group) => group.values && linesOf(group.chips).length > 1,
    );
    const ragged = wrapped.filter((group) =>
      linesOf(group.chips).some(
        ([start]) => Math.abs(start.left - group.chips[0].left) > TOLERANCE,
      ),
    );
    out.push({
      name: `hanging-indent:${name}`,
      ok: ragged.length === 0,
      detail: {
        wrapped: wrapped.length,
        wrong: ragged.slice(0, 2).map((group) => ({
          scope: group.scope?.text,
          starts: linesOf(group.chips).map(([start]) => start.left),
        })),
      },
    });

    if (SAMPLES[name].assignee)
      out.push({
        name: `assignee-truncated:${name}`,
        ok:
          assignee !== null &&
          assignee.left >= assignee.box.left - TOLERANCE &&
          assignee.right <= assignee.box.right + TOLERANCE &&
          assignee.nameScroll > assignee.nameClient,
        detail: assignee,
      });
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--keep", "--help"].includes(arg))) {
    console.error("Unknown argument. Try --help.");
    return 2;
  }
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const keep = args.includes("--keep");
  let stack;
  let exitCode = 0;
  const runs = [];
  const record = (name, results, requiredRed = []) => {
    const failures = coverage(results, requiredRed.length === 0);
    const outcome = checks(results);
    const red = outcome.filter((c) => !c.ok).map((c) => c.name);
    const pass =
      failures.length === 0 &&
      (requiredRed.length === 0
        ? red.length === 0
        : requiredRed.every((n) => red.includes(n)));
    runs.push({
      name,
      status: pass ? "pass" : "fail",
      coverage: failures,
      requiredRed,
      red,
      checks: outcome,
      results,
    });
    console.log(
      `RUN ${JSON.stringify({ name, pass, coverage: failures, requiredRed, red })}`,
    );
    for (const c of outcome)
      console.log(
        `  ${c.ok ? "ok  " : "RED "} ${c.name} ${JSON.stringify(c.detail)}`,
      );
    if (failures.length > 0) exitCode = 2;
    else if (!pass) exitCode = Math.max(exitCode, 1);
  };

  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "label-wrap-smoke-",
      keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    record("layout", await sweep(browser, fixture, Object.keys(SAMPLES), null));
    for (const [fault, { samples, red }] of Object.entries(FAULTS)) {
      record(
        `fault-${fault}`,
        await sweep(browser, fixture, samples, fault),
        red,
      );
    }
  } catch (error) {
    exitCode = 2;
    runs.push({
      name: "runner-error",
      status: "fail",
      error: error.stack ?? String(error),
    });
    console.error(`label-wrap-smoke: ${error.stack ?? error}`);
  } finally {
    if (stack) {
      if (exitCode !== 0 && !keep) {
        stack.keep = {
          remove: ["attachments", "chrome", "db"],
          message: `kept failure artifacts: ${stack.dir}`,
        };
      }
      try {
        await stack.cleanup();
      } catch (error) {
        exitCode = 2;
        runs.push({
          name: "cleanup-error",
          status: "fail",
          error: error.stack ?? String(error),
        });
      }
    }
  }
  const report = {
    name: "label-wrap-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    runs,
  };
  console.log(`REPORT ${JSON.stringify({ status: report.status, exitCode })}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "label-wrap-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
