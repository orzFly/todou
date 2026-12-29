#!/usr/bin/env node
/**
 * Every page's title stands in one place (T-1182): a reader who goes from one
 * page to the next sees the words change and nothing move. In a real browser,
 * on a page the router goes to, as a reader does:
 *
 *   one-line    the middle of each page's title is where the inbox has its
 *               own, at 1280px and on a phone; on a phone the settings have
 *               their categories over the title, and are held to one another
 *   one-edge    a list in the settings ends where the title's row does, and a
 *               form is 576px wide
 *   no-jump     the placeholder of a page has the title's row where the page
 *               then has it, and as high
 *   way-back    the muted list and the trash have an arrow ahead of the title
 *               (T-1184): it stands on the page's left edge, and the title in
 *               one place on both, on the inbox's line
 *   file-path   on a file's own page the card's title gives up its room before
 *               the file's name does, and never the card's ref (T-1184)
 *   card-room   the card that lets a CLI in has 24px on every side of what is
 *               in it (T-1184)
 *   who-and-where  on the card that gives an agent access, the names of the
 *               agent and of the project are on one line under their pictures,
 *               and both answers are in a phone's window as it opens, whatever
 *               number of agents there is (T-1225)
 *   in-the-arrow  on that card the role stands in the arrow between the two
 *               pictures, clear of both at 320px, and all of it can be
 *               pressed; the answer comes in its place, and neither the page's
 *               title nor the pictures move (T-1225)
 *   one-row     where a label or a status is written, the button of its colour
 *               stands beside its name's box, and is as high (T-1199)
 *   in-step     in the header, the mark and the name of the site are on the
 *               lines of the sidebar's icons and words, and the project on the
 *               line of its list, from one page to the next; with no sidebar
 *               the project follows them after a slash (T-1201)
 *   in-step-long-names  an account's long name is cut before anything ahead
 *               of the tabs gives way: the project stays on the line of its
 *               list, with as much of its name, a long one too, as beside a
 *               short account's (T-1249)
 *   in-step-gives-room  where a reader's larger text leaves the project's name
 *               too little all the same, the empty part over the sidebar goes
 *               before any of the name does
 *
 * Every case runs once as the pages are, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/page-head-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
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

const DESK = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const P = "/projects/heads";
const PAGES = [
  "/projects",
  "/inbox/muted",
  `${P}/issues/new`,
  `${P}/search`,
  `${P}/insights`,
];
const LISTS = [
  `${P}/settings/members`,
  `${P}/settings/statuses`,
  `${P}/settings/labels`,
  `${P}/settings/macros`,
  `${P}/settings/references`,
  "/settings/macros",
  "/settings/agents",
  "/settings/tokens",
  "/admin/users",
  "/admin/projects",
];
const FORMS = [`${P}/settings`, "/settings/profile", "/settings/inbox"];
const SETTINGS = [...FORMS, ...LISTS, "/settings/appearance"];
const LEAST = 0.75;

/** Reads wait while `__hold` is set, so that a placeholder can be looked at. */
const HOLD = `{
  const real = window.fetch;
  window.fetch = async (...given) => {
    while (window.__hold) await new Promise((go) => setTimeout(go, 20));
    return real(...given);
  };
}`;

/** Until `fn` answers something in the page twice the same, or an error. */
async function settled(page, fn, what, ...given) {
  let last = null;
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(80)) {
    const now = JSON.stringify(await evaluate(page, fn, ...given));
    if (now !== "null" && now !== undefined && now === last) {
      return JSON.parse(now);
    }
    last = now;
  }
  throw new Error(`never saw ${what}, last ${last}`);
}

/**
 * The router's own way there, with nothing loaded again. The address says the
 * new page while the old one is still drawn, for as long as the new one's code
 * takes to come: measured then, the insights had the title of the search, and
 * a fault in their own bar was not seen (T-1292).
 */
async function go(page, path) {
  await evaluate(page, (to) => window.history.pushState({}, "", to), path);
  await settled(
    page,
    () => {
      const { latestLocation, state } = window.__TSR_ROUTER__;
      return state.resolvedLocation?.href === latestLocation.href || null;
    },
    `the router at ${path}`,
  );
}

