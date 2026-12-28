#!/usr/bin/env node
/**
 * Manual regression for the surfaces a long name pushes off screen: the shell
 * header's account button (T-500), at 820px, where it still has a name, and the
 * logo, the project's icon and the switcher before it (T-1249), at 669px too; at
 * 390px an event row's inline author (T-501), the project's name in the header,
 * which the account's no longer takes the room of (T-1178), and two form fields
 * holding a picked name, Generate for on the New token form and Project in the
 * move dialog (T-919), and the lists of names a page is made of (T-1250,
 * T-1251, T-1260), and the head of a comment (T-1270).
 * Usage: node scripts/long-name-smoke.mjs [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Owns an isolated stack, API-seeded projects, agent, issue and assignment
 * event, a browser context and its own cleanup.
 * Exit: 0 every case as expected; 1 a layout/fault assertion; 2 coverage or
 * infrastructure failure.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { probeLongNameField } from "./browser/long-name-field-probe.mjs";
import { probeLongNameOverflow } from "./browser/long-name-probe.mjs";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `long-name-smoke — long names: header, event row, two fields

Usage: node scripts/long-name-smoke.mjs [--keep] [--help]

Seeds a project, an issue and an assignment event through the API, renames the
author to the schema's longest legal display name, and measures that no chip
paints past the viewport and the document does not scroll sideways: the event
row at 390px, the account button at 820px, just above the narrowest header that
writes its name out. The project's name has to stand whole beside the account's:
at 390px on the issue page and on the project's issue list, at 669px and 820px on
the list, where the logo, the project's icon and the switcher have to be whole
as well.
Rectangles are intersected with their clipping ancestors first: an ellipsised
chip still holds a full-width name span, and grading the layout box would
report an overflow nobody can see.

Each fix carries its own required red — the account cluster's pre-T-500
flex-none, the chip's pre-T-501 percentage cap, the account button as wide as it
was with a name before T-1178, and the breadcrumb that gave way first, to
nothing, before T-1249 — and each must leave another surface green, so a pass
names which of them it is evidence for.

Two fields that show a picked name (T-919): Generate for on /settings/tokens,
which shows the renamed author by default once an agent exists, and Project in
the move dialog with a second project of the longest legal name picked. Each
trigger and its ▾ must end inside its box (the form; the dialog's content
edge), and the document must not scroll sideways. Each has its own required
red: the field's grid put back to the implicit auto column it had before.

Pages made of names, each at its limit: the page must not scroll sideways, paint
nothing past the window, leave the row's own buttons to be pressed and a few
letters of what stands beside the long name. Each has a red of its own: a stylesheet that draws the names as they were.

--keep  Retain isolated artifacts under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 layout/fault assertion, 2 infrastructure/coverage error.
`;

/**
 * The widest name the schema admits: `user.ts` caps display_name at 200
 * characters, `project.ts` a project's name at the same, and a capital W is the
 * widest glyph the loaded face has to place 200 of. The reported cases were 32
 * of them; the cap is the same shape with no argument left about whether a
 * longer one exists.
 */
