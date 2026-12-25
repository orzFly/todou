#!/usr/bin/env node
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assess, installRoles, measureRoles } from "./browser/diff-colors.mjs";
import { FAULTS, injectFault } from "./browser/diff-colors-faults.mjs";
import {
  openDiffPage,
  seedDiffFixture,
} from "./browser/diff-colors-fixture.mjs";
import { loadThemes, staticPreRule } from "./browser/diff-colors-theme.mjs";
import { startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACES = ["rendered", "issue"];
const options = {
  selfTest: false,
  faultsOnly: false,
  faults: null,
  themes: null,
  surfaces: null,
  probe: false,
  limit: null,
  offset: 0,
  workers: 1,
};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--self-test") options.selfTest = true;
  else if (arg === "--faults-only") options.faultsOnly = true;
  else if (arg === "--faults")
    options.faults = (process.argv[++i] ?? "").split(",");
  else if (arg === "--themes") options.themes = process.argv[++i].split(",");
  else if (arg === "--surfaces")
    options.surfaces = process.argv[++i].split(",");
  else if (arg === "--probe") options.probe = true;
  else if (arg === "--limit") options.limit = Number(process.argv[++i]);
  else if (arg === "--offset") options.offset = Number(process.argv[++i]);
  else if (arg === "--workers") options.workers = Number(process.argv[++i]);
  else if (arg === "--help") {
    console.log(
      `node scripts/diff-colors-smoke.mjs [--self-test [--faults-only [--faults ID,...]]] [--workers N (1-3, default 1)]\nDevelopment only: --themes ID[/light|/dark],... --surfaces ${SURFACES.join(",")} --probe --limit N --offset N`,
    );
    process.exit(0);
  } else throw new Error(`unknown argument ${arg}`);
}
if (
  options.limit !== null &&
  (!Number.isSafeInteger(options.limit) || options.limit < 1 || !options.probe)
)
  throw new Error("--limit requires --probe and a positive integer");
if (
  !Number.isSafeInteger(options.offset) ||
  options.offset < 0 ||
  (options.offset && !options.probe)
)
  throw new Error("--offset requires --probe and a nonnegative integer");
if (
  !Number.isSafeInteger(options.workers) ||
  options.workers < 1 ||
  options.workers > 3
)
  throw new Error("--workers requires an integer from 1 to 3");
if (options.faultsOnly && !options.selfTest)
  throw new Error("--faults-only requires --self-test");
if (options.faults && !options.faultsOnly)
  throw new Error("--faults requires --faults-only");
if (
  options.faultsOnly &&
  (options.probe ||
    options.themes ||
    options.surfaces ||
    options.limit !== null ||
    options.offset)
)
  throw new Error("--faults-only cannot be combined with matrix/probe filters");
if (
  options.faults &&
  (new Set(options.faults).size !== options.faults.length ||
    options.faults.some((id) => !FAULTS.some((fault) => fault.id === id)))
)
  throw new Error("--faults requires unique known fault IDs");
if (options.surfaces?.some((surface) => !SURFACES.includes(surface)))
  throw new Error("unknown surface selection");
const selectedFaults = FAULTS.filter(
  (fault) => !options.faults || options.faults.includes(fault.id),
);
const registry = await loadThemes(ROOT);
if (
  registry.length < 4 ||
  new Set(registry.map((t) => t.label)).size !== registry.length
)
  throw new Error("could not read the theme list from @orz/themes");
const selects = (theme, name) => name === theme.value || name === theme.label;
const themes = registry.filter(
  (t) => !options.themes || options.themes.some((name) => selects(t, name)),
);
if (
  !themes.length ||
  options.themes?.some((name) => !registry.some((t) => selects(t, name)))
)
  throw new Error("unknown theme selection");
const themeOf = (value, kind) =>
  registry.find((t) => t.value === value && t.kind === kind);
for (const fault of selectedFaults)
  for (const { theme, kind } of [fault, fault.lightControl ?? fault])
    if (!themeOf(theme, kind))
      throw new Error(`fault ${fault.id} names an unknown theme ${theme}`);
// Every page samples a role no other page does: the spec decorations on the
// rendered page, the timeline and sidebar on the issue page.
const matrix = [];
for (const theme of themes)
  for (const width of [1280, 390])
    for (const surface of ["rendered", "issue"])
      matrix.push({ theme: theme.value, kind: theme.kind, width, surface });