/** Runs in the page: where its title is, and what the title's row spans. */
function title(path, loading) {
  if (location.pathname !== path) return null;
  const row = document.querySelector(
    `.todou-page-head${loading ? "[data-loading]" : ":not([data-loading])"}`,
  );
  const h1 = [...document.querySelectorAll("h1")].find((one) =>
    one.checkVisibility(),
  );
  if (loading ? row === null : h1 === undefined) return null;
  const header = document.querySelector("header").getBoundingClientRect();
  const box = row?.getBoundingClientRect();
  const words = h1?.getBoundingClientRect();
  return {
    middle: loading ? null : (words.top + words.bottom) / 2 - header.bottom,
    row: box && {
      top: box.top - header.bottom,
      height: box.height,
      right: box.right,
    },
  };
}

async function oneLine(page) {
  const { middle: inbox } = await settled(page, title, "the inbox", "/", false);
  const phone = await evaluate(page, () => innerWidth < 768);
  const saw = {};
  for (const path of [...PAGES, ...SETTINGS]) {
    await go(page, path);
    saw[path] = (await settled(page, title, path, path, false)).middle;
  }
  const off = (paths, line) =>
    paths.filter((path) => Math.abs(saw[path] - line) > LEAST);
  const settings = phone ? saw[SETTINGS[0]] : inbox;
  const bad = [...off(PAGES, inbox), ...off(SETTINGS, settings)];
  return {
    ok: bad.length === 0,
    saw: { inbox, settings, off: bad.map((path) => [path, saw[path]]) },
  };
}

async function oneEdge(page) {
  const bad = [];
  for (const path of LISTS) {
    await go(page, path);
    const saw = await settled(
      page,
      (at) => {
        if (location.pathname !== at) return null;
        const row = document.querySelector(
          ".todou-page-head:not([data-loading])",
        );
        const list = row
          ?.closest("main")
          .querySelector(
            ".orz-list:not(nav *, form *), .orz-table-container, .orz-empty-state",
          );
        return list
          ? [list, row].map((el) => el.getBoundingClientRect().right)
          : null;
      },
      `a list at ${path}`,
      path,
    );
    if (Math.abs(saw[0] - saw[1]) > LEAST) bad.push([path, ...saw]);
  }
  for (const path of FORMS) {
    await go(page, path);
    const width = await settled(
      page,
      (at) =>
        location.pathname === at
          ? (document
              .querySelector(".todou-page-head:not([data-loading]) + *")
              ?.getBoundingClientRect().width ?? null)
          : null,
      `a form at ${path}`,
      path,
    );
    if (Math.abs(width - 576) > LEAST) bad.push([path, width]);
  }
  await go(page, "/admin/users/user");
  const widths = await settled(
    page,
    () => {
      const group = document.querySelector("section:has(form)");
      const row = document.querySelector("main [role=switch]")?.parentElement;
      return group && row
        ? [group, row].map((el) => el.getBoundingClientRect().width)
        : null;
    },
    "an account's own page",
  );
  if (widths.some((width) => Math.abs(width - 576) > LEAST))
    bad.push(["/admin/users/user", ...widths]);
  return { ok: bad.length === 0, saw: bad };
}

async function noJump(page) {
  const bad = [];
  for (const path of [
    `${P}/settings/statuses`,
    `${P}/issues/new`,
    "/settings/tokens",
    "/admin/users",
  ]) {
    await evaluate(page, () => {
      window.__hold = true;
    });
    await go(page, path);
    const waiting = await settled(
      page,
      title,
      `${path} on its way`,
      path,
      true,
    );
    await evaluate(page, () => {
      window.__hold = false;
    });
    const there = await settled(page, title, path, path, false);
    if (
      Math.abs(waiting.row.top - there.row.top) > LEAST ||
      Math.abs(waiting.row.height - there.row.height) > LEAST
    ) {
      bad.push([path, waiting.row, there.row]);
    }
  }
  return { ok: bad.length === 0, saw: bad };
}

