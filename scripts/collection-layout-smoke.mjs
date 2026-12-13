#!/usr/bin/env node
/**
 * Manual real-Chromium smoke for the shell's collections (T-936): the inbox,
 * a project's list and its board in the pane beside the sidebar, and a card
 * or its spec opened from one beside it, over it or in its place.
 * Usage: node scripts/collection-layout-smoke.mjs [--self-test] [--keep] [--help]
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
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NAME = "collection-layout-smoke";
const HELP = `${NAME} — the collections beside, under and instead of a card, in real Chromium

Usage: node scripts/${NAME}.mjs [--self-test] [--keep] [--help]

Seeds four projects, one of them with thirty cards and a spec, and an agent
whose comments fill the inbox, then checks, each at the page's layout width
(the root's box, the window less the scrollbar's gutter):

  same-address  At 1800 and 1600, a row of the inbox and of the list links
                its card without \`from\`. Ctrl+click leaves the tab where it
                is and opens that link in a new one. A plain click goes to
                the link with \`from\` added and opens the card beside the
                collection, the sidebar there at 1800 and gone at 1600; a
                card of the board, linked the same way, opens over it. The
                row's link opened in a tab of its own is the card alone: no
                collection, no sidebar. The address the click went to,
                opened in a tab of its own and reloaded, is drawn as the
                click drew it. The ✕ steps back in the tab it was opened in
                (the history no longer, Forward opens the card again) and
                replaces the address in a tab of its own.
  clean-hrefs   At 1600, the inbox, the list and the board, a card opened
                from each, and the spec page of one opened from the inbox:
                no link anywhere on them carries from=inbox, list or board.
  narrow        At 390 the card slides in over the inbox, and its ← goes
                back to the inbox, sliding out.
  float         At 1152 from the inbox and the list, and at 1600 from the
                board, the card opens on a page over the collection, as wide
                as the card or the window less 64px, centred, 24px under the
                header, with the collection held inert under it. A click on
                the scrim closes it, and so does Escape, though not while the
                focus is in the comment box; closed, the focus is back on
                the row.
  resize        A card open beside the list, the window dragged through
                1800, 1712, 1711, 1600, 1472, 1471, 1152, 900 and back: the
                card and the list stay the same elements, the list scrolled
                where it was, until the pane goes below 1024. The card is
                1056px at 1712, 1472 and 1471, 1295px at 1711, and over the
                list as wide as the card or the window less 64px.
  pinned-row    At 1800 and 1600 the row a card opens from, and the row of
                the card closing, stand within a pixel of where they were.
  motion        At 1600 the opening plays the row's three moves, with frames
                at 0, 100 and 200ms kept beside the report; asked for less
                motion, no animation in the transition moves anything.
  window-scroll Beside the list, over it and alone: a #comment- address stops
                under the pinned title, and a reply lands the page at its
                end.
  paste-ref     A card's address with ?from=inbox, put in a comment, is drawn
                as a reference to the card.
  spec-review   From a card beside the inbox, its spec opens beside it too,
                with its ✕ and no back arrow, and a Comment review submitted
                there reaches the server.
  pinned        A card and then its spec beside the inbox and over it,
                scrolled 300px: from the window's top down to the layer
                pinned in <main>, every point is that layer.
  still         A card beside the inbox scrolled from its top, by a pixel,
                past its title mirror and to its end: the pane, its first
                place and its collection never move.

A tab of its own here is a page opened at the card's address in the same
browser; CDP opens it on about:blank first, so its own first entry is the
one at index 0 rather than a history one entry long.

--self-test  Also injects six faults, each of which must turn its check
             red: the router dropping \`from\` from every address, the ✕
             adding an entry instead of stepping back, the page measured a
             pixel narrower than it is, the list replaced by a new element
             before the card opens, the scrim letting a click through, and
             every link to a card or its spec given \`from\`, which runs
             same-address and clean-hrefs both.
--keep       Retain the isolated stack under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 a check failed, 2 infrastructure or an uncaught fault.
`;

const SIDEBAR = 240;
const COLUMN = 416;
const CARD = 1056;
const TOLERANCE = 1;

const PROJECTS = [
  ["alpha", "Alpha", "ALP", 30],
  ["beacon", "Beacon", "BEA", 4],
  ["cobalt", "Cobalt", null, 4],
  ["delta", "Delta", "DEL", 4],
];

const TITLES = [
  "tidy the importer",
  "speed up the startup",
  "a title long enough to wrap in the narrow column, and then some more",
  "fix the flaky export",
  "review the onboarding copy",
];

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, { token, context } = {}) => {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    else if (cookie) headers.cookie = cookie;
    if (context) headers["x-todou-agent-context"] = JSON.stringify(context);
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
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
    name: NAME,
  });
  const cards = [];
  for (const [slug, name, prefix, count] of PROJECTS) {
    await call("POST", "/projects", { slug, name, description: "" });
    if (prefix) {
      await call("PUT", `/projects/${slug}/references/format`, { prefix });
    }
    await call("POST", `/projects/${slug}/members`, {
      login: agent.login,
      role: "writer",
    });
    for (let n = 0; n < count; n++) {
      const issue = await call("POST", `/projects/${slug}/issues`, {
        title: `${name} ${n + 1}: ${TITLES[n % TITLES.length]}`,
        body: `${"A paragraph of the card's description. ".repeat(30)}`,
      });
      cards.push({ slug, number: issue.number, n });
    }
  }
  // The reader's frontier in each project starts at their first look at the
  // inbox: what came before it is history rather than news.
  await call("GET", "/me/inbox");
  await sleep(50);
  const comments = [];
  for (const card of cards) {
    const path = `/projects/${card.slug}/issues/${card.number}`;
    const deep = card.slug === "alpha" && card.n === 0;
    for (let k = 0; k < (deep ? 10 : 1); k++) {
      const comment = await call(
        "POST",
        `${path}/comments`,
        {
          body: deep
            ? `Timeline entry ${k + 1}. ${"More of it. ".repeat(40)}`
            : `An update from the agent. ${"More words. ".repeat(card.n % 4)}`,
        },
        { token },
      );
      if (deep) comments.push(comment.id);
    }
  }
  // The card with the long timeline, so it and its spec both scroll.
  const specCard = cards[0];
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
  if (!cookie.includes("=")) throw new Error("seed received no auth cookie");
  return {
    me,
    cookie,
    web: stack.webUrl,
    specCard,
    deepCard: { slug: "alpha", number: cards[0].number, comments },
    timeline: (slug, number) =>
      call("GET", `/projects/${slug}/issues/${number}/timeline?limit=100`),
  };
}

/**
 * A page whose root lays out `width` pixels: the window is made wider by the
 * gutter the root keeps for a scrollbar (T-821), which Chromium also counts
 * in `clientWidth`, so the window is fitted until the root's own box is it.
 */
