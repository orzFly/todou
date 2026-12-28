#!/usr/bin/env node
/**
 * Manual 390px regression for the search jump rows (T-446): the offer panel's
 * rows in the header box, and the jump banner on the search page. And for the
 * hits below them: a file under several folders leaves the words found in it
 * a column to stand in (T-1181), a card found by its title says when it was
 * written and its state on one line of letters (T-1209), and the word that was
 * looked for can be read in high contrast (T-1211).
 *
 * Usage: node scripts/search-wrap-smoke.mjs [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as browser-layout-smoke.mjs. Owns an isolated
 * stack, its API-seeded projects, agent, cards and comment, a browser context
 * and cleanup.
 * Exit: 0 every case passed; 1 a layout/fault assertion; 2 usage, prerequisite,
 * startup, cleanup, or a check that never reached its target.
 *
 * The fixture is the longest ref the schema can actually be made to produce:
 * a 64-character slug (`ProjectSlug`), a 20-character prefix
 * (`MAX_PREFIX_LENGTH`) and a comment by an author whose name is 64 characters
 * (`MAX_LOGIN_LENGTH`) — built through the real endpoints so the server's own
 * validators are what call it legal.
 *
 * The author is a machine account on purpose. The signed-in human keeps a
 * short display name, because the header's own account chip overflows the page
 * under a long one (T-500) and would make every page-level number here green
 * or red for somebody else's reason.
 *
 * The comment carries an agent context whose model is as long as the schema
 * allows (200 characters), so the byline under the row (T-869) is graded with
 * its longest name and its longest badge together.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  boxOfFoundWord,
  probeBadgeFold,
  probeFoundWord,
  probeHeadLine,
  probeHitWords,
  probeRefRowWidth,
  probeShortRowParity,
} from "./browser/search-wrap-probe.mjs";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 1 };

const HELP = `search-wrap-smoke — search jump rows at 390px (T-446)

Usage: node scripts/search-wrap-smoke.mjs [--keep] [--help]

Drives the real offer panel and the real jump banner over a schema-maximal
comment ref, and grades each surface by the number that can see its own failure:
the banner by document.scrollWidth, the panel by its own scrollWidth. The
page-level number is *required to stay green* in the panel's red case, which is
what stops the two criteria being swapped for one another.

Each surface is then re-measured with the pre-fix markup put back — \`shrink-0\`
on the ref token and every allocated width removed, both halves at once — and
has to go red, then green again once it is restored.

The comment row's byline (T-869) is graded on both surfaces by its own
scrollWidth and by its name surviving whole in the DOM; making its author and
badge refuse to shrink is that check's required red. A second comment, by an
agent with a short name, has its byline narrowed a pixel at a time on the
search page: at every width the badge's model is whole, cut with its first
letter and the ellipsis showing, or folded away to the icon; taking the
badge's wrap away is that check's required red.

Finally four short refs (plain, comment, slug-qualified, and one typed at a
moved card's old address) are compared child by child against a replica of the
pre-fix markup built in the same row box, which must be identical; taking the
row's centring away is that check's required red. The comment row is
compared on its first line alone, and taking the one-line height off the
slot that holds its icon is its required red.

Then the hits of one word in three spec files, a short name and two paths: at
390 and at 1280 the words of each are at least 160px wide, the short name
stays on their line, and nothing goes past the row. The pre-fix columns put
back, where the file took all it wanted, are the required red.

Last the cards found by their titles, a short one and one of two lines: at 900
and at 1280 the time and the state stand on the title's first line, letters
level, and the row is no higher than the title. The byline centred on the
title, as it was, is the required red.

And in high contrast, dark and light, the word that was looked for: 4.5:1 on its
ground, and the ground told from the page's (T-1211). A ground as thin as it was
is the required red.

--keep  Retain isolated artifacts under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 layout/fault assertion, 2 infrastructure/coverage error.
`;

/** Schema maxima, spelled without a hyphen: a hyphen is a break opportunity. */
const LONG_SLUG = "a".repeat(64);
const LONG_PREFIX = "Z".repeat(20);
const LONG_LOGIN = "b".repeat(64);
/** `AgentContext.model`'s maximum, without a hyphen for the same reason. */
const LONG_CONTEXT = { agent: "claude-code", model: "m".repeat(200) };
/**
 * An agent whose name leaves its badge room to give up: beside the long name
 * above, the badge never gets a pixel and its folding is never exercised.
 */
