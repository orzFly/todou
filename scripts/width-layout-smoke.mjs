#!/usr/bin/env node
/**
 * Manual 390px regression for the real issue description header.
 * Usage: node scripts/width-layout-smoke.mjs [--keep] [--help]
 * Requires the same installed dependencies/server build, Node 24+, flock and
 * CHROMIUM (default /usr/bin/chromium) as browser-layout-smoke.mjs.
 * Owns an isolated stack, API-seeded issue, browser context and cleanup.
 * Exit: 0 green/red/restored-green pass; 1 regression; 2 coverage/infra failure.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { probeIssueHeaderWidth } from "./browser/issue-header-width-probe.mjs";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `width-layout-smoke — real issue description header at 390px

Usage: node scripts/width-layout-smoke.mjs [--keep] [--help]

Creates an isolated API/Vite stack and an editable issue through the API.
Checks the plain header, then patches its body and checks the real (edited)
header. Every check writes the widest legal timestamp, chosen from measured
date/time fields in the loaded font, into the real <time>, and requires
documentElement.scrollWidth <= documentElement.clientWidth.
Then renames the author to the schema's longest legal display name and repeats,
where the chip must give its name up instead of leaving the row, and the
timestamp must take a row of its own instead of the chip's width. Each has a
required red: the chip's pre-fix shrink-0 box, and the line made unwrappable.
The restored page must then pass clean.

--keep  Retain isolated artifacts under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 layout/fault assertion, 2 infrastructure/coverage error.
`;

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
  await call("PATCH", "/me", { display_name: "Alice Neutral" });
  const slug = "width-smoke";
  await call("POST", "/projects", {
    slug,
    name: "Width smoke",
    description: "",
  });
  const path = `/projects/${slug}/issues`;
  const issue = await call("POST", path, {
    title: "Description width",
    body: "A short description for the width probe.",
  });
  if (!cookie.includes("="))
    throw new Error("seed did not receive an auth cookie");
  return {
    cookie,
    url: `${stack.webUrl}/projects/${slug}/issues/${issue.number}`,
    editBody: () =>
      call("PATCH", `${path}/${issue.number}`, {
        body: "An edited description for the width probe.",
      }),
    // Through the real endpoint, so the server's own validator is what decides
    // this name is legal rather than this file's opinion of the limit (T-486).
    renameAuthor: (display_name) => call("PATCH", "/me", { display_name }),
  };
}

/**
 * The widest name the schema admits: `user.ts` caps display_name at 200
 * characters, and a capital W is the widest glyph the loaded face has to place
 * 200 of. The reported case was 32 of them; the cap is what the acceptance
 * criterion asks for, and the two are the same shape one order apart.
 */
const LONGEST_LEGAL_NAME = "W".repeat(200);

async function openIssue(context, fixture, edited) {
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: { width: 390, height: 844, deviceScaleFactor: 1, mobile: true },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url: fixture.url,
    },
  });
  try {
    await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
    await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await page.navigate(fixture.url);
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const ready = await evaluate(
        page,
        (expectedEdited) => {
          const button = document.querySelector(
            '[aria-label="description actions"]',
          );
          const header = button?.parentElement?.parentElement;
          if (!header || !header.querySelector('[aria-label="edit body"]'))
            return false;
          // A descendant search, not the row's own children: T-487 moved the
          // edited marker into the baseline group one level in.
          const hasRevision = [...header.querySelectorAll("button")].some(
            (child) => child.textContent.trim() === "(edited)",
          );
          return (
            hasRevision === expectedEdited &&
            header.getBoundingClientRect().width > 0
          );
        },
        edited,
      );
      if (ready) return page;
      await sleep(100);
    }
    throw new Error(`real description header not ready (edited=${edited})`);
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
  // A red case says which failures it is a red *for*. Without that a case
  // passes on any geometry complaint, including one the fault it injected was
  // never supposed to cause — which is how a drill stops grading its own card.
  const record = (name, result, { requiredRed = null } = {}) => {
    const coverageErrors = [...result.coverageErrors];
    if (result.viewportWidth !== 390)
      coverageErrors.push("expected-390px-viewport");
    const failures = result.failures;
    const expectRed = requiredRed !== null;
    const pass =
      coverageErrors.length === 0 &&
      (expectRed
        ? requiredRed.every((failure) => failures.includes(failure))
        : failures.length === 0);
    const entry = {
      name,
      status: pass ? "pass" : "fail",
      expectRed,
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
      prefix: "width-layout-smoke-",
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
      const plain = await openIssue(context, fixture, false);
      try {
        record(
          "plain-green",
          await evaluate(plain, probeIssueHeaderWidth, {
            expectedEdited: false,
          }),
        );
      } finally {
        await plain.close();
      }
      await fixture.editBody();
      const edited = await openIssue(context, fixture, true);
      try {
        // Not `expectWrap`: the widest timestamp beside this author and
        // `(edited)` overshoots the line by under 2px, which a change in font
        // rendering can take away. The long name below is where wrapping is
        // certain enough to require.
        record(
          "edited-green",
          await evaluate(edited, probeIssueHeaderWidth, {
            expectedEdited: true,
          }),
        );
      } finally {
        await edited.close();
      }
      // T-486: the same header, with the pressure coming from the author's
      // name instead of the timestamp. A fresh page, because the chip renders
      // from the cached issue payload the first load fetched.
      //
      // `document-scroll-overflow` used to be tolerated here, because the
      // widest thing off a 390px viewport under this name was the shell
      // header's account button rather than anything this file grades. T-500
      // and T-501 took the last two of those away, so the page-wide number is
      // now this page's to assert like any other.
      await fixture.renameAuthor(LONGEST_LEGAL_NAME);
      const renamed = await openIssue(context, fixture, true);
      try {
        // A name this long fills the line by itself, so the time has to take
        // a row of its own (T-696); `expectWrap` refuses a pass in which it
        // never had to.
        const options = { expectedEdited: true, expectWrap: true };
        record(
          "long-name-green",
          await evaluate(renamed, probeIssueHeaderWidth, options),
        );
        record(
          "identity-shrink-0-red",
          await evaluate(renamed, probeIssueHeaderWidth, options, {
            identityShrink0: true,
          }),
          // Not `timestamp-disappeared`, which is the half of T-486's report
          // that T-487 has already carried off: the baseline group wraps now,
          // so an unshrinkable chip sends the timestamp to a second line at
          // full width instead of squeezing it to nothing. What is left of the
          // symptom, and what this grades, is the chip leaving its own row.
          { requiredRed: ["header-child-outside", "header-scroll-overflow"] },
        );
        record(
          "line-nowrap-red",
          await evaluate(renamed, probeIssueHeaderWidth, options, {
            lineNowrap: true,
          }),
          // Nothing leaves the header under this fault: the chip gives the
          // time its letters and every box stays inside. The only trace is the
          // clipped name sharing the time's row.
          { requiredRed: ["identity-squeezed-by-timestamp"] },
        );
        record(
          "long-name-restored-green",
          await evaluate(renamed, probeIssueHeaderWidth, options),
        );
      } finally {
        await renamed.close();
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
    console.error(`width-layout-smoke: ${error.stack ?? error}`);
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
    name: "width-layout-smoke",
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "width-layout-smoke-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