/** Muted and the trash: where the arrow is, and the title after it. */
async function wayBack(page) {
  const read = (to) => {
    if (location.pathname + location.search !== to) return null;
    // The header has a way back of its own on a phone.
    const seen = (what) =>
      [...document.querySelectorAll(what)].find(
        (el) => el.closest("header") === null && el.checkVisibility(),
      );
    const back = seen("a[aria-label^='Back to ']");
    const h1 = seen("h1");
    const under = seen(".orz-empty-state");
    if (!back || !h1 || !under) return null;
    const [arrow, words, edge, header] = [
      back.querySelector("svg"),
      h1,
      under,
      document.querySelector("header"),
    ].map((el) => el.getBoundingClientRect());
    const middle = (box) => (box.top + box.bottom) / 2 - header.bottom;
    return {
      arrow: arrow.left - edge.left,
      words: words.left - edge.left,
      apart: words.left - arrow.right,
      lines: [middle(arrow), middle(words)],
    };
  };
  const { middle: inbox } = await settled(page, title, "the inbox", "/", false);
  const phone = await evaluate(page, () => innerWidth < 768);
  const saw = {};
  for (const path of ["/inbox/muted", `${P}?deleted=true`]) {
    await go(page, path);
    saw[path] = await settled(page, read, `the way back at ${path}`, path);
  }
  const [muted, trash] = Object.values(saw);
  // A bar's first thing may be a pixel in, for its ring.
  const near = (a, b) => Math.abs(a - b) <= 1 + LEAST;
  return {
    ok:
      [muted, trash].every(
        (at) =>
          near(at.arrow, 0) &&
          at.apart > 0 &&
          near(at.lines[0], at.lines[1]) &&
          // A project's own tabs are over its pages on a phone.
          (phone || near(at.lines[1], inbox)),
      ) && near(muted.words, trash.words),
    saw: { inbox, ...saw },
  };
}

/** The files of the seed, by name, and the addresses of their pages. */
const files = {};
const SHORT = "notes.txt";
const LONG = `${"a-name-with-no-end-in-sight-".repeat(6)}.txt`;

async function filePath(page) {
  const saw = {};
  for (const [name, path] of Object.entries(files)) {
    await go(page, path);
    saw[name] = await settled(
      page,
      (file) => {
        const nav = document.querySelector("nav[aria-label=Breadcrumb]");
        const card = nav?.querySelector("a[href*='/issues/']");
        const h1 = nav?.querySelector("h1");
        // The ref alone until the card is read.
        if (h1?.textContent !== file || !card?.textContent.includes("title"))
          return null;
        // By the fraction: a hair too little is an ellipsis, and the whole
        // pixels of `scrollWidth` do not say so.
        const cut = (el) => {
          const words = document.createRange();
          words.selectNodeContents(el);
          return (
            words.getBoundingClientRect().width >
            el.getBoundingClientRect().width
          );
        };
        const range = document.createRange();
        range.setStart(card.firstChild, 0);
        range.setEnd(card.firstChild, card.firstChild.length);
        return {
          title: cut(card),
          name: cut(h1),
          // What the ref lacks of its room.
          ref:
            range.getBoundingClientRect().right -
            card.getBoundingClientRect().right,
          past: nav.scrollWidth - nav.clientWidth,
        };
      },
      `the page of ${name}`,
      name,
    );
  }
  const [short, long] = [saw[SHORT], saw[LONG]];
  return {
    ok:
      short.title &&
      !short.name &&
      long.name &&
      [short, long].every(({ ref, past }) => ref <= 0 && past <= 0),
    saw: { short, long },
  };
}