const SHORT_AGENT = { login: "bot-one", display_name: "Bot One" };
const SHORT_CONTEXT = { agent: "claude-code", model: "claude-opus-5-5" };
const HOME = "home";
const MIRROR = "mirror";
/** The word looked for, and the files it is in. */
const WORD = "turnips";
const SHORT_FILE = "design.md";
const LONG_FILES = [
  "a/path/that/takes/room/plan.md",
  `docs/${"a-folder-with-a-long-name/".repeat(4)}proposal.md`,
];
/** Two cards that are found by a word in their titles. */
const TITLE_WORD = "marrows";
const TITLES = {
  short: `The ${TITLE_WORD} were watered`,
  long: `Ask the neighbours whether the ${TITLE_WORD} by the south wall may be cut back before the frost comes in October`,
};

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, token = null, context = null) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token === null
          ? cookie
            ? { cookie }
            : {}
          : { authorization: `Bearer ${token}` }),
        ...(context === null
          ? {}
          : { "x-todou-agent-context": JSON.stringify(context) }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie && token === null) cookie = setCookie.split(";", 1)[0];
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };

  await call("POST", "/auth/login");
  // Short on purpose; see the header note at the top of this file.
  await call("PATCH", "/me", { display_name: "Dev" });

  const project = async (slug, name, prefix) => {
    await call("POST", "/projects", { slug, name, description: "" });
    await call("PUT", `/projects/${slug}/references/format`, { prefix });
  };
  await project(HOME, "Home", "H");
  await project(MIRROR, "Mirror", "M");
  await project(LONG_SLUG, "A project with a very long slug", LONG_PREFIX);

  const agent = await call("POST", "/agents", {
    login: LONG_LOGIN,
    display_name: LONG_LOGIN,
  });
  const issued = await call("POST", `/agents/${agent.id}/tokens`, {
    name: "search-wrap-smoke",
  });
  // Without membership the comment is a 404 and the row never becomes ready.
  await call("POST", `/projects/${LONG_SLUG}/members`, {
    login: LONG_LOGIN,
    role: "writer",
  });

  const shortAgent = await call("POST", "/agents", SHORT_AGENT);
  const shortIssued = await call("POST", `/agents/${shortAgent.id}/tokens`, {
    name: "search-wrap-smoke",
  });
  await call("POST", `/projects/${HOME}/members`, {
    login: SHORT_AGENT.login,
    role: "writer",
  });

  const issue = (slug, title) =>
    call("POST", `/projects/${slug}/issues`, { title, body: "seed" });

  const plain = await issue(HOME, "The card a short ref names");
  const note = await call(
    "POST",
    `/projects/${HOME}/issues/${plain.number}/comments`,
    { body: "A note by the signed-in human, whose name is short." },
  );
  const agentNote = await call(
    "POST",
    `/projects/${HOME}/issues/${plain.number}/comments`,
    { body: "A note by an agent whose badge has room to give up." },
    shortIssued.token,
    SHORT_CONTEXT,
  );
  if (agentNote.agent_context?.model !== SHORT_CONTEXT.model) {
    throw new Error("the agent's comment was written without its context");
  }
  const planned = await issue(HOME, "A card with a spec in folders");
  await call("POST", `/projects/${HOME}/issues/${planned.number}/spec/push`, {
    message: "v1",
    files: [SHORT_FILE, ...LONG_FILES].map((path) => ({
      path,
      body: `The ${WORD} go in the walled bed, two rows of them, with the netting over them until the first frost has been.`,
    })),
  });
  for (const title of Object.values(TITLES)) await issue(HOME, title);
  for (let n = 0; n < 2; n++) await issue(MIRROR, `Mirror card ${n + 1}`);
  const qualified = await issue(MIRROR, "The card a qualified ref names");
  const travelling = await issue(MIRROR, "The card that moved house");
  const moved = await call(
    "POST",
    `/projects/${MIRROR}/issues/${travelling.number}/move`,
    { to_project: HOME, dry_run: false },
  );

  const long = await issue(LONG_SLUG, "A card in the project with a long slug");
  await issue(LONG_SLUG, "Another card, so the project offer has a peek");
  const longNote = await call(
    "POST",
    `/projects/${LONG_SLUG}/issues/${long.number}/comments`,
    { body: "A note by an author with a name at the schema's maximum." },
    issued.token,
    LONG_CONTEXT,
  );
  if (longNote.agent_context?.model !== LONG_CONTEXT.model) {
    throw new Error("the long comment was written without its agent context");
  }

  const longRef = `${LONG_SLUG}/${LONG_PREFIX}-${long.number}#comment-${longNote.id}`;
  return {
    cookie,
    webUrl: stack.webUrl,
    longRef,
    longAuthor: LONG_LOGIN,
    agentRef: `H-${plain.number}#comment-${agentNote.id}`,
    agentAuthor: SHORT_AGENT.display_name,
    // Every one of these is a short ref: what the reverse check grades is that
    // a row with room to spare was not touched at all.
    short: [
      { typed: `H-${plain.number}`, spelled: `H-${plain.number}` },
      {
        typed: `H-${plain.number}#comment-${note.id}`,
        spelled: `H-${plain.number}#comment-${note.id}`,
        author: "Dev",
      },
      {
        typed: `M-${qualified.number}`,
        spelled: `${MIRROR}/M-${qualified.number}`,
      },
      {
        typed: `${MIRROR}/M-${travelling.number}`,
        spelled: `H-${moved.moved_to.number}`,
      },
    ],
  };
}