async function openPage(
  context,
  fixture,
  width,
  path,
  { scripts = [], reduced = false } = {},
) {
  const height = width < 640 ? 844 : 900;
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: {
      width: width + (width < 640 ? 0 : fixture.gutter),
      height,
      deviceScaleFactor: 1,
      mobile: width < 640,
    },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url: fixture.web,
    },
    scripts: [RECORD_TRANSITIONS, ...scripts],
  });
  page.layoutWidth = width;
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  if (reduced) {
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
  }
  await page.navigate(`${fixture.web}${path}`);
  await until(
    page,
    "the shell",
    () => document.querySelector("header") !== null,
  );
  await fitWidth(page, width, fixture.gutter);
  return page;
}

/**
 * Resize until the root lays out exactly `width` pixels. Measured by its
 * computed width, which no script the page runs can misreport: one of the
 * self-test's faults is exactly that.
 */
async function fitWidth(page, width, gutter = 0) {
  const height = width < 640 ? 844 : 900;
  // Straight to the window the gutter says, so a resize passes through no
  // width on the way that the reader's would not.
  let window = width + (width < 640 ? 0 : gutter);
  for (let i = 0; i < 4; i++) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: window,
      height,
      deviceScaleFactor: 1,
      mobile: width < 640,
    });
    await sleep(150);
    const root = await evaluate(page, () =>
      Math.round(
        Number.parseFloat(getComputedStyle(document.documentElement).width),
      ),
    );
    if (root === width) {
      page.layoutWidth = width;
      return;
    }
    window += width - root;
  }
  throw new Error(`could not fit the root to ${width}px`);
}

/**
 * Every view transition animation seen, by pseudo-element and name, and
 * whether any of them moves anything: collected from the first frame, so a
 * transition over before a check looks is still on the record.
 */