/** Of what is written, the name's box and the button of the colour. */
async function oneRow(page) {
  const saw = {};
  for (const [path, opener] of [
    [`${P}/settings/labels`, "New label"],
    [`${P}/settings/statuses`, "New status"],
  ]) {
    await go(page, path);
    saw[opener] = await settled(
      page,
      (opener) => {
        const colour = [
          ...document.querySelectorAll("form .orz-color-picker-trigger"),
        ].find((el) => el.checkVisibility());
        if (colour === undefined) {
          [...document.querySelectorAll("main button")]
            .find((button) => button.innerText.trim() === opener)
            ?.click();
          return null;
        }
        const name = colour.closest("form").querySelector("input");
        return [name, colour].map((el) => {
          const { top, height } = el.getBoundingClientRect();
          return [top, height];
        });
      },
      `what “${opener}” opens`,
      opener,
    );
  }
  return {
    ok: Object.values(saw).every(([name, colour]) =>
      name.every((n, i) => Math.abs(n - colour[i]) <= LEAST),
    ),
    saw,
  };
}

async function cardRoom(page) {
  await go(page, "/cli-auth");
  const room = await settled(
    page,
    () => {
      const body = document.querySelector(".todou-auth-page-body");
      if (!body?.querySelector("input")) return null;
      const card = body.parentElement.getBoundingClientRect();
      const parts = [...body.children].map((el) => el.getBoundingClientRect());
      return [
        parts[0].top - card.top,
        card.right - Math.max(...parts.map((box) => box.right)),
        card.bottom - parts.at(-1).bottom,
        Math.min(...parts.map((box) => box.left)) - card.left,
      ];
    },
    "the card that lets a CLI in",
  );
  return { ok: room.every((side) => Math.abs(side - 24) <= LEAST), saw: room };
}

/** Each run gives a role to an agent of its own. */
let spare = 2;
async function inTheArrow(page) {
  await go(page, `/grant-access?target=heads&login=bot-${spare++}`);
  const look = (answered) => {
    // Its placeholder has the pictures' places too, and no title.
    const h1 = document.querySelector("main h1");
    if (!h1) return null;
    const [agent, project] = [
      ...document.querySelectorAll(".todou-grant-access-face"),
    ].map((el) => el.getBoundingClientRect());
    const way = document.querySelector(".todou-grant-access-way");
    if (!project || (way.dataset.mark === "done") !== answered) return null;
    const still = [h1.getBoundingClientRect(), agent, project].map(
      ({ top }) => top,
    );
    if (answered) return { still };
    const role = way.querySelector("[role=combobox]");
    if (!role) return null;
    const { left, right, top, bottom, width } = role.getBoundingClientRect();
    return {
      still,
      clear: [left - agent.right, project.left - right],
      pressed: [0.05, 0.5, 0.95].map((part) =>
        role.contains(
          document.elementFromPoint(left + width * part, (top + bottom) / 2),
        ),
      ),
    };
  };
  const asked = await settled(page, look, "a role in the arrow", false);
  await evaluate(page, () =>
    [...document.querySelectorAll("main button")]
      .find((button) => button.innerText === "Add to Heads as writer")
      .click(),
  );
  const answered = await settled(page, look, "the answer in its place", true);
  return {
    ok:
      asked.clear.every((room) => room >= 8) &&
      asked.pressed.every(Boolean) &&
      asked.still.every((top, i) => Math.abs(top - answered.still[i]) <= LEAST),
    saw: { asked, answered },
  };
}
async function whoAndWhere(page) {
  await go(page, "/grant-access?target=heads&login=bot-one");
  const saw = await settled(
    page,
    () => {
      const top = (el) => el.getBoundingClientRect().top;
      const names = [...document.querySelectorAll(".todou-grant-access-name")];
      const answers = [...document.querySelectorAll("main button")].filter(
        (button) =>
          /^(Add to Heads as writer|Decline)$/.test(
            button.ariaLabel ?? button.innerText,
          ),
      );
      if (names.length !== 2 || answers.length !== 2) return null;
      return {
        names: names.map(top),
        under: Math.max(
          ...answers.map((el) => el.getBoundingClientRect().bottom),
        ),
        window: innerHeight,
      };
    },
    "the card that gives an agent access",
  );
  return {
    ok:
      Math.abs(saw.names[0] - saw.names[1]) <= LEAST && saw.under <= saw.window,
    saw,
  };
}