let stack;
let fatal = false;
const report = {
  themes: themes.map((t) => t.label),
  workers: options.workers,
  phase: options.faultsOnly
    ? "faults-only"
    : options.probe
      ? "probe"
      : options.selfTest
        ? "self-test"
        : "matrix",
  selectedFaults: options.selfTest
    ? selectedFaults.map((fault) => fault.id)
    : [],
  completeMatrix:
    !options.faultsOnly &&
    !options.themes &&
    !options.surfaces &&
    !options.limit &&
    !options.offset,
  pages: [],
  failures: [],
  faults: [],
  staticOnly: ["pre.spec-del-structure: deletion 12% + muted"],
};
const measurements = [];

// A worker owns its Chrome process/profile. Only its queue opens pages,
// sequentially; separate workers never share a CDP target.
const createWorker = async (stack, fixture, index) => {
  const dir = join(stack.dir, `worker-${index + 1}`);
  mkdirSync(dir, { recursive: true });
  let browser;
  try {
    browser = await startBrowser({
      dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      // Headless Chromium has no pointer that hovers, so without these the
      // hover state is measured with every `hover:` utility switched off.
      args: [
        "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
      ],
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  const run = async (config, fault = null) => {
    const page = await openDiffPage(browser, stack.webUrl, fixture, config);
    try {
      await installRoles(
        page,
        config,
        themeOf(config.theme, config.kind).bases,
      );
      const injection = fault ? await injectFault(page, fault) : null;
      const rows = [];
      for (const state of ["normal", "hover"])
        rows.push(...(await measureRoles(page, config, state)));
      const failures = assess(rows);
      failures.push(
        ...page.fixtureErrors.map((reason) => ({
          ...config,
          classification: "fixture",
          reason,
        })),
      );
      return { rows, injection, failures };
    } finally {
      await page.close();
    }
  };
  return {
    run,
    close: async () => {
      try {
        await browser.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
};

const workers = [];
let activeQueues = Promise.resolve([]);
let workersStopping = false;
const runWorkerQueue = async (entries, task) => {
  if (workersStopping) throw new Error("browser workers are stopping");
  let next = 0;
  let failed = false;
  // Stop assigning work on rejection, but join every active task before the
  // caller can reach stack cleanup. Results are stored by input index.
  activeQueues = Promise.allSettled(
    workers.map(async (worker) => {
      while (!failed && !workersStopping && next < entries.length) {
        const index = next++;
        try {
          await task(worker, entries[index], index);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const settled = await activeQueues;
  const errors = settled
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  if (errors.length)
    throw new AggregateError(errors, "browser worker queue failed");
  if (workersStopping)
    throw new Error("browser workers stopped before the queue completed");
};

try {
  if (
    !options.probe &&
    !staticPreRule(
      readFileSync(
        join(ROOT, "projects/web/src/css/spec-document.css"),
        "utf8",
      ),
    )
  )
    throw new Error("static-only pre.spec-del-structure recipe mismatch");
  stack = await createBrowserStack({ root: ROOT, prefix: "diff-colors-" });
  const fixture = await seedDiffFixture(stack.serverPort);
  // This single lifecycle finalizer also handles signals during startup or a
  // queue: drain first, then close every browser, even if one close rejects.
  stack.addCleanup(async () => {
    workersStopping = true;
    await activeQueues;
    const closed = await Promise.allSettled(
      workers.map((worker) => worker.close()),
    );
    const errors = closed
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (errors.length)
      throw new AggregateError(errors, "browser worker cleanup failed");
  });
  activeQueues = Promise.allSettled(
    Array.from({ length: options.workers }, async (_, index) => {
      workers[index] = await createWorker(stack, fixture, index);
    }),
  );
  const started = await activeQueues;
  const startupErrors = started
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  if (startupErrors.length)
    throw new AggregateError(startupErrors, "browser worker startup failed");
  if (workersStopping)
    throw new Error("browser workers stopped during startup");
  console.log(`WORKERS ${options.workers}`);
  const selectedMatrix = (options.faultsOnly ? [] : matrix)
    .filter((c) => !options.surfaces || options.surfaces.includes(c.surface))
    .slice(options.offset, options.offset + (options.limit ?? matrix.length));
  if (!options.faultsOnly && !selectedMatrix.length)
    throw new Error("probe filters selected no pages");
  const pageResults = new Array(selectedMatrix.length);
  try {
    await runWorkerQueue(selectedMatrix, async (worker, config, index) => {
      const key = [
        config.theme,
        config.kind,
        config.width,
        config.surface,
      ].join("/");
      console.log(`MEASURE ${key}`);
      const result = await worker.run(config);
      pageResults[index] = result;
      console.log(
        `RESULT ${key} samples=${result.rows.length} color=${result.failures.filter((f) => f.classification === "color").length} line=${result.failures.filter((f) => f.classification === "line").length} contrast=${result.failures.filter((f) => f.classification === "contrast").length} fixture=${result.failures.filter((f) => f.classification === "fixture").length}`,
      );
      if (options.probe)
        console.log(JSON.stringify(result.failures.slice(0, 30)));
    });
  } finally {
    // Only the parent aggregates evidence, in the original matrix order.
    for (const [index, result] of pageResults.entries()) {
      if (!result) continue;
      measurements.push(...result.rows);
      report.pages.push({
        ...selectedMatrix[index],
        samples: result.rows.length,
        failures: result.failures.length,
      });
      report.failures.push(...result.failures);
    }
  }
  if (options.selfTest) {
    const faultResults = new Array(selectedFaults.length);
    await runWorkerQueue(selectedFaults, async (worker, fault, index) => {
      const { run } = worker;
      try {
        const config = {
          theme: fault.theme,
          kind: fault.kind,
          width: fault.width ?? 1280,
          surface: fault.surface,
        };
        const clean = await run(config);
        const injected = await run(config, fault);
        const fresh = await run(config);
        const match = injected.failures.filter(
          (f) =>
            ["color", "line"].includes(f.classification) &&
            f.role === fault.role &&
            f.property === fault.property,
        );
        const invalid = injected.failures.filter(
          (f) => !["color", "line", "contrast"].includes(f.classification),
        );
        let lightControl = null;
        if (fault.lightControl) {
          const control = fault.lightControl;
          const lightConfig = {
            ...config,
            theme: control.theme,
            kind: control.kind,
            width: control.width,
            surface: control.surface,
          };
          const lightClean = await run(lightConfig);
          const lightInjected = await run(lightConfig, {
            ...control,
            id: `${fault.id}-light-control`,
          });
          const lightFresh = await run(lightConfig);
          lightControl = {
            clean: lightClean.failures.length,
            injected: lightInjected.failures.length,
            fresh: lightFresh.failures.length,
            evidence: lightInjected.injection,
          };
        }
        const pass =
          clean.failures.length === 0 &&
          fresh.failures.length === 0 &&
          invalid.length === 0 &&
          match.length > 0 &&
          (!lightControl ||
            (lightControl.clean === 0 &&
              lightControl.injected === 0 &&
              lightControl.fresh === 0));
        faultResults[index] = {
          id: fault.id,
          pass,
          clean: clean.failures.length,
          matched: match.length,
          invalid: invalid.length,
          fresh: fresh.failures.length,
          evidence: injected.injection,
          lightControl,
        };
        console.log(
          `FAULT ${fault.id}: ${pass ? "clean GREEN / fault RED / fresh GREEN" : "NOT PROVEN"}`,
        );
      } catch (error) {
        faultResults[index] = {
          id: fault.id,
          pass: false,
          classification: "fault-unproven",
          error: String(error),
        };
        console.error(`FAULT ${fault.id}: NOT PROVEN (${error})`);
      }
    });
    report.faults.push(...faultResults);
    if (report.faults.some((fault) => !fault.pass)) fatal = true;
  }
  if (report.failures.length) fatal = true;
} catch (error) {
  fatal = true;
  report.error = error.stack ?? String(error);
  console.error(report.error);
} finally {
  try {
    mkdirSync(resolve(ROOT, ".tmp/t439"), { recursive: true });
    report.summary = {
      pages: report.pages.length,
      samples: measurements.length,
      selectedSamples: measurements.filter((row) => row.selected).length,
      failures: report.failures.length,
      byKind: Object.fromEntries(
        [...new Set(report.failures.map((f) => f.classification))].map(
          (kind) => [
            kind,
            report.failures.filter((f) => f.classification === kind).length,
          ],
        ),
      ),
      faults: report.faults.length,
      provenFaults: report.faults.filter((fault) => fault.pass).length,
    };
    console.log(
      `SUMMARY ${JSON.stringify(report.summary)}; phase=${report.phase}; completeMatrix=${report.completeMatrix}; workers=${report.workers}`,
    );
    const reportFile = resolve(
      ROOT,
      ".tmp/t439",
      options.faultsOnly
        ? "diff-colors-faults-only-report.json"
        : options.selfTest
          ? "diff-colors-self-test-report.json"
          : "diff-colors-report.json",
    );
    writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`REPORT ${reportFile}`);
  } finally {
    await stack?.cleanup();
  }
}
process.exitCode = fatal ? (report.error ? 2 : 1) : 0;