const RECORD_TRANSITIONS = `(() => {
  window.__vt = [];
  window.__vtMoves = [];
  // Every transition started, by its types, and whether it played: under
  // load a frame can come too late to see a 150ms animation run, and the
  // router's own start is the record that cannot be missed.
  window.__vtStarts = [];
  const start = document.startViewTransition;
  if (start) {
    document.startViewTransition = function (arg) {
      const transition = start.call(document, arg);
      const entry = { types: arg && arg.types ? [...arg.types] : [], played: null };
      window.__vtStarts.push(entry);
      transition.ready.then(
        () => { entry.played = true; },
        (error) => { entry.played = String(error && error.message); },
      );
      return transition;
    };
  }
  const seen = new Set();
  const tick = () => {
    for (const animation of document.getAnimations()) {
      const pseudo = animation.effect && animation.effect.pseudoElement;
      if (!pseudo || !pseudo.startsWith("::view-transition")) continue;
      if (seen.has(animation)) continue;
      seen.add(animation);
      const name = pseudo + " " + animation.animationName;
      window.__vt.push(name);
      const moves = animation.effect
        .getKeyframes()
        .some((frame) => frame.transform !== undefined && frame.transform !== "none");
      if (moves) window.__vtMoves.push(name);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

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

/** Rows in the collection, every font face loaded, and nothing still growing. */
async function collectionReady(page, where = "[data-pane-collection]") {
  await until(
    page,
    "the collection's rows",
    async (selector) => {
      if (document.querySelectorAll(`${selector} [data-return-id]`).length < 4)
        return false;
      await Promise.all([...document.fonts].map((face) => face.load()));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return document.fonts.status === "loaded";
    },
    where,
  );
  const signature = (selector) =>
    JSON.stringify(
      [...document.querySelectorAll(`${selector} [data-return-id]`)].map(
        (row) => Math.round(row.getBoundingClientRect().height),
      ),
    );
  let last = await evaluate(page, signature, where);
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    const now = await evaluate(page, signature, where);
    if (now === last) return;
    last = now;
  }
  throw new Error("the collection never settled");
}

const cardReady = (page) =>
  until(
    page,
    "the card page",
    () =>
      /\/issues\/\d+$/.test(location.pathname) &&
      document.querySelector('main [data-testid="issue-title-block"]') !== null,
  );

async function click(page, center, { modifiers = 0 } = {}) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: center.x,
      y: center.y,
      modifiers,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
}

/** CDP's modifier bit for Ctrl. */
const CTRL = 2;

/**
 * Ctrl+click `center`, and the address of the tab the browser opens for it,
 * or null when it opens none in ten seconds. The tab is closed again.
 */
async function ctrlClick(page, center) {
  const tabs = async () =>
    (await page.cdp.send("Target.getTargets")).targetInfos.filter(
      (target) =>
        target.type === "page" &&
        target.browserContextId === page.context.browserContextId,
    );
  const before = new Set((await tabs()).map((target) => target.targetId));
  await click(page, center, { modifiers: CTRL });
  const deadline = Date.now() + 10_000;
  let opened;
  while (Date.now() < deadline) {
    opened = (await tabs()).find((target) => !before.has(target.targetId));
    if (opened?.url.startsWith("http")) break;
    await sleep(100);
  }
  if (opened) {
    await page.cdp.send("Target.closeTarget", { targetId: opened.targetId });
  }
  return opened?.url.startsWith("http") ? opened.url : null;
}

async function clickSelector(page, selector) {
  const center = await until(
    page,
    selector,
    (wanted) => {
      const element = [...document.querySelectorAll(wanted)].find(
        (each) => each.getBoundingClientRect().width > 0,
      );
      if (!element) return null;
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
    selector,
  );
  await click(page, center);
}

/** A row's title link in the collection, wholly inside its visible box. */
function visibleRow(scope, skip) {
  const column =
    document.querySelector(scope) ?? document.querySelector("main");
  const box = column.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, innerHeight);
  const rows = [...column.querySelectorAll("[data-return-id]")];
  let found = 0;
  for (const row of rows) {
    // A `from` is still found, so a link given one (HREF_FROM) goes red on
    // the check's assertion rather than as a row it never reached.
    const link = [...row.querySelectorAll("a")].find((a) =>
      /\/issues\/\d+(\?from=\w+)?$/.test(a.getAttribute("href") ?? ""),
    );
    if (!link) continue;
    const r = link.getBoundingClientRect();
    if (r.top > top + 60 && r.bottom < bottom - 60) {
      if (found++ < skip) continue;
      return {
        id: row.dataset.returnId,
        href: link.getAttribute("href"),
        top: row.getBoundingClientRect().top,
        x: r.left + Math.min(r.width / 2, 40),
        y: r.top + r.height / 2,
      };
    }
  }
  return null;
}

/**
 * What the screen is: the sidebar, the collection, whether the card is on
 * the page over it (orz's ModalPage), and the width of the box the card is
 * laid out in, the column beside the collection or the page over it. The
 * boxes `<main>` moves between are none of their own.
 */
function shape() {
  const main = document.querySelector("main");
  const collection = document.querySelector("[data-pane-collection]");
  let box = main?.parentElement ?? null;
  while (box && getComputedStyle(box).display === "contents") {
    box = box.parentElement;
  }
  return {
    path: location.pathname + location.search,
    sidebar:
      document.querySelector('[data-pane] nav[aria-label="Home"]') !== null,
    collection: collection?.dataset.paneCollection ?? null,
    collectionWidth: collection
      ? Math.round(collection.getBoundingClientRect().width)
      : null,
    over: main?.closest('[data-slot="modal-page-content"]') != null,
    card:
      main && box && main.getBoundingClientRect().width > 0
        ? Math.round(box.getBoundingClientRect().width)
        : 0,
    root: Math.round(document.documentElement.getBoundingClientRect().width),
  };
}

/** How wide the page over the collection is at a layout width. */
const overWidth = (width) => Math.min(CARD, width - 64);

const sameShape = (a, b) =>
  a.sidebar === b.sidebar &&
  a.collection === b.collection &&
  a.over === b.over &&
  Math.abs(a.card - b.card) <= TOLERANCE;

const CLOSE = 'main a[aria-label^="Back to"]:has(svg.lucide-x)';

/** The ✕ steps back: Back to the collection, and a second Back leaves. */
const PUSH_ON_CLOSE = `(() => {
  History.prototype.back = function () {
    const close = document.querySelector('${CLOSE}');
    location.assign(close ? close.href : "/");
  };
})();`;

/** Every address the router writes, with `from` taken off it. */
const DROP_FROM = `(() => {
  for (const method of ["pushState", "replaceState"]) {
    const real = History.prototype[method];
    History.prototype[method] = function (state, title, url) {
      const strip = typeof url === "string"
        ? url.replace(/([?&])from=(inbox|list|board)&?/, "$1").replace(/[?&]$/, "")
        : url;
      return real.call(this, state, title, strip);
    };
  }
})();`;

/** The root reported a pixel narrower than it lays out. */
const PIXEL_SHORT = `(() => {
  const real = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const box = real.call(this);
    if (this !== document.documentElement) return box;
    return new DOMRect(box.x, box.y, box.width - 1, box.height);
  };
})();`;

/** Every link to a card or to its spec given `from=inbox`, as T-936 drew them. */
const HREF_FROM = `(() => {
  const give = (a) => {
    if (a.localName !== "a") return;
    const href = a.getAttribute("href");
    if (!href || !href.startsWith("/projects/")) return;
    const url = new URL(href, location.origin);
    const parts = url.pathname.split("/");
    const card =
      parts[3] === "issues" &&
      /^[0-9]+$/.test(parts[4] ?? "") &&
      (parts.length === 5 || (parts.length === 6 && parts[5] === "spec"));
    if (!card || url.searchParams.has("from")) return;
    url.searchParams.set("from", "inbox");
    a.setAttribute("href", url.pathname + url.search + url.hash);
  };
  const sweep = (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    give(node);
    for (const a of node.querySelectorAll("a[href]")) give(a);
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") give(record.target);
      else for (const node of record.addedNodes) sweep(node);
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["href"],
  });
})();`;

/** The scrim lets a click through, to what is held inert under it. */
const SCRIM_DEAD = `(() => {
  const add = () => {
    const style = document.createElement("style");
    style.textContent =
      '[data-slot="modal-page-scrim"] { pointer-events: none !important; }';
    document.head.append(style);
  };
  if (document.head) add();
  else document.addEventListener("DOMContentLoaded", add);
})();`;

/** `path` with `from=<kind>` added, where a plain click on a link to it goes. */
const withFrom = (path, kind) => {
  const hash = path.indexOf("#");
  const [rest, tail] =
    hash === -1 ? [path, ""] : [path.slice(0, hash), path.slice(hash)];
  return `${rest}${rest.includes("?") ? "&" : "?"}from=${kind}${tail}`;
};

async function checkSameAddress(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const seen = {};
  const sources = [
    ["inbox", "/"],
    ["list", "/projects/alpha"],
  ];
  for (const width of [1800, 1600]) {
    for (const [kind, path] of sources) {
      const where = `${width}:${kind}`;
      const page = await openPage(context, fixture, width, path, { scripts });
      let href;
      let clicked;
      let opened;
      try {
        await collectionReady(page);
        const row = await evaluate(
          page,
          visibleRow,
          "[data-pane-collection]",
          1,
        );
        if (!row) return { failures: [`${where}:no-row`], coverage: true };
        href = row.href;
        clicked = withFrom(href, kind);
        if (href.includes("from=")) failures.push(`${where}:row-href-${href}`);
        // Ctrl+click is the browser's: a new tab at the link, this one still.
        const here = () => ({ url: location.href, length: history.length });
        const before = await evaluate(page, here);
        const tab = await ctrlClick(page, row);
        await sleep(300);
        const after = await evaluate(page, here);
        seen[`${where}:ctrl-click`] = { tab, before, after };
        if (after.url !== before.url || after.length !== before.length)
          failures.push(`${where}:ctrl-click-moved-this-tab`);
        if (tab === null) failures.push(`${where}:ctrl-click-opened-no-tab`);
        else if (tab !== `${fixture.web}${href}`)
          failures.push(`${where}:ctrl-click-opened-${tab}`);

        const length = after.length;
        await click(page, row);
        await cardReady(page);
        await sleep(400);
        opened = await evaluate(page, shape);
        seen[`${where}:open`] = opened;
        if (opened.path !== clicked)
          failures.push(`${where}:opened-${opened.path}`);
        if (opened.collection !== kind)
          failures.push(`${where}:no-${kind}-beside`);
        if (opened.over) failures.push(`${where}:over-not-beside`);
        if (opened.sidebar !== width >= 1712) {
          failures.push(`${where}:sidebar-${opened.sidebar}`);
        }
        const room = width - COLUMN - (width >= 1712 ? SIDEBAR : 0);
        if (Math.abs(opened.card - room) > TOLERANCE) {
          failures.push(`${where}:card-${opened.card}-not-${room}`);
        }
        // A card drawn on its own has no ✕ to close it with: said above.
        if (!opened.collection) continue;
        // Closed in the tab it was opened in: a step back.
        await clickSelector(page, CLOSE);
        await until(
          page,
          "the collection again",
          (p) => location.pathname === p,
          path,
        );
        await sleep(300);
        const closed = await evaluate(page, () => ({
          length: history.length,
          path: location.pathname,
        }));
        if (closed.length !== length + 1) {
          failures.push(
            `${where}:close-left-${closed.length}-entries-not-${length + 1}`,
          );
        }
        await evaluate(page, () => history.forward());
        const forward = await until(
          page,
          "Forward",
          (h) => location.pathname + location.search === h && location.pathname,
          clicked,
        ).catch(() => null);
        if (!forward) failures.push(`${where}:forward-did-not-reopen`);
      } finally {
        await page.close();
      }
      // The row's link in a tab of its own: the card alone.
      const alone = await openPage(context, fixture, width, href, { scripts });
      try {
        await cardReady(alone);
        await sleep(400);
        const drawn = await evaluate(alone, shape);
        seen[`${where}:href-tab`] = drawn;
        if (drawn.collection !== null)
          failures.push(`${where}:href-tab-beside-${drawn.collection}`);
        if (drawn.sidebar) failures.push(`${where}:href-tab-sidebar`);
      } finally {
        await alone.close();
      }
      // The address the click went to in a tab of its own, and that tab
      // reloaded.
      const fresh = await openPage(context, fixture, width, clicked, {
        scripts,
      });
      try {
        await cardReady(fresh);
        await sleep(400);
        const again = await evaluate(fresh, shape);
        if (!sameShape(again, opened))
          failures.push(`${where}:new-tab-drawn-differently`);
        await fresh.send("Page.reload");
        await sleep(300);
        await cardReady(fresh);
        await sleep(400);
        const reloaded = await evaluate(fresh, shape);
        if (!sameShape(reloaded, opened))
          failures.push(`${where}:reload-drawn-differently`);
        seen[`${where}:fresh`] = { again, reloaded };
        // Drawn on its own after all: said above, and nothing to close.
        if (!reloaded.collection) continue;
        const length = await evaluate(fresh, () => history.length);
        await clickSelector(fresh, CLOSE);
        await until(
          fresh,
          "the collection",
          (p) => location.pathname === p,
          path,
        );
        await sleep(300);
        const after = await evaluate(fresh, () => ({
          length: history.length,
          index: history.state?.__TSR_index,
        }));
        if (after.length !== length || after.index !== 0) {
          failures.push(`${where}:fresh-close-pushed-${JSON.stringify(after)}`);
        }
      } finally {
        await fresh.close();
      }
    }
  }
  // The board: a card over it, at every width the pane is drawn.
  const page = await openPage(context, fixture, 1600, "/projects/alpha/board", {
    scripts,
  });
  try {
    await until(
      page,
      "the board's cards",
      () =>
        document.querySelectorAll(
          '[data-pane-collection="board"] [data-return-id]',
        ).length > 3,
    );
    await sleep(500);
    const card = await until(page, "a card's title link", () => {
      const link = [
        ...document.querySelectorAll(
          '[data-pane-collection="board"] [data-return-id] a[href*="/issues/"]:not([href*="#"]):not([href*="/spec"])',
        ),
      ].find((each) => each.getBoundingClientRect().width > 0);
      if (!link) return null;
      link.scrollIntoView({ block: "center" });
      const box = link.getBoundingClientRect();
      return {
        href: link.getAttribute("href"),
        x: box.left + Math.min(box.width / 2, 40),
        y: box.top + box.height / 2,
      };
    });
    if (card.href.includes("from=")) failures.push(`board:href-${card.href}`);
    await click(page, card);
    await cardReady(page);
    await sleep(400);
    const board = await evaluate(page, shape);
    seen["1600:board"] = { href: card.href, ...board };
    if (board.path !== withFrom(card.href, "board"))
      failures.push(`board:opened-${board.path}`);
    if (board.collection !== "board") failures.push("board:no-board-under");
    if (!board.over) failures.push("board:not-over");
    if (!board.sidebar) failures.push("board:no-sidebar");
    if (Math.abs(board.collectionWidth - (1600 - SIDEBAR)) > TOLERANCE) {
      failures.push(`board:narrowed-to-${board.collectionWidth}`);
    }
  } finally {
    await page.close();
  }
  return { failures, seen };
}

/**
 * Every link on the page that carries a collection, by its `href`: none
 * should, wherever it is drawn (T-963).
 */
const HREFS_WITH_FROM = () =>
  [
    ...document.querySelectorAll(
      'a[href*="from=inbox"], a[href*="from=list"], a[href*="from=board"]',
    ),
  ].map((a) => a.getAttribute("href"));

async function checkCleanHrefs(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const counted = {};
  const count = async (page, where) => {
    const found = await evaluate(page, HREFS_WITH_FROM);
    counted[where] = found.length;
    if (found.length > 0) {
      failures.push(`${where}:${found.length}:${found.slice(0, 3).join(",")}`);
    }
  };
  // The card's own content drawn: its title, and the timeline under it.
  const contentReady = (page) =>
    until(
      page,
      "the card's timeline",
      () => document.querySelector("main [id^='comment-']") !== null,
    );
  for (const [kind, path, scope] of [
    ["inbox", "/", "[data-pane-collection]"],
    ["list", "/projects/alpha", "[data-pane-collection]"],
    ["board", "/projects/alpha/board", '[data-pane-collection="board"]'],
  ]) {
    const page = await openPage(context, fixture, 1600, path, { scripts });
    try {
      await collectionReady(page, scope);
      await count(page, kind);
      const row = await evaluate(page, visibleRow, scope, 1);
      if (!row) return { failures: [`${kind}:no-row`], coverage: true };
      await click(page, row);
      await cardReady(page);
      await contentReady(page);
      await sleep(400);
      await count(page, `${kind}:card`);
    } finally {
      await page.close();
    }
  }
  const page = await openPage(context, fixture, 1600, "/", { scripts });
  try {
    await openSpecCardBesideInbox(page, fixture);
    await contentReady(page);
    await count(page, "inbox:spec-card");
    // The row's spec badge, not a link in the card: once earlier checks have
    // replied on this card, the timeline's "Spec v1" has a box but a reply
    // drawn over it, and a click there lands on the reply.
    const { specCard } = fixture;
    await clickSelector(
      page,
      `[data-pane-collection] a[href^="/projects/${specCard.slug}/issues/${specCard.number}/spec"]`,
    );
    await specReady(page);
    await sleep(400);
    await count(page, "inbox:spec");
  } finally {
    await page.close();
  }
  return { failures, counted };
}

async function checkNarrow(context, fixture) {
  const failures = [];
  const page = await openPage(context, fixture, 390, "/");
  try {
    await collectionReady(page, "main");
    const row = await evaluate(page, visibleRow, "main", 1);
    if (!row) return { failures: ["no-row"], coverage: true };
    const length = await evaluate(page, () => history.length);
    await click(page, row);
    await cardReady(page);
    await sleep(500);
    const played = (types) =>
      window.__vtStarts.some(
        (start) => start.played === true && start.types.join() === types,
      );
    const opened = await evaluate(page, () => ({
      path: location.pathname + location.search,
      vt: [...window.__vt],
      starts: [...window.__vtStarts],
      back:
        document
          .querySelector('header a[aria-label="Back to Inbox"]')
          ?.getAttribute("href") ?? null,
    }));
    if (!opened.path.endsWith("from=inbox"))
      failures.push(`opened-${opened.path}`);
    if (!(await evaluate(page, played, "card-slide-in"))) {
      failures.push("did-not-slide-in");
    }
    if (opened.back !== "/") failures.push(`back-goes-to-${opened.back}`);
    await clickSelector(page, 'header a[aria-label="Back to Inbox"]');
    await until(page, "the inbox again", () => location.pathname === "/");
    await sleep(500);
    const closed = await evaluate(page, () => ({
      vt: [...window.__vt],
      starts: [...window.__vtStarts],
      length: history.length,
    }));
    if (!(await evaluate(page, played, "card-slide-out"))) {
      failures.push("did-not-slide-out");
    }
    if (closed.length !== length + 1) failures.push("back-added-an-entry");
    return { failures, opened, closed };
  } finally {
    await page.close();
  }
}

async function checkResize(
  context,
  fixture,
  { scripts = [], remount = false } = {},
) {
  const failures = [];
  const page = await openPage(context, fixture, 1800, "/projects/alpha", {
    scripts,
  });
  const steps = [];
  try {
    await collectionReady(page);
    const before = await evaluate(page, () => {
      const column = document.querySelector("[data-pane-collection]");
      column.scrollTop = 300;
      column.__layoutProbe = true;
      return column.scrollTop;
    });
    if (before < 300) return { failures: ["list-too-short"], coverage: true };
    if (remount) {
      await evaluate(page, () => {
        const column = document.querySelector("[data-pane-collection]");
        const copy = column.cloneNode(true);
        column.replaceWith(copy);
        copy.scrollTop = 300;
      });
    }
    await sleep(300);
    const row = await evaluate(page, visibleRow, "[data-pane-collection]", 0);
    await click(page, row);
    await cardReady(page);
    await sleep(500);
    await evaluate(page, () => {
      document.querySelector("main").__layoutProbe = true;
    });
    // A row of the list `remount` copied is dead to React, so its click is
    // the browser's: it loads the row's link, the card on its own, with no
    // list to read. That is the fault's red, not a check that threw.
    const scrolled = await evaluate(
      page,
      () => document.querySelector("[data-pane-collection]")?.scrollTop ?? null,
    );
    for (const width of [1800, 1712, 1711, 1600, 1472, 1471, 1152, 900, 1800]) {
      await fitWidth(page, width, fixture.gutter);
      await sleep(400);
      const at = await evaluate(page, () => {
        const column = document.querySelector("[data-pane-collection]");
        // The first row wholly in the column's view: where the reader is.
        const top = column?.getBoundingClientRect().top ?? 0;
        const first = column
          ? [...column.querySelectorAll("[data-return-id]")].find(
              (row) => row.getBoundingClientRect().top >= top,
            )
          : undefined;
        return {
          same: column?.__layoutProbe === true,
          scrollTop: column?.scrollTop ?? null,
          firstRow: first?.dataset.returnId ?? null,
          cardSame: document.querySelector("main").__layoutProbe === true,
        };
      });
      const s = await evaluate(page, shape);
      steps.push({ width, ...s, ...at });
    }
    for (const step of steps) {
      const w = step.width;
      if (!step.cardSame) failures.push(`${w}:card-remounted`);
      if (w === 900) {
        if (step.collection !== null)
          failures.push("900:pane-on-a-narrow-window");
        continue;
      }
      if (w >= 1472) {
        const room = w - COLUMN - (w >= 1712 ? SIDEBAR : 0);
        if (step.over) failures.push(`${w}:over-not-beside`);
        if (step.sidebar !== w >= 1712)
          failures.push(`${w}:sidebar-${step.sidebar}`);
        if (Math.abs(step.card - room) > TOLERANCE)
          failures.push(`${w}:card-${step.card}-not-${room}`);
      } else if (!step.over) {
        failures.push(`${w}:beside-not-over`);
      } else if (Math.abs(step.card - overWidth(w)) > TOLERANCE) {
        failures.push(`${w}:card-${step.card}-not-${overWidth(w)}`);
      }
      // Across 1712 and 1472 the list is the one it was; below 1024 it
      // leaves the pane and comes back new.
      const before900 =
        steps.indexOf(step) < steps.findIndex((s) => s.width === 900);
      if (before900 && !step.same) failures.push(`${w}:list-remounted`);
      // While it stays a column, the list does not move at all. Widened to
      // the pane under the card its rows wrap again, and the browser keeps
      // the row the reader was at in place; the same row is first in view.
      if (before900 && w >= 1472) {
        if (
          step.scrollTop === null ||
          Math.abs(step.scrollTop - scrolled) > TOLERANCE
        ) {
          failures.push(`${w}:list-scrolled-${scrolled}-to-${step.scrollTop}`);
        }
      }
      if (before900 && step.firstRow !== steps[0].firstRow) {
        failures.push(
          `${w}:first-row-${steps[0].firstRow}-to-${step.firstRow}`,
        );
      }
    }
    // Across 1472 the card keeps its width: the page over the collection is
    // as wide as the column beside it.
    for (const [w, card] of [
      [1712, CARD],
      [1711, 1295],
      [1472, CARD],
      [1471, CARD],
    ]) {
      const step = steps.find((s) => s.width === w);
      if (step && Math.abs(step.card - card) > TOLERANCE)
        failures.push(`${w}:card-not-${card}`);
    }
    return { failures, steps };
  } finally {
    await page.close();
  }
}

/**
 * The page over the collection, orz's ModalPage: where it stands, whether
 * what is behind it is held and out of reach, and which row the focus is on.
 */
function floating() {
  const page = document.querySelector('[data-slot="modal-page-content"]');
  const behind = document.querySelector('[data-slot="modal-page-behind"]');
  const box = page?.getBoundingClientRect();
  const focus = document.activeElement;
  return {
    path: location.pathname + location.search,
    open: page?.contains(document.querySelector("main")) === true,
    covered: behind?.dataset.state === "covered" && behind.inert === true,
    width: box ? Math.round(box.width) : 0,
    left: box ? Math.round(box.left) : 0,
    // From the header's foot with the window at its top, wherever the card
    // has landed it since (its first unread comment).
    gap: box
      ? Math.round(
          box.top +
            window.scrollY -
            document.querySelector("header").getBoundingClientRect().bottom,
        )
      : null,
    focusRow:
      focus?.closest("[data-pane-collection] [data-return-id]")?.dataset
        .returnId ?? null,
    focus: focus
      ? `${focus.localName}${focus.getAttribute("role") ? `[role=${focus.getAttribute("role")}]` : ""}${focus.getAttribute("href") ? `[href=${focus.getAttribute("href")}]` : ""}`
      : null,
  };
}

async function pressEscape(page) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  }
}

/**
 * Design test 2 (T-936): at 1152 from the inbox and the list, and at 1600
 * from the board, the card opens on a page over the collection, which is
 * held under it and out of reach. A click on the scrim and Escape each
 * close it, the focus back on the row it was opened from; Escape in the
 * comment box leaves the box rather than closing the page.
 */
async function checkFloat(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const measured = {};
  for (const [width, kind, path, scope] of [
    [1152, "inbox", "/", "[data-pane-collection]"],
    [1152, "list", "/projects/alpha", "[data-pane-collection]"],
    [1600, "board", "/projects/alpha/board", '[data-pane-collection="board"]'],
  ]) {
    const where = `${width}:${kind}`;
    const page = await openPage(context, fixture, width, path, { scripts });
    try {
      await collectionReady(page, scope);
      const row = await evaluate(page, visibleRow, scope, 1);
      if (!row) return { failures: [`${where}:no-row`], coverage: true };
      const open = async (step) => {
        await click(page, row);
        const clicked = await evaluate(page, floating);
        await cardReady(page);
        await sleep(400);
        const opened = await evaluate(page, floating);
        measured[`${where}:${step}`] = { ...opened, clicked: clicked.focus };
        return opened;
      };
      const closed = async (step) => {
        const back = await until(
          page,
          `${where}: the collection after ${step}`,
          (p) => location.pathname === p,
          path,
        ).catch(() => null);
        if (!back) {
          failures.push(`${where}:${step}-did-not-close`);
          return false;
        }
        // The page fades out and is gone, once the router has drawn the
        // collection's route, which can be a while after the address
        // changed: its data loads first.
        const since = Date.now();
        await until(
          page,
          `${where}: the page gone after ${step}`,
          () => !document.querySelector('[data-slot="modal-page-content"]'),
        ).catch(() => null);
        const after = await evaluate(page, floating);
        measured[`${where}:after-${step}`] = {
          ...after,
          goneMs: Date.now() - since,
        };
        if (after.covered || after.width !== 0)
          failures.push(`${where}:${step}-left-the-page`);
        if (after.focusRow !== row.id)
          failures.push(`${where}:${step}-focus-${after.focusRow}`);
        return true;
      };

      const opened = await open("open");
      if (!opened.open) {
        failures.push(`${where}:not-on-a-page-over`);
        continue;
      }
      if (!opened.covered) failures.push(`${where}:collection-not-covered`);
      const wide = overWidth(width);
      if (Math.abs(opened.width - wide) > TOLERANCE)
        failures.push(`${where}:width-${opened.width}-not-${wide}`);
      if (Math.abs(opened.left - (width - wide) / 2) > TOLERANCE)
        failures.push(`${where}:not-centred-${opened.left}`);
      if (Math.abs(opened.gap - 24) > TOLERANCE)
        failures.push(`${where}:gap-${opened.gap}-under-the-header`);

      // On the scrim, in the margin beside the page.
      await click(page, { x: Math.round(opened.left / 2), y: 450 });
      if (!(await closed("scrim"))) continue;

      await open("again");
      await clickSelector(page, "main .cm-content");
      await until(page, "the comment box", () => {
        const editor = document.querySelector("main .cm-content");
        editor?.focus();
        return editor !== null && document.activeElement === editor;
      });
      await pressEscape(page);
      await sleep(400);
      const kept = await evaluate(page, floating);
      measured[`${where}:escape-in-the-box`] = kept;
      if (!kept.open) {
        failures.push(`${where}:escape-in-the-box-closed`);
        continue;
      }
      // Out of the box, the next Escape is the page's.
      await pressEscape(page);
      await closed("escape");
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

async function checkPinnedRow(context, fixture) {
  const failures = [];
  const measured = {};
  for (const width of [1800, 1600]) {
    const page = await openPage(context, fixture, width, "/");
    try {
      await collectionReady(page);
      const row = await evaluate(page, visibleRow, "[data-pane-collection]", 5);
      if (!row) return { failures: [`${width}:no-row`], coverage: true };
      await click(page, row);
      await cardReady(page);
      await sleep(500);
      const topOf = (id) =>
        document
          .querySelector(`[data-pane-collection] [data-return-id="${id}"]`)
          ?.getBoundingClientRect().top ?? null;
      const opened = await evaluate(page, topOf, row.id);
      const width416 = await evaluate(
        page,
        () =>
          document
            .querySelector("[data-pane-collection]")
            .getBoundingClientRect().width,
      );
      if (Math.abs(width416 - COLUMN) > TOLERANCE) {
        return { failures: [`${width}:column-not-narrowed`], coverage: true };
      }
      if (opened === null || Math.abs(opened - row.top) > TOLERANCE) {
        failures.push(
          `${width}:open-moved-${Math.round(row.top)}-to-${opened}`,
        );
      }
      await clickSelector(page, CLOSE);
      await until(page, "home again", () => location.pathname === "/");
      await sleep(500);
      const closed = await evaluate(page, topOf, row.id);
      if (closed === null || Math.abs(closed - opened) > TOLERANCE) {
        failures.push(`${width}:close-moved-${opened}-to-${closed}`);
      }
      measured[width] = { before: row.top, opened, closed };
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

async function checkMotion(context, fixture, artifactDir) {
  const failures = [];
  const page = await openPage(context, fixture, 1600, "/projects/alpha");
  const frames = [];
  try {
    await collectionReady(page);
    const row = await evaluate(page, visibleRow, "[data-pane-collection]", 1);
    // A tenth of the speed, so a screenshot, which takes longer than a frame,
    // still lands at the moment it is named for.
    const SLOW = 10;
    await page.send("Animation.enable");
    await page.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
    await click(page, row);
    const started = Date.now();
    for (const at of [0, 100, 200]) {
      const wait = started + at * SLOW - Date.now();
      if (wait > 0) await sleep(wait);
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      const file = resolve(artifactDir, `motion-1600-${at}ms.png`);
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      frames.push({ at, taken: (Date.now() - started) / SLOW, file });
    }
    await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
    await cardReady(page);
    await sleep(400);
    const vt = await evaluate(page, () => [...window.__vt]);
    for (const wanted of [
      "::view-transition-old(todou-sidebar) row-leave-left",
      "::view-transition-new(todou-collection) row-arrive-from-right",
      "::view-transition-new(todou-card) card-enter-row",
    ]) {
      if (!vt.includes(wanted)) failures.push(`missing:${wanted}`);
    }
  } finally {
    await page.close();
  }
  const reduced = await openPage(context, fixture, 1600, "/projects/alpha", {
    reduced: true,
  });
  try {
    await collectionReady(reduced);
    const row = await evaluate(
      reduced,
      visibleRow,
      "[data-pane-collection]",
      1,
    );
    await click(reduced, row);
    await cardReady(reduced);
    await sleep(400);
    await clickSelector(reduced, CLOSE);
    await until(
      reduced,
      "the list again",
      () => location.pathname === "/projects/alpha",
    );
    await sleep(400);
    const seen = await evaluate(reduced, () => ({
      vt: [...window.__vt],
      moves: [...window.__vtMoves],
    }));
    if (seen.vt.length === 0)
      return { failures: ["reduced:no-transition"], coverage: true };
    for (const name of seen.moves) failures.push(`reduced-moves:${name}`);
    return { failures, frames, reduced: seen };
  } finally {
    await reduced.close();
  }
}

async function postReply(page, text) {
  await clickSelector(page, "main .cm-content");
  await until(page, "the composer's editor", () => {
    const editor = document.querySelector("main .cm-content");
    if (!editor) return false;
    editor.focus();
    return document.activeElement === editor;
  });
  await page.send("Input.insertText", { text });
  await until(page, "Comment to be enabled", () =>
    [...document.querySelectorAll("main button")].some(
      (b) => b.textContent.trim() === "Comment" && !b.disabled,
    ),
  );
  await evaluate(page, () =>
    [...document.querySelectorAll("main button")]
      .find((b) => b.textContent.trim() === "Comment")
      .click(),
  );
}

/** Where a `#comment-` address put its comment, against what is pinned over it. */
function landing(id) {
  const header = document
    .querySelector("header")
    .getBoundingClientRect().bottom;
  const bar = document.querySelector('[data-testid="issue-return-row"]');
  const pinned = bar
    ? Math.max(header, bar.getBoundingClientRect().bottom)
    : header;
  return {
    top: document.getElementById(`comment-${id}`).getBoundingClientRect().top,
    pinned,
    scrollY,
    // A comment too near the end to come up that far.
    atEnd: document.documentElement.scrollHeight - innerHeight - scrollY < 2,
    over: document
      .querySelector("main")
      ?.closest('[data-slot="modal-page-content"]')
      ? "over"
      : null,
    pane: document.querySelector("[data-pane]") !== null,
  };
}