const LONGEST_LEGAL_NAME = "W".repeat(200);
const VIEWPORT = {
  width: 390,
  height: 900,
  deviceScaleFactor: 1,
  mobile: true,
};
/** The header has its one row from 640 up, and the account's name from 800. */
const ONE_ROW = { ...VIEWPORT, width: 669 };
const NAMED = { ...VIEWPORT, width: 820 };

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
  const slug = "long-name-smoke";
  await call("POST", "/projects", { slug, name: "Long name", description: "" });
  const path = `/projects/${slug}/issues`;
  const issue = await call("POST", path, {
    title: "Long display name",
    body: "A short description.",
  });
  // An assignment is what puts an author chip inside a sentence, which is the
  // shape T-501 is about; without it the event row has no chip to measure.
  await call("PATCH", `${path}/${issue.number}`, { assignees: [me.login] });
  // Generate for is drawn only once there is an agent to generate for; the field
  // then shows the author, whose name is the long one.
  await call("POST", "/agents", { login: "bot-one", display_name: "bot-one" });
  // Long enough to scroll its title out of sight on a phone.
  const pinned = await call("POST", path, {
    title: "Pinned over a long card",
    body: "A paragraph of its own.\n\n".repeat(40),
  });
  const status = await call("POST", `/projects/${slug}/statuses`, {
    name: "W".repeat(60),
    category: "open",
  });
  await call("PATCH", `${path}/${pinned.number}`, { status_id: status.id });
  await call("POST", `/projects/${slug}/macros`, {
    kind: "comment",
    name: "W".repeat(100),
    body: "Words.",
  });
  // Somewhere for the move dialog to pick, named as long as a project may be.
  await call("POST", "/projects", {
    slug: "long-name-destination",
    name: LONGEST_LEGAL_NAME,
    description: "",
  });
  await call("PATCH", "/me", { display_name: LONGEST_LEGAL_NAME });
  if (!cookie.includes("="))
    throw new Error("seed did not receive an auth cookie");
  return {
    cookie,
    issueUrl: `${stack.webUrl}/projects/${slug}/issues/${issue.number}`,
    listUrl: `${stack.webUrl}/projects/${slug}`,
    tokensUrl: `${stack.webUrl}/settings/tokens`,
    macrosUrl: `${stack.webUrl}/projects/${slug}/settings/macros`,
    statusesUrl: `${stack.webUrl}/projects/${slug}/settings/statuses`,
    membersUrl: `${stack.webUrl}/projects/${slug}/settings/members`,
    adminUrl: `${stack.webUrl}/admin/projects`,
    pinnedUrl: `${stack.webUrl}/projects/${slug}/issues/${pinned.number}`,
  };
}

/**
 * The pages made of names: where, what has to be on it before it is measured,
 * what has to take a press, and the look it had before its fix with what that
 * has to redden.
 */
const pagesOfNames = (fixture) => [
  {
    name: "macros",
    url: fixture.macrosUrl,
    needs: [".todou-setting-row--list-macro"],
    pressable: ['button[aria-label^="Edit W"]'],
    before:
      ".todou-setting-row--list-macro .todou-setting-row-name { display: block; flex-shrink: 0; white-space: nowrap }",
    requiredRed: ["document-scroll-overflow", "painted-past-viewport"],
  },
  {
    name: "statuses",
    url: fixture.statusesUrl,
    needs: [".todou-setting-row--list-status"],
    pressable: ['button[aria-label^="edit status W"]'],
    before: ".todou-status-pill { max-width: none }",
    requiredRed: ["document-scroll-overflow", "painted-past-viewport"],
  },
  {
    name: "status-on-list",
    url: fixture.listUrl,
    needs: [".todou-status-pill"],
    before:
      ".todou-status-pill, .todou-status-menu-trigger { max-width: none; flex-shrink: 0 }",
    requiredRed: ["document-scroll-overflow", "painted-past-viewport"],
  },
  {
    name: "status-on-card",
    url: fixture.pinnedUrl,
    needs: [".todou-status-pill", ".todou-event-row-from"],
    surfaces: ["pinned-bar"],
    before:
      ".todou-status-pill, .todou-status-menu-trigger { max-width: none; flex-shrink: 0 } .todou-issue-return-row-title { min-width: 0 } .todou-issue-return-row-controls { flex-shrink: 0 }",
    requiredRed: [
      "document-scroll-overflow",
      "pinned-title-gone",
      "pinned-details-cut",
    ],
  },
  {
    name: "comment-head",
    url: fixture.issueUrl,
    needs: [".todou-comment-head button"],
    viewports: [ONE_ROW, { ...VIEWPORT, width: 1024 }],
    surfaces: ["comment-head"],
    before:
      ".todou-comment-head > .todou-comment-head-line { flex-basis: auto !important } .todou-comment-head .todou-user-chip--named { max-width: 100% !important }",
    requiredRed: ["comment-head-on-lines"],
  },
  {
    name: "admin-projects",
    url: fixture.adminUrl,
    needs: [".todou-account-row--list-project"],
    viewports: [ONE_ROW, VIEWPORT],
    legible: [".todou-account-row--list-project .todou-account-row-name"],
    // As wide as a name of sixty letters: a longer one took a line of its own.
    before:
      ".todou-account-row-note--place-end { max-width: none; width: calc(100% - 6rem) }",
    requiredRed: [
      ".todou-account-row--list-project .todou-account-row-name-gone",
    ],
  },
  {
    name: "members",
    url: fixture.membersUrl,
    needs: [".todou-setting-row--list-member"],
    legible: [".todou-setting-row--list-member .todou-user-chip-login"],
    before:
      ".todou-user-chip--named > :has(> .todou-user-chip-login) { display: block; overflow-x: clip } .todou-user-chip-name { overflow: visible }",
    requiredRed: [
      ".todou-setting-row--list-member .todou-user-chip-login-gone",
    ],
  },
];

