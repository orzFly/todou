#!/usr/bin/env node
/**
 * Manual real-Chromium smoke for home's dock (T-904): the left column and
 * the inbox beside `<main>`, a card or its spec opened beside them.
 * Usage: node scripts/home-dock-smoke.mjs [--self-test] [--keep] [--help]
 * Requires the devshell's Node 24+, installed dependencies, flock and
 * CHROMIUM (default /usr/bin/chromium), as browser-layout-smoke.mjs does.
 * Owns an isolated stack, API-seeded projects and cards, browser contexts
 * and cleanup.
 * Exit: 0 every check passes; 1 a check fails; 2 infrastructure, or a
 * self-test fault that no check caught.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `home-dock-smoke — home's dock beside a card, in real Chromium

Usage: node scripts/home-dock-smoke.mjs [--self-test] [--keep] [--help]

Seeds 19 projects (some with uploaded icons), an agent that mentions the
reader, asks questions, pushes a spec and watches a card, then checks:

  widths      At 1024, 1280, 1600 and 1920: the left column (15rem, or a
              strip of icons below 1280), the inbox (26rem) and <main>
              filling the rest to the window's edge, with no sideways scroll.
              In the strip no unread count or online dot overlaps its icon.
  open-card   At 1600: scrolled halfway down the inbox, a row clicked opens
              its card beside the same inbox element, still scrolled where
              it was, the row marked current. The card's details are a
              button at 1280 and a column at 1920.
  spec-review From a card beside the dock, its spec opens beside it too, and
              a Comment review submitted there reaches the server.
  pinned      At 1280, a card and then its spec beside the dock, scrolled
              300px: from the window's top down to the layer pinned in
              <main>, under the see-through header too, every point is that
              layer, none the text scrolled beneath it.
  still       At 1280, a card beside the dock scrolled from its top, by one
              pixel, past where its title mirror appears, and to an end
              that stops short of the window's foot: the dock, its first
              place and its inbox column never move.
  narrow      At 390 there is no dock: a row opens the plain card page, and
              Back returns to the inbox where it was scrolled.
  reload      A card opened beside the dock has it again after a reload; the
              same address opened fresh has none.

--self-test  Also injects seven faults, each of which must turn its check
             red: <main> held to max-w-6xl, the page told it has 4000px of
             room, the inbox replaced by a new element before the click,
             each strip count moved into its icon's corner, the pinned
             layers drawn without the ground above them, the dock resting
             on the header's edge a pixel below where it pins, and the dock
             reaching the window's foot.
--keep       Retain the isolated stack under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 a check failed, 2 infrastructure or an uncaught fault.
`;

const LEFT_FULL = 240;
const LEFT_STRIP = 56;
const MIDDLE = 416;
const TOLERANCE = 1;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A small striped PNG, so a seeded project has an uploaded icon. */
function stripedPng(seed, size = 32) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = [0];
    for (let x = 0; x < size; x++) {
      const on = (x + y) % 16 < 8;
      row.push(on ? seed % 256 : 240, on ? 120 : 240, on ? 200 : 240);
    }
    rows.push(Buffer.from(row));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PROJECTS = [
  ["alpha", "Alpha", "ALP"],
  ["beacon", "Beacon", "BEA"],
  ["cobalt", "Cobalt", "CO"],
  ["delta", "Delta", null],
  ["ember", "Ember", "EMB"],
  ["fjord", "Fjord", "FJ"],
  ["garnet", "Garnet", null],
  ["harbor", "Harbor", "HB"],
  ["iris", "Iris", "IR"],
  ["juniper", "Juniper", null],
  ["kestrel", "Kestrel", "KES"],
  ["lumen", "Lumen", "LUM"],
  ["meadow", "Meadow", null],
  ["nimbus", "Nimbus", "NIM"],
  ["orchid", "Orchid", "OR"],
  ["pylon", "Pylon", "PY"],
  ["quarry", "Quarry", null],
  ["rivet", "Rivet", "RIV"],
  ["sable", "Sable, a project with a rather long name", "SAB"],
];