/** Where the header's parts are, and what is under them. */
function header(to) {
  if (location.pathname !== to) return null;
  const left = (what, within = document) => {
    const el = [...within.querySelectorAll(what)].find((el) =>
      el.checkVisibility(),
    );
    return el === undefined ? null : el.getBoundingClientRect().left;
  };
  const row = document.querySelector("[data-shell-row=primary]");
  const link = [
    ...document.querySelectorAll(".orz-pane .orz-nav-list-link"),
  ].find((el) => el.querySelector("svg") && el.checkVisibility());
  // The page of an address is here once something says it is, or, for a card,
  // once its list is in the sidebar's place.
  const card = to.includes("/issues/");
  if (card ? link : !document.querySelector(`a[href="${to}"][aria-current]`))
    return null;
  // The slug stands there until the project is read.
  if (
    row.querySelector(".todou-project-switcher-name")?.textContent === "heads"
  )
    return null;
  // A list wider than it reads well is centred, past the page's line.
  const column = document.querySelector("[data-pane-collection]");
  return {
    mark: left(".todou-masthead-mark", row),
    name: left(".todou-masthead-mark + span", row),
    slash: left(".todou-masthead-separator", row),
    project: left(".todou-project-switcher", row),
    tabs: left("nav[aria-label=Project] a", row),
    icon: link ? left("svg", link) : null,
    words: link ? left("span", link) : null,
    line: column?.checkVisibility()
      ? left("[data-pane-collection]") +
        Number.parseFloat(getComputedStyle(column).paddingLeft)
      : null,
  };
}
async function inStep(page) {
  const saw = {};
  const at = async (path) => {
    await go(page, path);
    const to = path.split("?")[0];
    saw[path] = await settled(page, header, `the header at ${path}`, to);
    return saw[path];
  };
  const near = (a, b) => a !== null && b !== null && Math.abs(a - b) <= LEAST;
  const list = await at(P);
  const rest = [];
  for (const path of [
    "/",
    `${P}/insights`,
    `${P}/settings`,
    "/settings/profile",
  ])
    rest.push(await at(path));
  const alone = await at(`${P}/issues/1?from=list`);
  return {
    ok:
      near(list.mark, list.icon) &&
      near(list.name, list.words) &&
      near(list.project, list.line) &&
      list.slash === null &&
      rest.every(
        (one) =>
          near(one.mark, list.mark) &&
          near(one.name, list.name) &&
          (one.project === null || near(one.project, list.project)) &&
          (one.tabs === null || near(one.tabs, list.tabs)),
      ) &&
      // Its list has taken the sidebar's place.
      alone.icon === null &&
      near(alone.mark, list.mark) &&
      alone.name < alone.slash &&
      alone.slash < alone.project &&
      alone.project < list.project,
    saw,
  };
}

/** The header once the project and the account go by these names, `null` for their own. */
async function calledSo(page, project, account) {
  await evaluate(
    page,
    (...names) => {
      const last = (what) => {
        const words = document.createTreeWalker(
          document.querySelector(what),
          NodeFilter.SHOW_TEXT,
        );
        let last = null;
        while (words.nextNode()) last = words.currentNode;
        return last;
      };
      const drawn = [".todou-project-switcher-name", ".todou-account-button"];
      window.__own ??= drawn.map((what) => last(what).data);
      for (const [i, what] of drawn.entries())
        last(what).data = names[i] ?? window.__own[i];
    },
    project,
    account,
  );
  return await settled(
    page,
    () => {
      const box = (what) =>
        document.querySelector(what).getBoundingClientRect();
      const name = document.querySelector(".todou-project-switcher-name");
      return {
        brand: box(".todou-masthead-mark + span").right,
        project: box(".todou-project-switcher").left,
        name: name.clientWidth,
        whole: name.scrollWidth <= name.clientWidth + 1,
        account: box(".todou-account-button").width,
      };
    },
    "the header with these names in it",
  );
}

const LONG_ACCOUNT = "A name of somebody ".repeat(3);