async function waitFor(page, fn, args, what, budgetMs = 30_000) {
  const deadline = Date.now() + budgetMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await evaluate(page, fn, ...args);
    if (last === true) return;
    await sleep(100);
  }
  throw new Error(`${what} never happened (last: ${JSON.stringify(last)})`);
}

async function openPage(browser, context, fixture, path) {
  const equals = fixture.cookie.indexOf("=");
  const url = `${fixture.webUrl}${path}`;
  const page = await browser.newPage({
    context,
    // `mobile: false` so the widths below are literal CSS pixels rather than a
    // mobile viewport's scaled ones; every media query this page reads is a
    // width query, and 390 is 390 either way.
    viewport: { ...VIEWPORT, mobile: false },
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
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

/** The banner, on the search page a shared `?q=` link lands on. */
async function openBanner(browser, context, fixture, ref) {
  const page = await openPage(
    browser,
    context,
    fixture,
    `/projects/${HOME}/search?q=${encodeURIComponent(ref)}`,
  );
  try {
    await waitFor(
      page,
      (spelled) => {
        const panel = document.querySelector('[role="listbox"]');
        const rows = [...document.querySelectorAll("[data-jump-row]")].filter(
          (row) => panel === null || !panel.contains(row),
        );
        return rows.some(
          (row) =>
            row
              .querySelector("[data-jump-part][title]")
              ?.getAttribute("title") === spelled,
        );
      },
      [ref],
      "the jump banner",
    );
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

/** The offer panel, opened the way a narrow header opens it. */
async function openPanel(browser, context, fixture, typed, expected) {
  const page = await openPage(browser, context, fixture, `/projects/${HOME}`);
  try {
    await waitFor(
      page,
      () => document.querySelector('[aria-label="Search"]') !== null,
      [],
      "the narrow header's search control",
    );
    await evaluate(page, () =>
      document.querySelector('[aria-label="Search"]').click(),
    );
    await waitFor(
      page,
      () =>
        document.activeElement ===
        document.querySelector('[aria-label="Search this project"]'),
      [],
      "the search box taking focus",
    );
    // Real editing rather than an assignment to `value`: a controlled React
    // input ignores the latter and the offer would never be asked for.
    await page.send("Input.insertText", { text: typed });
    await waitFor(
      page,
      (want) => {
        const panel = document.querySelector('[role="listbox"]');
        if (panel === null) return { panel: null };
        const titles = [
          ...panel.querySelectorAll("[data-jump-row] [data-jump-part][title]"),
        ].map((token) => token.getAttribute("title"));
        return (
          titles.filter((title) => want.includes(title)).length ===
            want.length || { titles }
        );
      },
      [expected],
      `the offer for ${JSON.stringify(typed)}`,
    );
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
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
  /**
   * `requiredRed` says which failures a red case is a red *for*; without it a
   * fault passes on any complaint, including one it was never meant to cause.
   * `requiredGreen` is the other half, and the reason this file exists: the
   * panel's red case has to leave `document-scroll-overflow` absent, or the
   * two surfaces' criteria are interchangeable after all.
   */
  const record = (
    name,
    result,
    { expectRed = false, requiredRed = null, requiredGreen = [] } = {},
  ) => {
    const coverageErrors = [...(result.coverageErrors ?? [])];
    if (result.viewportWidth !== undefined && result.viewportWidth !== 390) {
      coverageErrors.push("expected-390px-viewport");
    }
    const failures = result.failures ?? [];
    const held = requiredGreen.filter((failure) => failures.includes(failure));
    const red =
      requiredRed === null
        ? failures.length > 0
        : requiredRed.every((failure) => failures.includes(failure));
    const green = failures.length === 0;
    const pass =
      coverageErrors.length === 0 &&
      held.length === 0 &&
      (expectRed ? !green && red : green);
    const entry = {
      name,
      status: pass ? "pass" : "fail",
      expectRed,
      requiredRed,
      requiredGreen,
      brokenGreen: held,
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
      prefix: "search-wrap-smoke-",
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
      // The banner: nothing contains it, so the page is what moves.
      const banner = await openBanner(
        browser,
        context,
        fixture,
        fixture.longRef,
      );
      try {
        const options = {
          surface: "banner",
          spelled: fixture.longRef,
          author: fixture.longAuthor,
        };
        record(
          "banner-green",
          await evaluate(banner, probeRefRowWidth, options),
        );
        record(
          "banner-rigid-token-red",
          await evaluate(banner, probeRefRowWidth, options, {
            rigidToken: true,
          }),
          { expectRed: true, requiredRed: ["document-scroll-overflow"] },
        );
        record(
          "banner-restored-green",
          await evaluate(banner, probeRefRowWidth, options),
        );
        record(
          "banner-rigid-byline-red",
          await evaluate(banner, probeRefRowWidth, options, {
            rigidByline: true,
          }),
          { expectRed: true, requiredRed: ["byline-overflow"] },
        );
        record(
          "banner-byline-restored-green",
          await evaluate(banner, probeRefRowWidth, options),
        );
      } finally {
        await banner.close();
      }

      // The panel: `overflow-y-auto` makes it its own horizontal scroller, so
      // the page never moves and only the panel's own number can see this.
      const comment = await openPanel(
        browser,
        context,
        fixture,
        fixture.longRef,
        [fixture.longRef],
      );
      try {
        const options = {
          surface: "panel",
          spelled: fixture.longRef,
          author: fixture.longAuthor,
        };
        record(
          "panel-comment-green",
          await evaluate(comment, probeRefRowWidth, options),
        );
        record(
          "panel-comment-rigid-token-red",
          await evaluate(comment, probeRefRowWidth, options, {
            rigidToken: true,
          }),
          {
            expectRed: true,
            requiredRed: ["panel-scroll-overflow"],
            requiredGreen: ["document-scroll-overflow"],
          },
        );
        record(
          "panel-comment-restored-green",
          await evaluate(comment, probeRefRowWidth, options),
        );
        record(
          "panel-comment-rigid-byline-red",
          await evaluate(comment, probeRefRowWidth, options, {
            rigidByline: true,
          }),
          {
            expectRed: true,
            requiredRed: ["byline-overflow"],
            requiredGreen: ["document-scroll-overflow"],
          },
        );
        record(
          "panel-comment-byline-restored-green",
          await evaluate(comment, probeRefRowWidth, options),
        );
      } finally {
        await comment.close();
      }

      // The same panel over the rows whose tokens todou never formatted: the
      // project offer spells what was typed, and each peeked card spells that
      // with its own number stuck on.
      const typed = `${LONG_SLUG}/`;
      const offers = await openPanel(browser, context, fixture, typed, [
        typed,
        `${typed}1`,
      ]);
      try {
        const options = { surface: "panel", spelled: typed, minimumRows: 2 };
        record(
          "panel-project-green",
          await evaluate(offers, probeRefRowWidth, options),
        );
        record(
          "panel-project-rigid-token-red",
          await evaluate(offers, probeRefRowWidth, options, {
            rigidToken: true,
          }),
          {
            expectRed: true,
            requiredRed: ["panel-scroll-overflow"],
            requiredGreen: ["document-scroll-overflow"],
          },
        );
        record(
          "panel-project-restored-green",
          await evaluate(offers, probeRefRowWidth, options),
        );
      } finally {
        await offers.close();
      }

      // The badge under a comment row, narrowed through every width it has.
      const signed = await openBanner(
        browser,
        context,
        fixture,
        fixture.agentRef,
      );
      try {
        // From wider than any 390px row, so the whole model is in the sweep.
        const options = {
          spelled: fixture.agentRef,
          author: fixture.agentAuthor,
          from: 400,
        };
        record(
          "badge-fold-green",
          await evaluate(signed, probeBadgeFold, options),
        );
        record(
          "badge-unfolded-red",
          await evaluate(signed, probeBadgeFold, options, {
            badgeUnfolded: true,
          }),
          { expectRed: true, requiredRed: ["badge-text-sliver"] },
        );
        record(
          "badge-fold-restored-green",
          await evaluate(signed, probeBadgeFold, options),
        );
      } finally {
        await signed.close();
      }

      const hits = await openPage(
        browser,
        context,
        fixture,
        `/projects/${HOME}/search?q=${WORD}`,
      );
      try {
        const files = { short: SHORT_FILE, long: LONG_FILES };
        await waitFor(
          hits,
          (count) =>
            document.querySelectorAll('li > a[href*="/spec?file="]').length ===
            count,
          [1 + LONG_FILES.length],
          "the hits in the spec's files",
        );
        for (const width of [390, 1280]) {
          await hits.send("Emulation.setDeviceMetricsOverride", {
            ...VIEWPORT,
            width,
            mobile: false,
          });
          await sleep(300);
          record(
            `hits-${width}-green`,
            await evaluate(hits, probeHitWords, files),
          );
          record(
            `hits-${width}-file-first-red`,
            await evaluate(hits, probeHitWords, files, { fileFirst: true }),
            { expectRed: true, requiredRed: ["words-squeezed"] },
          );
          record(
            `hits-${width}-restored-green`,
            await evaluate(hits, probeHitWords, files),
          );
        }
      } finally {
        await hits.close();
      }

      const found = await openPage(
        browser,
        context,
        fixture,
        `/projects/${HOME}/search?q=${TITLE_WORD}`,
      );
      try {
        await waitFor(
          found,
          (count) =>
            document.querySelectorAll(
              ".todou-search-group-line [data-byline=wide]",
            ).length === count,
          [Object.keys(TITLES).length],
          "the cards found by their titles",
        );
        for (const width of [900, 1280]) {
          await found.send("Emulation.setDeviceMetricsOverride", {
            ...VIEWPORT,
            width,
            mobile: false,
          });
          await sleep(300);
          const line = async (fault) => {
            const saw = await evaluate(found, probeHeadLine, TITLES, fault);
            return width === 900 && saw.wraps === false
              ? { coverageErrors: ["the-long-title-does-not-wrap"], ...saw }
              : saw;
          };
          record(`head-${width}-green`, await line({}));
          record(`head-${width}-centred-red`, await line({ centred: true }), {
            expectRed: true,
            requiredRed: [
              "state-off-the-time:short",
              ...(width === 900 ? ["state-off-the-time:long"] : []),
            ],
          });
          record(`head-${width}-restored-green`, await line({}));
        }
        // Colours that only a photograph has: the system's stand in for the
        // page's where it is painted, and not in what a script reads.
        for (const mode of ["dark", "light"]) {
          await found.send("Emulation.setEmulatedMedia", {
            features: [
              { name: "forced-colors", value: "active" },
              { name: "prefers-color-scheme", value: mode },
            ],
          });
          const word = async (fault) => {
            const box = await evaluate(found, boxOfFoundWord, fault);
            if (box === null) return { coverageErrors: ["no-word-is-painted"] };
            await sleep(300);
            const { data } = await found.send("Page.captureScreenshot", {
              format: "png",
              clip: { ...box, scale: 2 },
            });
            return evaluate(found, probeFoundWord, data);
          };
          record(`found-word-${mode}-green`, await word({}));
          record(`found-word-${mode}-thin-red`, await word({ thin: true }), {
            expectRed: true,
            requiredRed: [
              "ground-unseen",
              ...(mode === "dark" ? ["word-unread"] : []),
            ],
          });
          record(`found-word-${mode}-restored-green`, await word({}));
        }
      } finally {
        await found.close();
      }

      // The other direction, once per spelling a short ref comes in.
      for (const [index, short] of fixture.short.entries()) {
        const page = await openPanel(browser, context, fixture, short.typed, [
          short.spelled,
        ]);
        try {
          const options = {
            spelled: short.spelled,
            author: short.author ?? null,
          };
          const label = `short-${index}-${short.spelled.replace(/\W+/g, "-")}`;
          record(
            `${label}-unchanged`,
            await evaluate(page, probeShortRowParity, options),
          );
          // One row is enough to prove this check can fail; running the fault
          // on every spelling would grade the same mechanism four times.
          if (index === 0) {
            record(
              `${label}-items-start-red`,
              await evaluate(page, probeShortRowParity, options, {
                itemsStart: true,
              }),
              { expectRed: true, requiredRed: ["short-ref-offset-changed"] },
            );
            record(
              `${label}-restored`,
              await evaluate(page, probeShortRowParity, options),
            );
          }
          // The two-line row's own red: the first line has to stay where the
          // one-line row had it, and the slots are what keep it there.
          if (short.author !== undefined) {
            record(
              `${label}-slot-unsized-red`,
              await evaluate(page, probeShortRowParity, options, {
                slotUnsized: true,
              }),
              { expectRed: true, requiredRed: ["short-ref-offset-changed"] },
            );
            record(
              `${label}-slot-restored`,
              await evaluate(page, probeShortRowParity, options),
            );
          }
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
    console.error(`search-wrap-smoke: ${error.stack ?? error}`);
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
    name: "search-wrap-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "search-wrap-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