const TITLES = [
  "tidy the importer",
  "speed up the startup",
  "a title long enough to wrap in the narrow inbox column",
];

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, { token, form, context } = {}) => {
    const headers = {};
    if (!form) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    else if (cookie) headers.cookie = cookie;
    if (context) headers["x-todou-agent-context"] = JSON.stringify(context);
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers,
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(20_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie && !token) cookie = setCookie.split(";", 1)[0];
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const me = await call("GET", "/me");
  await call("PATCH", "/me", { display_name: "Alice Neutral" });
  const agent = await call("POST", "/agents", {
    login: "claude-agent",
    display_name: "Claude Agent",
  });
  const { token } = await call("POST", `/agents/${agent.id}/tokens`, {
    name: "home-dock-smoke",
  });

  const cards = [];
  for (const [index, [slug, name, prefix]] of PROJECTS.entries()) {
    await call("POST", "/projects", { slug, name, description: "" });
    if (prefix) {
      await call("PUT", `/projects/${slug}/references/format`, { prefix });
    }
    if (index % 5 === 1) {
      const form = new FormData();
      form.append(
        "file",
        new File([stripedPng(40 * index)], "icon.png", { type: "image/png" }),
      );
      await call("POST", `/projects/${slug}/icon`, undefined, { form });
    }
    await call("POST", `/projects/${slug}/members`, {
      login: agent.login,
      role: "writer",
    });
    for (let n = 0; n < (index < 8 ? 3 : 1); n++) {
      const issue = await call("POST", `/projects/${slug}/issues`, {
        title: `${name.split(",")[0]} ${n + 1}: ${TITLES[n % 3]}`,
        body: `${"A paragraph of the card's description. ".repeat(40)}`,
      });
      cards.push({ slug, number: issue.number, index });
    }
  }
  // The reader's frontier in each project starts at their first look at the
  // inbox: what came before it is history rather than news.
  await call("GET", "/me/inbox");
  await sleep(50);
  for (const card of cards) {
    const path = `/projects/${card.slug}/issues/${card.number}`;
    await call(
      "POST",
      `${path}/comments`,
      {
        body:
          card.number === 1
            ? `@${me.login} could you look at this?`
            : "An update from the agent.",
      },
      { token },
    );
    for (let k = 0; k < (card.index < 2 ? 6 : 0); k++) {
      await call(
        "POST",
        `${path}/comments`,
        { body: `Timeline entry ${k + 1}. ${"More of it. ".repeat(30)}` },
        { token },
      );
    }
  }
  const asked = cards[0];
  await call(
    "POST",
    `/projects/${asked.slug}/issues/${asked.number}/comments`,
    {
      body: "Two questions before I go on.",
      component: {
        type: "questions",
        questions: [
          {
            question: "Should this cover the importer too?",
            options: [{ label: "Yes" }, { label: "No" }],
          },
          {
            question: "Which order?",
            options: [{ label: "Oldest first" }, { label: "Newest first" }],
          },
        ],
      },
    },
    { token },
  );
  const specCard = cards[3];
  await call(
    "POST",
    `/projects/${specCard.slug}/issues/${specCard.number}/spec/push`,
    {
      message: "plan v1",
      files: [
        {
          path: "proposal.md",
          body: `# Proposal\n\n${"A line of the proposal.\n\n".repeat(30)}`,
        },
        {
          path: "design.md",
          body: `# Design\n\n${"A line of the design.\n\n".repeat(30)}`,
        },
      ],
    },
    { token },
  );
  // An agent watching a card puts a dot on its project in the left column.
  const watched = cards[0];
  await call(
    "PUT",
    `/projects/${watched.slug}/issues/${watched.number}/watch`,
    { ttl_seconds: 3600 },
    {
      token,
      context: { agent: "claude-code", session_id: "home-dock-smoke" },
    },
  );
  if (!cookie.includes("=")) throw new Error("seed received no auth cookie");
  return {
    cookie,
    home: `${stack.webUrl}/`,
    specCard,
    timeline: (slug, number) =>
      call("GET", `/projects/${slug}/issues/${number}/timeline?limit=100`),
  };
}

async function openPage(context, fixture, width, url, { scripts = [] } = {}) {
  const height = width < 640 ? 844 : 900;
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: { width, height, deviceScaleFactor: 1, mobile: width < 640 },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url,
    },
    scripts,
  });
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  await page.navigate(url);
  return page;
}