/** An account's long name beside a project's short one, and beside a long one. */
async function longNames(page) {
  await go(page, P);
  const { line } = await settled(page, header, "the header", P);
  const saw = {};
  for (const [which, project] of [
    ["short", null],
    ["long", "Many words of a project ".repeat(4)],
  ]) {
    const own = await calledSo(page, project, null);
    saw[which] = { own, long: await calledSo(page, project, LONG_ACCOUNT) };
  }
  return {
    ok: Object.values(saw).every(
      ({ own, long }) =>
        Math.abs(long.project - line) <= LEAST &&
        long.name === own.name &&
        // Or there was nothing to give way for.
        long.account > own.account,
    ),
    saw: { line, ...saw },
  };
}

/** With the browser's own text a quarter larger, as a reader sets it. */
async function givesRoom(page) {
  await page.send("Page.setFontSizes", { fontSizes: { standard: 20 } });
  await go(page, P);
  const { project: before } = await settled(page, header, "the header", P);
  const saw = await calledSo(page, "A project of some length", LONG_ACCOUNT);
  return {
    ok: saw.project < before && saw.brand < saw.project && saw.whole,
    saw: { before, ...saw },
  };
}

const CASES = [
  {
    name: "one-line",
    viewport: DESK,
    run: oneLine,
    faults: {
      "as-high-as-what-is-in-it": ".todou-page-head{min-height:0!important}",
      "insights-bar-as-it-was":
        ".todou-insights-bar{min-height:44px!important}",
    },
  },
  {
    name: "one-line-on-a-phone",
    viewport: PHONE,
    touch: true,
    run: oneLine,
    faults: {
      "no-room-over-it": ".todou-page-head{padding-top:0!important}",
    },
  },
  {
    name: "one-edge",
    viewport: DESK,
    run: oneEdge,
    faults: {
      "a-list-of-its-own-width": "main .orz-list{max-width:48rem!important}",
    },
  },
  {
    name: "no-jump",
    viewport: DESK,
    run: noJump,
    faults: {
      "a-placeholder-of-its-own":
        ".todou-page-head[data-loading]{min-height:44px!important}",
    },
  },
  {
    name: "in-step",
    // The sidebar goes where a card is opened beside its list.
    viewport: { width: 1500, height: 800 },
    run: inStep,
    faults: {
      "the-brand-where-it-was":
        ".todou-masthead-row--named{padding-left:14px!important}",
      "as-wide-as-its-name": ".todou-masthead-brand-room{width:auto!important}",
      "always-over-the-sidebar":
        ".todou-masthead-brand-room{display:flex!important;width:197px!important}",
    },
  },
  {
    name: "in-step-long-names",
    viewport: { width: 1100, height: 800 },
    run: longNames,
    faults: {
      "the-account-asks-for-all-of-it":
        ".todou-masthead-actions{flex:0 1 auto!important;min-width:0!important}.todou-account-button{max-width:none!important}",
    },
  },
  {
    name: "in-step-gives-room",
    viewport: { width: 1100, height: 800 },
    run: givesRoom,
    faults: {
      "as-wide-as-the-sidebar-all-the-same":
        ".todou-masthead-brand-room{flex-shrink:0!important}",
    },
  },
  {
    name: "way-back",
    viewport: DESK,
    run: wayBack,
    faults: {
      "the-box-on-the-edge": "a[aria-label^='Back to ']{margin:0!important}",
      "after-the-title": ".todou-page-head-back{flex-direction:row-reverse}",
    },
  },
  {
    name: "way-back-on-a-phone",
    viewport: PHONE,
    touch: true,
    run: wayBack,
    faults: {
      "the-box-on-the-edge": "a[aria-label^='Back to ']{margin:0!important}",
    },
  },
  {
    name: "file-path",
    viewport: PHONE,
    touch: true,
    run: filePath,
    faults: {
      "both-give-way":
        ".todou-attachment-frame-crumb{flex:0 1000 auto!important}",
      "down-to-nothing": ".todou-attachment-frame-crumb{min-width:0!important}",
    },
  },
  {
    name: "card-room",
    viewport: DESK,
    run: cardRoom,
    faults: {
      "more-over-it": ".todou-auth-page-body{padding-top:24px!important}",
      "as-little-as-a-card-has":
        ".todou-auth-page>.orz-card{--orz-card-spacing:12px!important}",
    },
  },
  {
    name: "who-and-where",
    viewport: PHONE,
    touch: true,
    run: whoAndWhere,
    faults: {
      "a-hexagon-as-high-as-beside-a-name":
        ".todou-grant-access-face[data-machine]{margin-block:-2px!important}",
      "every-agent-in-between": ".todou-grant-access-pair{margin-bottom:600px}",
    },
  },
  {
    name: "in-the-arrow",
    viewport: { width: 320, height: 700 },
    touch: true,
    run: inTheArrow,
    faults: {
      "as-wide-as-elsewhere":
        ".todou-grant-access-role{flex-shrink:0!important}",
      "under-the-project": ".todou-grant-access-side{z-index:1!important}",
      "the-question-over-them": ".todou-auth-page-head{order:-1!important}",
    },
  },
  {
    name: "one-row",
    viewport: DESK,
    run: oneRow,
    faults: {
      "in-a-line-of-text":
        "form div:has(>.orz-color-picker-trigger){display:block!important}",
      "a-small-button": ".orz-color-picker-trigger{height:24px!important}",
    },
  },
];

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
  await call("POST", "/projects", {
    slug: "heads",
    name: "Heads",
    description: "",
  });
  await call("POST", "/projects/heads/issues", { title: "A card", body: "" });
  const { number } = await call("POST", "/projects/heads/issues", {
    title: `A card with a title that ${"goes on and ".repeat(10)}ends`,
    body: "",
  });
  for (const name of [SHORT, LONG]) {
    const form = new FormData();
    form.append("file", new Blob(["words"], { type: "text/plain" }), name);
    form.append("issue_number", String(number));
    const response = await fetch(
      `${stack.serverUrl}/api/projects/heads/attachments`,
      { method: "POST", headers: { cookie }, body: form },
    );
    if (!response.ok) throw new Error(`attaching ${name}: ${response.status}`);
    files[name] = `/projects/heads/attachments/${(await response.json()).id}`;
  }
  await call("POST", "/projects/heads/labels", { name: "area:web" });
  // More than a window holds, for a page that would list them.
  for (let n = 2; n <= 24; n++)
    await call("POST", "/agents", {
      login: `bot-${n}`,
      display_name: "A bot whose name is long",
    });
  await call("POST", "/agents", { login: "bot-one", display_name: "Bot One" });
  const macro = { kind: "comment", name: "Close it", body: "/close" };
  await call("POST", "/me/macros", { ...macro, project_id: null });
  await call("POST", "/projects/heads/macros", macro);
  return cookie;
}