const EVENT_AUTHOR = '[id^="event-"] a[href^="/users/"]';
const ISSUE_FOR = 'button[aria-labelledby$="-for-value"]';

/** `needs`: what the case reads beyond the shell header's account chip. */
async function openPage(
  context,
  fixture,
  url,
  needs = [],
  viewport = VIEWPORT,
) {
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport,
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url,
    },
  });
  try {
    await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
    await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await page.navigate(url);
    const selectors = [
      "header button [data-slot='avatar']",
      ...(url === fixture.issueUrl ? [EVENT_AUTHOR] : []),
      ...needs,
    ];
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const ready = await evaluate(
        page,
        (all) => all.every((selector) => document.querySelector(selector)),
        selectors,
      );
      if (ready) {
        // The account chip and the event row arrive from two queries; a frame
        // after both are present is what settles the row's flex distribution.
        await sleep(600);
        return page;
      }
      await sleep(150);
    }
    throw new Error(`${url} did not render all of ${selectors.join(", ")}`);
  } catch (error) {
    await page.close();
    throw error;
  }
}

/** Polls `fn` in the page and returns its first truthy value. */
async function waitFor(page, what, fn, ...args) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await evaluate(page, fn, ...args);
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`never saw ${what}`);
}

/**
 * Clicks the first element matching `selector`, and holding `text` if given,
 * once there is a point on it that hit-tests to it: a row holding a long name
 * reaches past the viewport, so its centre is not somewhere a reader can click.
 * The element must also have stopped moving: ⋯ clicked while the Details sheet
 * is still sliding up opens All references, not the menu.
 */
async function clickOn(page, selector, text = null) {
  const point = await waitFor(
    page,
    `something to click at ${selector}`,
    async (selector, text) => {
      const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
      const frames = () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      for (const element of document.querySelectorAll(selector)) {
        if (text !== null && !element.textContent.includes(text)) continue;
        const before = element.getBoundingClientRect();
        if (before.width === 0 || before.height === 0) continue;
        await frames();
        const box = element.getBoundingClientRect();
        if (box.left !== before.left || box.top !== before.top) continue;
        const x = clamp(
          box.left + box.width / 2,
          Math.max(box.left, 0) + 1,
          Math.min(box.right, innerWidth) - 1,
        );
        const y = clamp(
          box.top + box.height / 2,
          Math.max(box.top, 0) + 1,
          Math.min(box.bottom, innerHeight) - 1,
        );
        const hit = document.elementFromPoint(x, y);
        if (hit && element.contains(hit)) return { x, y };
      }
      return null;
    },
    selector,
    text,
  );
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      ...point,
      button: "left",
      clickCount: 1,
    });
  }
}

/**
 * From the issue page to the long project picked in the move dialog, the way a
 * reader gets there: below the breakpoint the ⋯ lives in the Details sheet.
 */