async function until(page, what, fn, ...args) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(page, fn, ...args);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last})`);
}

// Every face of every font as well as the rows. The fonts come in subsets by
// script, each fetched the first time a page draws a character from it, and
// a subset the card page asks for lays the inbox beside it out again: a
// position measured across that is a measure of the font, not of the dock.
const homeReady = (page) =>
  until(page, "home's inbox rows", async () => {
    if (
      document.querySelectorAll("[data-return-id]").length <= 5 ||
      document.querySelector('a[href="/projects/alpha"]') === null
    ) {
      return false;
    }
    await Promise.all([...document.fonts].map((face) => face.load()));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return document.fonts.status === "loaded";
  });

/**
 * Until the inbox stops growing. Each project group reads its own project to
 * learn whether the reader may change a card's status, and a row grows a
 * couple of pixels when its status turns into a menu: rows above the one a
 * check clicks would otherwise grow under it after the click, and a scroll
 * position compared across that compares two different lists.
 */
async function settled(page) {
  // The reader is the instance's admin, so every row ends with its menu.
  await until(page, "every row's status menu", () =>
    [...document.querySelectorAll("[data-return-id]")].every(
      (row) =>
        row.querySelector('[data-slot="dropdown-menu-trigger"]') !== null,
    ),
  );
  const signature = () =>
    JSON.stringify(
      [...document.querySelectorAll("[data-return-id]")].map((row) =>
        Math.round(row.getBoundingClientRect().height),
      ),
    );
  let last = await evaluate(page, signature);
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const now = await evaluate(page, signature);
    if (now === last) return;
    last = now;
  }
  throw new Error("the inbox never settled");
}

const cardReady = (page) =>
  until(
    page,
    "the card page",
    () =>
      /\/issues\/\d+$/.test(location.pathname) &&
      document.querySelector('main [data-testid="issue-title-block"]') !== null,
  );

async function click(page, center) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: center.x,
      y: center.y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
}

async function clickSelector(page, selector) {
  const center = await until(
    page,
    selector,
    (wanted) => {
      const element = document.querySelector(wanted);
      if (!element) return null;
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
    selector,
  );
  await click(page, center);
}

/** Geometry of the dock and <main> at one window width. */
function measureWidths() {
  const rect = (element) => {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { left: box.left, right: box.right, width: box.width };
  };
  const nav = document.querySelector('nav[aria-label="Home"]');
  const links = nav ? [...nav.querySelectorAll("a")] : [];
  return {
    left: rect(document.querySelector("[data-dock] > :first-child")),
    middle: rect(document.querySelector("[data-dock-inbox]")),
    main: rect(document.querySelector("main")),
    clientWidth: document.documentElement.clientWidth,
    // The root's own box: the page keeps a gutter for a scrollbar on every
    // page (T-821), which `clientWidth` counts as page and the box does not.
    edge: document.documentElement.getBoundingClientRect().right,
    scrollWidth: document.documentElement.scrollWidth,
    // A strip row's unread count and online dot, against the icon they
    // belong to: a REF fills its box, so anything over the box covers it.
    marks: links.flatMap((link) => {
      const icon = link.querySelector("[data-strip-icon]");
      if (icon === null) return [];
      const box = icon.getBoundingClientRect();
      return [
        ...link.querySelectorAll('[data-slot="badge"], [data-online-dot]'),
      ].map((mark) => {
        const m = mark.getBoundingClientRect();
        return {
          link: link.getAttribute("aria-label"),
          kind: mark.dataset.slot === "badge" ? "count" : "dot",
          over:
            m.left < box.right &&
            m.right > box.left &&
            m.top < box.bottom &&
            m.bottom > box.top,
        };
      });
    }),
    // A strip names each link and keeps its words for a screen reader.
    strip:
      links.length > 0 &&
      links.every((link) => {
        const label = link.getAttribute("aria-label");
        return (
          label &&
          [...link.querySelectorAll(".sr-only")].some(
            // The name, then the REF where the project has one.
            (span) => span.textContent?.startsWith(label),
          )
        );
      }),
  };
}

function judgeWidths(width, m) {
  const failures = [];
  const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
  if (!m.left || !m.middle || !m.main) return ["dock-missing"];
  const strip = width < 1280;
  if (!near(m.left.width, strip ? LEFT_STRIP : LEFT_FULL)) {
    failures.push(`left-width-${Math.round(m.left.width)}`);
  }
  if (strip !== m.strip)
    failures.push(strip ? "not-a-strip" : "strip-too-wide");
  if (strip) {
    for (const mark of m.marks) {
      if (mark.over) failures.push(`${mark.kind}-over-icon:${mark.link}`);
    }
  }
  if (!near(m.middle.width, MIDDLE)) {
    failures.push(`middle-width-${Math.round(m.middle.width)}`);
  }
  if (!near(m.middle.left, m.left.right))
    failures.push("middle-not-beside-left");
  if (!near(m.main.left, m.middle.right))
    failures.push("main-not-beside-middle");
  if (!near(m.main.right, m.edge)) failures.push("main-short-of-edge");
  if (!near(m.main.width, m.edge - m.middle.right)) {
    failures.push(`main-width-${Math.round(m.main.width)}`);
  }
  if (m.scrollWidth > m.clientWidth) failures.push("sideways-scroll");
  return failures;
}

/** The strip as it was drawn before: each count in its icon's corner. */
function countOnIcon() {
  for (const link of document.querySelectorAll('nav[aria-label="Home"] a')) {
    const icon = link.querySelector("[data-strip-icon]");
    const count = link.querySelector('[data-slot="badge"]');
    if (icon === null || count === null) continue;
    Object.assign(count.style, {
      position: "absolute",
      top: "-4px",
      right: "-6px",
    });
    icon.append(count);
  }
}

async function checkWidths(
  context,
  fixture,
  { fault = null, widths = [1024, 1280, 1600, 1920] } = {},
) {
  const failures = [];
  const measured = {};
  for (const width of widths) {
    const page = await openPage(context, fixture, width, fixture.home);
    try {
      await homeReady(page);
      // The seeded watch mark's dot comes with the project's watchers, which
      // the rows do not wait for.
      if (width < 1280) {
        await until(
          page,
          "the strip's online dot",
          () =>
            document.querySelector(
              'nav[aria-label="Home"] [data-online-dot]',
            ) !== null,
        );
      }
      if (fault === "main-max-w-6xl") {
        await evaluate(page, () => {
          document.querySelector("main").classList.add("max-w-6xl");
        });
        await sleep(200);
      }
      if (fault === "count-on-icon") {
        await evaluate(page, countOnIcon);
        await sleep(200);
      }
      const m = await evaluate(page, measureWidths);
      measured[width] = m;
      for (const failure of judgeWidths(width, m)) {
        failures.push(`${width}:${failure}`);
      }
      if (width < 1280 && !m.marks.some((mark) => mark.kind === "count")) {
        return { failures: [`${width}:strip-without-a-count`], coverage: true };
      }
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

/** Each project group of the inbox: where it starts, and how tall it is. */
function inboxLayout() {
  const inbox = document.querySelector("[data-dock-inbox]");
  if (inbox === null) return [];
  const origin = inbox.getBoundingClientRect().top - inbox.scrollTop;
  return [...inbox.querySelectorAll('[data-slot="card"]')].map((card) => {
    const box = card.getBoundingClientRect();
    return [
      card.querySelector("a")?.getAttribute("href") ?? null,
      Math.round(box.top - origin),
      Math.round(box.height),
    ];
  });
}

/** Pick a row link fully inside the inbox column's visible box. */
function visibleRow() {
  const inbox = document.querySelector("[data-dock-inbox]");
  const box = inbox.getBoundingClientRect();
  for (const row of inbox.querySelectorAll("[data-return-id]")) {
    const link = [...row.querySelectorAll("a")].find((a) =>
      /\/issues\/\d+$/.test(a.getAttribute("href") ?? ""),
    );
    if (!link) continue;
    const r = link.getBoundingClientRect();
    if (r.top > box.top + 40 && r.bottom < box.bottom - 40) {
      return {
        href: link.getAttribute("href"),
        top: r.top,
        x: r.left + Math.min(r.width / 2, 40),
        y: r.top + r.height / 2,
      };
    }
  }
  return null;
}

async function checkOpenCard(context, fixture, { remount = false } = {}) {
  const failures = [];
  const page = await openPage(context, fixture, 1600, fixture.home);
  try {
    await homeReady(page);
    await settled(page);
    const before = await evaluate(page, () => {
      const inbox = document.querySelector("[data-dock-inbox]");
      inbox.scrollTop = Math.round(
        (inbox.scrollHeight - inbox.clientHeight) / 2,
      );
      inbox.__homeDockProbe = true;
      return {
        scrollTop: inbox.scrollTop,
        room: inbox.scrollHeight - inbox.clientHeight,
      };
    });
    const layoutBefore = await evaluate(page, inboxLayout);
    if (before.room < 200)
      return { failures: ["inbox-too-short-to-scroll"], coverage: true };
    await sleep(300);
    const row = await evaluate(page, visibleRow);
    if (!row) return { failures: ["no-visible-row"], coverage: true };
    if (remount) {
      await evaluate(page, () => {
        const inbox = document.querySelector("[data-dock-inbox]");
        const top = inbox.scrollTop;
        const copy = inbox.cloneNode(true);
        inbox.replaceWith(copy);
        copy.scrollTop = top;
      });
    }
    await click(page, row);
    await cardReady(page);
    await sleep(500);
    const after = await evaluate(
      page,
      (href) => {
        const inbox = document.querySelector("[data-dock-inbox]");
        const link = inbox?.querySelector(`a[href="${href}"]`);
        return {
          path: location.pathname,
          same: inbox?.__homeDockProbe === true,
          scrollTop: inbox?.scrollTop ?? null,
          rowTop: link?.getBoundingClientRect().top ?? null,
          current: link?.getAttribute("aria-current") ?? null,
        };
      },
      row.href,
    );
    if (after.path !== row.href) failures.push("did-not-open-the-row");
    if (!after.same) failures.push("inbox-remounted");
    if (
      after.scrollTop === null ||
      Math.abs(after.scrollTop - before.scrollTop) > 1
    ) {
      failures.push(`inbox-scrolled-${before.scrollTop}-to-${after.scrollTop}`);
    }
    // Where the reader's eye was: the row they clicked, on screen.
    if (after.rowTop === null || Math.abs(after.rowTop - row.top) > 1) {
      failures.push(`row-moved-${Math.round(row.top)}-to-${after.rowTop}`);
    }
    if (after.current !== "page") failures.push("row-not-current");
    // Which groups moved or changed height, for a failure to say why.
    const layoutAfter = await evaluate(page, inboxLayout);
    const changed = layoutAfter.filter(
      (group, index) =>
        JSON.stringify(group) !== JSON.stringify(layoutBefore[index]),
    );
    return {
      failures,
      before,
      after,
      layoutBefore: layoutBefore.slice(0, 6),
      changed: changed.slice(0, 6),
    };
  } finally {
    await page.close();
  }
}

/**
 * The card's details at a window width, opened from home: a button and a
 * sheet when the column beside the dock is narrower than lg, a column of
 * their own when it is not.
 */
async function checkDetails(context, fixture, width, { scripts = [] } = {}) {
  const page = await openPage(context, fixture, width, fixture.home, {
    scripts,
  });
  try {
    await homeReady(page);
    await clickSelector(page, '[data-dock-inbox] a[href$="/issues/2"]');
    await cardReady(page);
    await sleep(300);
    const shape = await evaluate(page, () => ({
      dock: document.querySelector("[data-dock]") !== null,
      aside: document.querySelector("main aside") !== null,
      button:
        document.querySelector('main button[aria-label="Details"]') !== null,
      back: document.querySelectorAll('main a[aria-label^="Back to"]').length,
    }));
    const failures = [];
    if (!shape.dock) failures.push("no-dock");
    const wide = width >= 1920;
    if (wide && !shape.aside) failures.push("no-details-column");
    if (!wide && (shape.aside || !shape.button))
      failures.push("details-not-a-button");
    if (shape.back > 0) failures.push("back-control-beside-dock");
    return { failures, shape };
  } finally {
    await page.close();
  }
}

/** Pretend `<main>` has 4000px of room: the page laid out by the window. */
const WIDE_MAIN = `(() => {
  const real = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
  Object.defineProperty(Element.prototype, "clientWidth", {
    configurable: true,
    get() { return this.tagName === "MAIN" ? 4000 : real.get.call(this); },
  });
})();`;

async function checkSpecReview(context, fixture) {
  const { specCard } = fixture;
  const page = await openPage(context, fixture, 1600, fixture.home);
  const token = `home-dock-smoke-${Date.now()}`;
  try {
    await homeReady(page);
    await clickSelector(
      page,
      `[data-dock-inbox] a[href="/projects/${specCard.slug}/issues/${specCard.number}"]`,
    );
    await cardReady(page);
    // The timeline's spec event: below lg the details, which list the
    // files, are behind a button.
    await clickSelector(page, 'main a[href$="/spec?v=1"]');
    await until(
      page,
      "the spec page",
      () =>
        /\/spec$/.test(location.pathname) &&
        [...document.querySelectorAll("main button")].some((b) =>
          b.textContent.includes("Finish review"),
        ),
    );
    await evaluate(page, () =>
      [...document.querySelectorAll("main button")]
        .find((b) => b.textContent.includes("Finish review"))
        .click(),
    );
    await until(page, "the review dialog's editor", () => {
      const editor = document.querySelector('[role="dialog"] .cm-content');
      if (!editor) return false;
      editor.focus();
      return document.activeElement === editor;
    });
    await page.send("Input.insertText", { text: token });
    await until(page, "Comment to be enabled", () =>
      [...document.querySelectorAll('[role="dialog"] button')].some(
        (b) => b.textContent.trim() === "Comment" && !b.disabled,
      ),
    );
    await evaluate(page, () =>
      [...document.querySelectorAll('[role="dialog"] button')]
        .find((b) => b.textContent.trim() === "Comment")
        .click(),
    );
    await until(
      page,
      "the dialog to close",
      () => document.querySelector('[role="dialog"]') === null,
    );
    const failures = [];
    const state = await evaluate(page, () => ({
      path: location.pathname,
      dock: document.querySelector("[data-dock]") !== null,
      rail: document.querySelector('main nav[aria-label="Files"]') !== null,
      back: document.querySelectorAll('main a[aria-label^="Back to"]').length,
    }));
    if (!state.dock) failures.push("no-dock-beside-spec");
    if (state.rail) failures.push("file-rail-in-narrow-column");
    if (state.back > 0) failures.push("back-control-beside-dock");
    const timeline = await fixture.timeline(specCard.slug, specCard.number);
    if (!JSON.stringify(timeline).includes(token)) {
      failures.push("review-not-on-server");
    }
    return { failures, state };
  } finally {
    await page.close();
  }
}

/**
 * What shows above the layer pinned at the top of `<main>`, scrolled well
 * past it: the header over it is see-through, so the band from the window's
 * top to the pinned layer has to be that layer's ground, not the text
 * scrolled beneath. Hit-testing follows paint order, so with the header and
 * the ground let through to the pointer, every point in the band must land
 * on the pinned layer.
 */
function abovePinned() {
  const main = document.querySelector("main");
  const pinned = [...main.querySelectorAll(".sticky")].filter((element) => {
    const style = getComputedStyle(element);
    return (
      style.position === "sticky" &&
      Math.abs(
        element.getBoundingClientRect().top - Number.parseFloat(style.top),
      ) < 1
    );
  });
  if (pinned.length === 0) return { pinned: 0, band: 0, leaks: [] };
  const top = Math.min(...pinned.map((e) => e.getBoundingClientRect().top));
  const box = main.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const probe = document.createElement("style");
  probe.textContent =
    "header { pointer-events: none !important; } main .sticky::after { pointer-events: auto !important; }";
  document.head.append(probe);
  const leaks = [];
  for (let y = 1; y < top; y += 4) {
    const hit = document.elementFromPoint(x, y);
    if (!pinned.some((layer) => layer.contains(hit))) {
      leaks.push({ y, hit: hit?.tagName ?? null });
    }
  }
  probe.remove();
  return { pinned: pinned.length, band: Math.round(top), leaks };
}

/** The pinned layers drawn without their ground. */
const NO_GROUND = `(() => {
  const style = document.createElement("style");
  style.textContent = "main .sticky::after { display: none !important; }";
  addEventListener("DOMContentLoaded", () => document.head.append(style));
})();`;

async function checkPinned(context, fixture, { scripts = [] } = {}) {
  const { specCard } = fixture;
  const page = await openPage(context, fixture, 1280, fixture.home, {
    scripts,
  });
  const measured = {};
  const failures = [];
  const judge = async (where) => {
    // The page grows as its text arrives after the toolbar does.
    await until(page, `${where} scrolled 300px`, () => {
      window.scrollTo(0, 300);
      return window.scrollY >= 300;
    });
    await sleep(300);
    const m = await evaluate(page, abovePinned);
    measured[where] = m;
    if (m.pinned === 0 || m.band < 8) return `${where}:nothing-pinned`;
    if (m.leaks.length > 0) failures.push(`${where}:text-above-pinned`);
    return null;
  };
  try {
    await homeReady(page);
    await clickSelector(
      page,
      `[data-dock-inbox] a[href="/projects/${specCard.slug}/issues/${specCard.number}"]`,
    );
    await cardReady(page);
    const card = await judge("card");
    if (card) return { failures: [card], coverage: true, measured };
    await evaluate(page, () => window.scrollTo(0, 0));
    await clickSelector(page, 'main a[href$="/spec?v=1"]');
    await until(
      page,
      "the spec page",
      () =>
        /\/spec$/.test(location.pathname) &&
        [...document.querySelectorAll("main button")].some((b) =>
          b.textContent.includes("Finish review"),
        ),
    );
    const spec = await judge("spec");
    if (spec) return { failures: [spec], coverage: true, measured };
    return { failures, measured };
  } finally {
    await page.close();
  }
}

/**
 * Where the dock stands, and the first thing in each of its columns. Not an
 * inbox row: opening a card marks it read, which can move the rows inside a
 * column that has not moved.
 */
function dockPlace() {
  const dock = document.querySelector("[data-dock]");
  const top = (selector) =>
    dock.querySelector(selector)?.getBoundingClientRect().top ?? null;
  const box = dock.getBoundingClientRect();
  return {
    scrollY: window.scrollY,
    top: box.top,
    bottom: box.bottom,
    place: top('nav[aria-label="Home"] a'),
    inbox: top("[data-dock-inbox]"),
    // The end of the grid the dock is pinned within, against the window's.
    pageEnd: dock.parentElement.getBoundingClientRect().bottom,
    foot: window.innerHeight,
    mirror:
      document.querySelector('[data-testid="floating-title-bar"]')?.dataset
        .state ?? null,
  };
}

/**
 * The page made to end three quarters of the way through a pixel. The
 * window's scroll range rounds that up, so scrolled to its end the page stops
 * a quarter of a pixel short of the window's foot, and pushes a dock reaching
 * the foot up by that much. Left to the seeded text, whether the check saw it
 * would depend on where the card's lines happen to end.
 */
function endInAFraction() {
  const grid = document.querySelector("[data-dock]").parentElement;
  const end = grid.getBoundingClientRect().bottom + window.scrollY;
  const spacer = document.createElement("div");
  spacer.style.height = `${(((0.75 - (end % 1)) % 1) + 1) % 1}px`;
  document.querySelector("main").append(spacer);
}

/**
 * The dock holds still while the card beside it scrolls: at rest, at the
 * first pixel of scroll, once the card's title mirror is up, and at the
 * page's end. It used to rest a pixel below where it pins, and the whole dock
 * rose that pixel as the page began to move (T-931).
 */
async function checkStill(context, fixture, { fault = null } = {}) {
  const { specCard } = fixture;
  const page = await openPage(context, fixture, 1280, fixture.home);
  try {
    await homeReady(page);
    await clickSelector(
      page,
      `[data-dock-inbox] a[href="/projects/${specCard.slug}/issues/${specCard.number}"]`,
    );
    await cardReady(page);
    // The timeline arrives after the heading, and fills in above its end a
    // few entries at a time.
    let height = null;
    let steady = 0;
    for (let i = 0; i < 80 && steady < 4; i++) {
      await sleep(250);
      const now = await evaluate(
        page,
        () => document.documentElement.scrollHeight,
      );
      steady = now === height ? steady + 1 : 0;
      height = now;
    }
    if (steady < 4) return { failures: ["card-never-settled"], coverage: true };
    // The card has landed at its end, and is held there until the reader's
    // first input: scrolled by script alone, it would be put back at the end
    // as the spacer below resizes it.
    const center = await evaluate(page, () => {
      const box = document.querySelector("main").getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...center,
      deltaX: 0,
      deltaY: -100,
    });
    await sleep(300);
    await evaluate(page, endInAFraction);
    if (fault === "on-the-edge") {
      await evaluate(page, () => {
        document.querySelector("[data-dock]").style.marginTop = "0px";
      });
    }
    if (fault === "to-the-foot") {
      await evaluate(page, () => {
        const dock = document.querySelector("[data-dock]");
        dock.style.height = `calc(100dvh - ${dock.getBoundingClientRect().top}px)`;
      });
    }
    const places = [];
    for (const y of [0, 1, 300, "end"]) {
      await evaluate(
        page,
        (to) =>
          window.scrollTo(
            0,
            to === "end" ? document.documentElement.scrollHeight : to,
          ),
        y,
      );
      await sleep(300);
      places.push(await evaluate(page, dockPlace));
    }
    const [rest, first, mirrored, end] = places;
    // What each place is there to cross: the first pixel of scroll, the
    // title mirror coming up, and an end short of the window's foot.
    const coverage = [];
    if (rest.scrollY !== 0 || first.scrollY !== 1 || mirrored.scrollY !== 300)
      coverage.push("scroll-not-placed");
    if (end.scrollY <= mirrored.scrollY) coverage.push("card-too-short");
    if (rest.mirror !== "hidden" || mirrored.mirror !== "shown")
      coverage.push("title-mirror-not-crossed");
    if (!(end.pageEnd < end.foot - 0.1)) coverage.push("page-ends-at-foot");
    if (coverage.length > 0) {
      return { failures: coverage, coverage: true, places };
    }
    const failures = [];
    for (const at of [first, mirrored, end]) {
      for (const key of ["top", "bottom", "place", "inbox"]) {
        if (at[key] === null || Math.abs(at[key] - rest[key]) > 0.01) {
          failures.push(`${at.scrollY}:${key}-${rest[key]}-to-${at[key]}`);
        }
      }
    }
    return { failures, places };
  } finally {
    await page.close();
  }
}

async function checkNarrow(context, fixture) {
  const page = await openPage(context, fixture, 390, fixture.home);
  try {
    // Every font face first, as on the wide home (`homeReady`).
    await until(page, "the narrow inbox", async () => {
      if (document.querySelectorAll("[data-return-id]").length <= 5) {
        return false;
      }
      await Promise.all([...document.fonts].map((face) => face.load()));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return document.fonts.status === "loaded";
    });
    await settled(page);
    const before = await evaluate(page, () => {
      window.scrollTo(
        0,
        Math.round((document.documentElement.scrollHeight - innerHeight) / 2),
      );
      return window.scrollY;
    });
    await sleep(400);
    const row = await evaluate(page, () => {
      for (const row of document.querySelectorAll("[data-return-id]")) {
        const link = [...row.querySelectorAll("a")].find((a) =>
          /\/issues\/\d+$/.test(a.getAttribute("href") ?? ""),
        );
        const r = link?.getBoundingClientRect();
        if (r && r.top > 120 && r.bottom < innerHeight - 120) {
          return {
            href: link.getAttribute("href"),
            x: r.left + 20,
            y: r.top + r.height / 2,
          };
        }
      }
      return null;
    });
    if (!row) return { failures: ["no-visible-row"] };
    await click(page, row);
    await cardReady(page);
    const failures = [];
    const docked = await evaluate(
      page,
      () => document.querySelector("[data-dock]") !== null,
    );
    if (docked) failures.push("dock-on-a-phone");
    await evaluate(page, () => history.back());
    await until(page, "home again", () => location.pathname === "/");
    await sleep(1500);
    const after = await evaluate(page, () => window.scrollY);
    if (Math.abs(after - before) > 2)
      failures.push(`scrolled-${before}-to-${after}`);
    return { failures, before, after };
  } finally {
    await page.close();
  }
}

async function checkReload(browser, context, fixture) {
  const page = await openPage(context, fixture, 1600, fixture.home);
  const failures = [];
  let url;
  try {
    await homeReady(page);
    await clickSelector(page, '[data-dock-inbox] a[href$="/issues/3"]');
    await cardReady(page);
    url = await evaluate(page, () => {
      // Gone with the document: what tells the reloaded page from this one.
      window.__homeDockBeforeReload = true;
      return location.href;
    });
    await page.send("Page.reload");
    await until(
      page,
      "the reloaded document",
      () => window.__homeDockBeforeReload === undefined,
    );
    await cardReady(page);
    await sleep(300);
    const docked = await evaluate(
      page,
      () => document.querySelector("[data-dock]") !== null,
    );
    if (!docked) failures.push("dock-lost-on-reload");
  } finally {
    await page.close();
  }
  const fresh = await browser.newContext();
  try {
    const page2 = await openPage(fresh, fixture, 1600, url);
    try {
      await cardReady(page2);
      await sleep(300);
      const docked = await evaluate(
        page2,
        () => document.querySelector("[data-dock]") !== null,
      );
      if (docked) failures.push("dock-on-a-fresh-tab");
    } finally {
      await page2.close();
    }
  } finally {
    await fresh.close();
  }
  return { failures };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--keep", "--help", "--self-test"].includes(arg))) {
    console.error("Unknown argument. Try --help.");
    return 2;
  }
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const keep = args.includes("--keep");
  const selfTest = args.includes("--self-test");
  let stack;
  let exitCode = 0;
  const cases = [];
  const record = (name, result, { fault = false } = {}) => {
    const red = result.failures.length > 0;
    // A fault is caught when its check goes red; one that leaves it green is
    // a check that cannot see what it claims to. Red because the check never
    // reached what it looks at is not caught either.
    const pass = !result.coverage && (fault ? red : !red);
    const entry = { name, status: pass ? "pass" : "fail", fault, ...result };
    cases.push(entry);
    console.log(`CASE ${JSON.stringify(entry)}`);
    if (!pass) exitCode = Math.max(exitCode, fault || result.coverage ? 2 : 1);
  };
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "home-dock-smoke-",
      keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const context = await browser.newContext();
    try {
      record("widths", await checkWidths(context, fixture));
      record("open-card", await checkOpenCard(context, fixture));
      record("details-1280", await checkDetails(context, fixture, 1280));
      record("details-1920", await checkDetails(context, fixture, 1920));
      record("spec-review", await checkSpecReview(context, fixture));
      record("pinned", await checkPinned(context, fixture));
      record("still", await checkStill(context, fixture));
      record("narrow", await checkNarrow(context, fixture));
      record("reload", await checkReload(browser, context, fixture));
      if (selfTest) {
        record(
          "fault-main-max-w-6xl",
          await checkWidths(context, fixture, { fault: "main-max-w-6xl" }),
          { fault: true },
        );
        record(
          "fault-width-from-window",
          await checkDetails(context, fixture, 1280, { scripts: [WIDE_MAIN] }),
          { fault: true },
        );
        record(
          "fault-inbox-remounted",
          await checkOpenCard(context, fixture, { remount: true }),
          { fault: true },
        );
        record(
          "fault-count-on-icon",
          await checkWidths(context, fixture, {
            fault: "count-on-icon",
            widths: [1024],
          }),
          { fault: true },
        );
        record(
          "fault-pinned-without-ground",
          await checkPinned(context, fixture, { scripts: [NO_GROUND] }),
          { fault: true },
        );
        record(
          "fault-dock-on-the-edge",
          await checkStill(context, fixture, { fault: "on-the-edge" }),
          { fault: true },
        );
        record(
          "fault-dock-to-the-foot",
          await checkStill(context, fixture, { fault: "to-the-foot" }),
          { fault: true },
        );
      }
    } finally {
      await context.close();
    }
  } catch (error) {
    exitCode = 2;
    cases.push({
      name: "runner-error",
      status: "fail",
      error: error.stack ?? String(error),
    });
    console.error(`home-dock-smoke: ${error.stack ?? error}`);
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
        cases.push({
          name: "cleanup-error",
          status: "fail",
          error: error.stack ?? String(error),
        });
      }
    }
  }
  const report = {
    name: "home-dock-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "home-dock-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