async function landOn(context, fixture, width, path, id) {
  const page = await openPage(context, fixture, width, path);
  await until(
    page,
    "the comment",
    (wanted) => document.getElementById(`comment-${wanted}`) !== null,
    id,
  );
  await sleep(1500);
  return { page, landed: await evaluate(page, landing, id) };
}

async function checkWindowScroll(context, fixture) {
  const failures = [];
  const measured = {};
  const { deepCard } = fixture;
  // Early in the timeline, so there is page enough below it to bring it up.
  const target = deepCard.comments[2];
  const card = `/projects/${deepCard.slug}/issues/${deepCard.number}`;
  for (const [layout, width] of [
    ["beside", 1800],
    ["over", 1152],
    ["alone", 390],
  ]) {
    const path = `${card}?from=list#comment-${target}`;
    const { page, landed } = await landOn(
      context,
      fixture,
      width,
      path,
      target,
    );
    try {
      measured[layout] = { landed };
      if (landed.pane !== (layout !== "alone"))
        failures.push(`${layout}:pane-${landed.pane}`);
      if ((landed.over === "over") !== (layout === "over"))
        failures.push(`${layout}:layer-${landed.over}`);
      if (landed.scrollY < 100) failures.push(`${layout}:did-not-scroll`);
      if (layout === "alone") {
        // As the card on its own lands at this width, which a phone's own
        // header decides.
        const own = await landOn(
          context,
          fixture,
          width,
          `${card}#comment-${target}`,
          target,
        );
        await own.page.close();
        measured[layout].own = own.landed;
        if (Math.abs(own.landed.top - landed.top) > TOLERANCE) {
          failures.push(
            `alone:landed-${Math.round(landed.top)}-on-its-own-${Math.round(own.landed.top)}`,
          );
        }
      } else if (
        landed.top < landed.pinned - TOLERANCE ||
        (landed.top > landed.pinned + 48 && !landed.atEnd)
      ) {
        failures.push(
          `${layout}:landed-${Math.round(landed.top)}-pinned-${Math.round(landed.pinned)}`,
        );
      }
      await evaluate(page, () => window.scrollTo(0, 0));
      await sleep(300);
      const text = `A reply from ${NAME} at ${layout}.`;
      await postReply(page, text);
      await until(
        page,
        "the reply",
        (wanted) =>
          [...document.querySelectorAll("main [id^='comment-']")].some((c) =>
            c.textContent.includes(wanted),
          ),
        text,
      );
      await sleep(1200);
      const end = await evaluate(page, () => ({
        scrollY,
        max: document.documentElement.scrollHeight - innerHeight,
      }));
      measured[layout].end = end;
      if (end.max - end.scrollY > 2)
        failures.push(`${layout}:reply-not-at-end`);
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

async function checkPasteRef(context, fixture) {
  const failures = [];
  const page = await openPage(context, fixture, 1800, "/");
  try {
    await collectionReady(page);
    const row = await evaluate(page, visibleRow, "[data-pane-collection]", 0);
    await click(page, row);
    await cardReady(page);
    const address = `${fixture.web}/projects/beacon/issues/2?from=inbox`;
    await postReply(page, address);
    const drawn = await until(page, "the comment with the address", () => {
      const link = [
        ...document.querySelectorAll(
          "main [id^='comment-'] a[data-issue-link]",
        ),
      ].at(-1);
      return link
        ? { href: link.getAttribute("href"), text: link.textContent }
        : null;
    }).catch(() => null);
    if (!drawn) failures.push("address-not-a-reference");
    else if (!drawn.href.startsWith("/projects/beacon/issues/2"))
      failures.push(`reference-to-${drawn.href}`);
    return { failures, drawn };
  } finally {
    await page.close();
  }
}

async function openSpecCardBesideInbox(page, fixture) {
  const { specCard } = fixture;
  const card = `/projects/${specCard.slug}/issues/${specCard.number}`;
  await collectionReady(page);
  // The row with a `from` too, for HREF_FROM, as `visibleRow` finds one.
  await clickSelector(
    page,
    `[data-pane-collection] :is(a[href="${card}"], a[href="${card}?from=inbox"])`,
  );
  await cardReady(page);
}

const specReady = (page) =>
  until(
    page,
    "the spec page",
    () =>
      /\/spec$/.test(location.pathname) &&
      [...document.querySelectorAll("main button")].some((b) =>
        b.textContent.includes("Finish review"),
      ),
  );

async function checkSpecReview(context, fixture) {
  const { specCard } = fixture;
  const page = await openPage(context, fixture, 1800, "/");
  const token = `${NAME}-${Date.now()}`;
  try {
    await openSpecCardBesideInbox(page, fixture);
    await clickSelector(page, 'main a[href*="/spec?v=1"]');
    await specReady(page);
    const state = await evaluate(page, () => ({
      path: location.pathname + location.search,
      pane: document.querySelector('[data-pane-collection="inbox"]') !== null,
      close: document.querySelectorAll('main a[aria-label="Back to Inbox"]')
        .length,
      arrows: document.querySelectorAll("main svg.lucide-arrow-left").length,
    }));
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
    if (!state.path.includes("from=inbox"))
      failures.push(`spec-without-from:${state.path}`);
    if (!state.pane) failures.push("no-inbox-beside-spec");
    if (state.close !== 1) failures.push(`close-controls-${state.close}`);
    if (state.arrows > 0) failures.push("back-arrow-beside-inbox");
    const timeline = await fixture.timeline(specCard.slug, specCard.number);
    if (!JSON.stringify(timeline).includes(token))
      failures.push("review-not-on-server");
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

async function checkPinned(context, fixture) {
  const measured = {};
  const failures = [];
  for (const width of [1800, 1152]) {
    const page = await openPage(context, fixture, width, "/");
    const judge = async (where) => {
      // The page grows as its text arrives after the toolbar does.
      await until(page, `${where} scrolled 300px`, () => {
        window.scrollTo(0, 300);
        return window.scrollY >= 300;
      });
      await sleep(300);
      const m = await evaluate(page, abovePinned);
      measured[`${width}:${where}`] = m;
      if (m.pinned === 0 || m.band < 8)
        return `${width}:${where}:nothing-pinned`;
      if (m.leaks.length > 0)
        failures.push(`${width}:${where}:text-above-pinned`);
      return null;
    };
    try {
      await openSpecCardBesideInbox(page, fixture);
      const card = await judge("card");
      if (card) return { failures: [card], coverage: true, measured };
      // The spec by its address, which is all the layout reads: over the
      // inbox the card's timeline keeps its spec link in a sheet.
      const { specCard } = fixture;
      await page.navigate(
        `${fixture.web}/projects/${specCard.slug}/issues/${specCard.number}/spec?v=1&from=inbox`,
      );
      await specReady(page);
      const spec = await judge("spec");
      if (spec) return { failures: [spec], coverage: true, measured };
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

/**
 * Where the pane stands, and the first thing in each of its columns. Not a
 * row: opening a card marks it read, which can move the rows inside a column
 * that has not moved.
 */
function panePlace() {
  const pane = document.querySelector("[data-pane]");
  const top = (selector) =>
    pane.querySelector(selector)?.getBoundingClientRect().top ?? null;
  const box = pane.getBoundingClientRect();
  return {
    scrollY: window.scrollY,
    top: box.top,
    bottom: box.bottom,
    place: top('nav[aria-label="Home"] a'),
    collection: top("[data-pane-collection]"),
    pageEnd: pane.parentElement.getBoundingClientRect().bottom,
    foot: window.innerHeight,
    mirror:
      document.querySelector('[data-testid="floating-title-bar"]')?.dataset
        .state ?? null,
  };
}

/** The page made to end three quarters of the way through a pixel. */
function endInAFraction() {
  const grid = document.querySelector("[data-pane]").parentElement;
  const end = grid.getBoundingClientRect().bottom + window.scrollY;
  const spacer = document.createElement("div");
  spacer.style.height = `${(((0.75 - (end % 1)) % 1) + 1) % 1}px`;
  document.querySelector("main").append(spacer);
}

/**
 * The pane holds still while the card beside it scrolls: at rest, at the
 * first pixel of scroll, once the card's title mirror is up, and at the
 * page's end (T-931).
 */
async function checkStill(context, fixture) {
  const page = await openPage(context, fixture, 1800, "/");
  try {
    await openSpecCardBesideInbox(page, fixture);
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
    // Once more from the top: the first scroll after landing can still be
    // put back at the end.
    await evaluate(page, () => window.scrollTo(0, 0));
    await sleep(300);
    await evaluate(page, endInAFraction);
    const places = [];
    for (const y of [0, 1, 300, "end"]) {
      // Again until it stays: the card's landing hold can still put a
      // scrolled page back at its end once.
      for (let tries = 0; tries < 5; tries++) {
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
        const at = await evaluate(page, () => window.scrollY);
        if (y === "end" || at === y) break;
      }
      places.push(await evaluate(page, panePlace));
    }
    const [rest, first, mirrored, end] = places;
    const coverage = [];
    if (rest.scrollY !== 0 || first.scrollY !== 1 || mirrored.scrollY !== 300)
      coverage.push("scroll-not-placed");
    if (end.scrollY <= mirrored.scrollY) coverage.push("card-too-short");
    if (rest.mirror !== "hidden" || mirrored.mirror !== "shown")
      coverage.push("title-mirror-not-crossed");
    if (coverage.length > 0)
      return { failures: coverage, coverage: true, places };
    const failures = [];
    for (const at of [first, mirrored, end]) {
      for (const key of ["top", "bottom", "place", "collection"]) {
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

/** The gutter the root keeps beside it, measured once on a wide page. */
async function measureGutter(context, fixture) {
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url: fixture.web,
    },
  });
  try {
    await page.navigate(`${fixture.web}/`);
    return await until(page, "the root's gutter", () => {
      if (!document.querySelector("header")) return false;
      const gutter =
        innerWidth - document.documentElement.getBoundingClientRect().width;
      return { gutter: Math.round(gutter) };
    }).then(({ gutter }) => gutter);
  } finally {
    await page.close();
  }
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
  const guard = async (run) => {
    try {
      return await run();
    } catch (error) {
      return { failures: [`threw: ${error.message}`], coverage: true };
    }
  };
  try {
    stack = await createBrowserStack({ root: ROOT, prefix: `${NAME}-`, keep });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const context = await browser.newContext();
    try {
      fixture.gutter = await measureGutter(context, fixture);
      console.log(`GUTTER ${fixture.gutter}`);
      record(
        "same-address",
        await guard(() => checkSameAddress(context, fixture)),
      );
      record(
        "clean-hrefs",
        await guard(() => checkCleanHrefs(context, fixture)),
      );
      record("narrow", await guard(() => checkNarrow(context, fixture)));
      record("float", await guard(() => checkFloat(context, fixture)));
      record("resize", await guard(() => checkResize(context, fixture)));
      record("pinned-row", await guard(() => checkPinnedRow(context, fixture)));
      record(
        "motion",
        await guard(() => checkMotion(context, fixture, stack.dir)),
      );
      record(
        "window-scroll",
        await guard(() => checkWindowScroll(context, fixture)),
      );
      record("paste-ref", await guard(() => checkPasteRef(context, fixture)));
      record(
        "spec-review",
        await guard(() => checkSpecReview(context, fixture)),
      );
      record("pinned", await guard(() => checkPinned(context, fixture)));
      record("still", await guard(() => checkStill(context, fixture)));
      if (selfTest) {
        // Each fault must turn its check red, and red for its own reason
        // rather than because the check could not reach what it looks at.
        const caught = (result) =>
          result.coverage ? result : { ...result, coverage: false };
        record(
          "fault-from-dropped",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, { scripts: [DROP_FROM] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-close-pushes",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, { scripts: [PUSH_ON_CLOSE] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-1472-a-pixel-short",
          caught(
            await guard(() =>
              checkResize(context, fixture, { scripts: [PIXEL_SHORT] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-list-remounted",
          caught(
            await guard(() => checkResize(context, fixture, { remount: true })),
          ),
          { fault: true },
        );
        record(
          "fault-scrim-lets-through",
          caught(
            await guard(() =>
              checkFloat(context, fixture, { scripts: [SCRIM_DEAD] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-href-from-same-address",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, { scripts: [HREF_FROM] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-href-from-clean-hrefs",
          caught(
            await guard(() =>
              checkCleanHrefs(context, fixture, { scripts: [HREF_FROM] }),
            ),
          ),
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
    console.error(`${NAME}: ${error.stack ?? error}`);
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
    name: NAME,
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, `${NAME}-report.json`),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