async function once(browser, stack, cookie, test, css) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 1, ...test.viewport },
      cookie: {
        name: cookie.split("=")[0],
        value: cookie.slice(cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        HOLD,
        ...(css
          ? [
              `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};document.head.append(s)})`,
            ]
          : []),
      ],
    });
    if (test.touch)
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.navigate(`${stack.webUrl}/`);
    await settled(page, title, "the inbox", "/", false);
    return await test.run(page);
  } finally {
    await context.close();
  }
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/page-head-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "page-head-smoke-",
      keep: args.keep,
    });
    const cookie = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const runs = tests.flatMap((test) => [
      { test, name: test.name, wanted: true },
      ...Object.entries(test.faults).map(([fault, css]) => ({
        test,
        css,
        name: `${test.name} / ${fault}`,
        wanted: false,
      })),
    ]);
    // The first page alone: Vite transforms the client for it.
    await once(browser, stack, cookie, { ...tests[0], run: async () => {} });
    const turn = async () => {
      for (let run = runs.shift(); run; run = runs.shift()) {
        // One case that never gets where it measures costs the others nothing.
        const { ok, saw } = await once(
          browser,
          stack,
          cookie,
          run.test,
          run.css,
        ).catch((error) => ({ ok: null, saw: String(error) }));
        if (ok === null) exitCode = 2;
        else if (ok !== run.wanted) exitCode ||= 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok === null ? "not measured" : ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
        );
      }
    };
    await Promise.all([1, 2, 3, 4].map(turn));
  } catch (error) {
    exitCode = 2;
    console.error(`page-head-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`page-head-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