async function pickLongProject(page) {
  const shown = (selector) =>
    [...document.querySelectorAll(selector)].some(
      (button) => button.getBoundingClientRect().width > 0,
    );
  await waitFor(
    page,
    "More actions or Details",
    shown,
    'button[aria-label="More actions"], button[aria-label="Details"]',
  );
  if (!(await evaluate(page, shown, 'button[aria-label="More actions"]'))) {
    await clickOn(page, 'button[aria-label="Details"]');
  }
  await clickOn(page, 'button[aria-label="More actions"]');
  await clickOn(page, '[role="menuitem"]', "Move to another project");
  // The Details sheet is a dialog with pickers of its own: the trigger is the
  // one the Project label names.
  await waitFor(page, "the move dialog's Project field", () => {
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      const label = [...dialog.querySelectorAll("label")].find(
        (candidate) => candidate.textContent === "Project",
      );
      if (!label?.id) continue;
      const trigger = [...dialog.querySelectorAll("button")].find((button) =>
        (button.getAttribute("aria-labelledby") ?? "")
          .split(" ")
          .includes(label.id),
      );
      trigger?.setAttribute("data-long-name-smoke", "project");
      return trigger !== undefined;
    }
    return false;
  });
  await clickOn(page, '[data-long-name-smoke="project"]');
  await clickOn(page, '[role="option"]', LONGEST_LEGAL_NAME);
  await waitFor(
    page,
    "the long project on the Project trigger",
    (name) =>
      document
        .querySelector('[data-long-name-smoke="project"]')
        ?.textContent.includes(name) &&
      !document.querySelector('[role="option"]'),
    LONGEST_LEGAL_NAME,
  );
  await sleep(600);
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
  const cases = [];
  // A red case says which surface it is a red *for*. A fault that reddens the
  // other one has injected something broader than the rule it names.
  const record = (
    name,
    result,
    { requiredRed = null, quiet = [], viewport = VIEWPORT } = {},
  ) => {
    const coverageErrors = result.coverageErrors.filter(
      (entry) => !quiet.includes(entry),
    );
    if (result.viewport !== viewport.width)
      coverageErrors.push(`expected-${viewport.width}px-viewport`);
    const pass =
      coverageErrors.length === 0 &&
      (requiredRed === null
        ? result.failures.length === 0
        : requiredRed.every((failure) => result.failures.includes(failure)));
    const entry = {
      name,
      status: pass ? "pass" : "fail",
      requiredRed,
      ...result,
      coverageErrors,
    };
    cases.push(entry);
    console.log(`CASE ${JSON.stringify(entry)}`);
    if (!pass) exitCode = Math.max(exitCode, coverageErrors.length ? 2 : 1);
  };

  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "long-name-smoke-",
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
      for (const [name, url, viewport, surfaces] of [
        [
          "green-issue",
          fixture.issueUrl,
          VIEWPORT,
          ["project-name", "event-author"],
        ],
        ["green-list", fixture.listUrl, VIEWPORT, ["project-name"]],
        [
          "green-one-row",
          fixture.listUrl,
          ONE_ROW,
          ["header-marks", "project-name"],
        ],
        [
          "green-account",
          fixture.listUrl,
          NAMED,
          ["account-button", "header-marks", "project-name"],
        ],
      ]) {
        const page = await openPage(context, fixture, url, [], viewport);
        try {
          record(
            name,
            await evaluate(page, probeLongNameOverflow, { surfaces }),
            { viewport },
          );
        } finally {
          await page.close();
        }
      }
      // A fresh page per fault: these mutate the live document, and a clean
      // read on a mutated page is not a restore.
      for (const [
        name,
        faults,
        viewport,
        surfaces,
        requiredRed,
        stillGreen,
      ] of [
        [
          "account-unshrinkable-red",
          { accountUnshrinkable: true },
          NAMED,
          ["account-button", "event-author"],
          ["account-button-past-viewport", "document-scroll-overflow"],
          "event-author-past-viewport",
        ],
        [
          "chip-uncapped-red",
          { chipUncapped: true },
          VIEWPORT,
          ["project-name", "event-author"],
          ["event-author-past-viewport", "document-scroll-overflow"],
          "project-name-cut",
        ],
        [
          "account-named-red",
          { accountNamed: true },
          VIEWPORT,
          ["project-name", "event-author"],
          ["project-name-cut"],
          "event-author-past-viewport",
        ],
        [
          "marks-give-way-red",
          { marksGiveWay: true },
          NAMED,
          ["header-marks", "project-name", "account-button"],
          ["logo-cut", "icon-cut", "switcher-cut"],
          "account-button-past-viewport",
        ],
      ]) {
        const page = await openPage(
          context,
          fixture,
          fixture.issueUrl,
          [],
          viewport,
        );
        try {
          const result = await evaluate(page, probeLongNameOverflow, {
            faults,
            surfaces,
            // The fault holds one surface wide open, so its name is not asked
            // to ellipsise and "no pressure" is the fault working.
            expectPressure: false,
          });
          record(name, result, { requiredRed, viewport });
          if (result.failures.includes(stillGreen)) {
            console.log(
              `NOTE ${name} also reddened ${stillGreen}, which it does not name`,
            );
            exitCode = Math.max(exitCode, 1);
          }
        } finally {
          await page.close();
        }
      }
      const restored = await openPage(context, fixture, fixture.issueUrl);
      try {
        record(
          "restored-green",
          await evaluate(restored, probeLongNameOverflow, {
            surfaces: ["project-name", "event-author"],
          }),
        );
      } finally {
        await restored.close();
      }

      for (const page of pagesOfNames(fixture)) {
        const { surfaces = [], pressable = [], legible = [], needs } = page;
        const measure = async (viewport, faultCss = "") => {
          const tab = await openPage(
            context,
            fixture,
            page.url,
            needs,
            viewport,
          );
          try {
            return await evaluate(tab, probeLongNameOverflow, {
              surfaces,
              pressable,
              legible,
              faultCss,
              expectPressure: false,
            });
          } finally {
            await tab.close();
          }
        };
        for (const viewport of page.viewports ?? [VIEWPORT, ONE_ROW]) {
          record(
            `green-${page.name}-${viewport.width}`,
            await measure(viewport),
            {
              viewport,
            },
          );
        }
        const [viewport] = page.viewports ?? [VIEWPORT];
        record(
          `${page.name}-as-before-red`,
          await measure(viewport, page.before),
          { requiredRed: page.requiredRed, viewport },
        );
      }

      const openTokens = () =>
        openPage(context, fixture, fixture.tokensUrl, [ISSUE_FOR]);
      const openMove = async () => {
        const page = await openPage(context, fixture, fixture.issueUrl);
        try {
          await pickLongProject(page);
          return page;
        } catch (error) {
          await page.close();
          throw error;
        }
      };
      for (const [name, open, field, faults, requiredRed] of [
        ["green-tokens", openTokens, "issue-for", {}, null],
        ["green-move", openMove, "move-project", {}, null],
        [
          "tokens-grid-auto-red",
          openTokens,
          "issue-for",
          { gridAuto: true },
          ["issue-for-past-box", "document-scroll-overflow"],
        ],
        // The dialog clips what runs past it, so the page never widens here.
        [
          "move-grid-auto-red",
          openMove,
          "move-project",
          { gridAuto: true },
          ["move-project-past-box"],
        ],
      ]) {
        const page = await open();
        try {
          record(
            name,
            await evaluate(page, probeLongNameField, { field, faults }),
            { requiredRed },
          );
        } finally {
          await page.close();
        }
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
    console.error(`long-name-smoke: ${error.stack ?? error}`);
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
    name: "long-name-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "long-name-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
