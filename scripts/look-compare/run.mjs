#!/usr/bin/env node
/**
 * Holds two builds of the web client against each other, element by element,
 * and says every difference in what they draw (T-1077).
 *
 *   node scripts/look-compare/run.mjs --before <dist> --after <dist>
 *
 * Each `dist` is a finished `vite build` (`pnpm --filter @todou/web exec vite
 * build --outDir <dir> --emptyOutDir`); the one after has to be of this tree,
 * whose `src/css` it is checked against. Both are served by this tree's server
 * on copies of one seeded database, and every page of `units/*.mjs` is opened
 * in both at once, in four environments.
 *
 * What is compared, for every element of a page and its `::before` and
 * `::after`, `::placeholder` and `::marker`:
 *   - every computed property the browser lists, and the custom properties
 *     that `src` sets;
 *   - its place and size, to a quarter of a pixel, its words and labels;
 *   - all of it again with the pointer on it, focused by the keyboard and
 *     held, on the part, in it and around it: for every kind of part `src/css`
 *     has a class for, and of element whose class list is not the same in both
 *     builds. Two are of one kind when no rule could tell them apart by a name
 *     or an attribute, in either build, on them, in them or on what they are in;
 *   - the first and the last frame of its animations, in one environment, as
 *     drawn for somebody who did not ask for less motion;
 *   - a picture of the window.
 * And, for every rule of `src/css`, whether it hit an element that was
 * compared. The colours of the theme are each a shade of their own meanwhile,
 * so that two that are one colour by default are not taken for each other.
 *
 * What it cannot see: widths, themes and states that no page is in; a state on
 * the second of two of a kind, where only its place among its siblings
 * (`:last-child`) tells it from the first; what a canvas, a frame, a shadow
 * tree or a drawing of more than sixty pieces shows, past the picture; scroll
 * positions other than the first; a view transition; print and forced colours;
 * and whether a rule that hit also won, unless a page shows what it wins over.
 * In a part that holds more than 400 elements a state is read on its children
 * and on the parts in it alone.
 *
 * A page that differs is opened twice more with the old build on both sides,
 * and what is left then twice more with both builds. What differs in the
 * first two, or in neither of the last two, is timing and is listed as such;
 * anything else fails the run.
 *
 * Exit: 0 nothing differs and every rule was hit; 1 something differs, a page
 * could not be compared, an act found nothing to act on, or a rule was missed;
 * 2 it could not run; 75 no turn or no memory came.
 *
 * To add data and pages, see README.md.
 */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { classesIn, partLayers } from "../../projects/web/test/look-css.ts";
import { startBrowser } from "../lib/browser-cdp.mjs";
import { stopProcessGroup } from "../lib/browser-stack.mjs";
import { comparePage } from "./lib/compare.mjs";
import { report } from "./lib/report.mjs";
import {
  attributeTests,
  FOCUSABLE,
  probesOf,
  readSheets,
  shorten,
  statefulParts,
} from "./lib/sheets.mjs";
import { Side } from "./lib/side.mjs";
import { startStack } from "./lib/stack.mjs";
import { NoRoom, takeTurn, waitForMemory } from "./lib/turn.mjs";
import { sheetsOf } from "./units.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SRC = join(ROOT, "projects/web/src");
const SCRATCH = join(ROOT, ".tmp/look-compare");

const ENVIRONMENTS = [
  { name: "mouse-1280-light", width: 1280, height: 900, motion: true },
  { name: "mouse-700-dark", width: 700, height: 900, dark: true },
  { name: "touch-390-dark", width: 390, height: 844, touch: true, dark: true },
  { name: "touch-820-light", width: 820, height: 1180, touch: true },
];

const HELP = `node scripts/look-compare/run.mjs --before <dist> (--after <dist> | --self)

  --unit <n>       only pages that show a part of unit n or an element whose
                   class list has changed, and only the unit's rules
  --sheet <name>   the same for one sheet of src/css, such as issue-row
  --pages <regex>  only pages whose name it matches; missed rules do not count
  --env <name>     only this environment, may be repeated; the same
                   (${ENVIRONMENTS.map((e) => e.name).join(", ")})
  --jobs <n>       browsers, 6 at most and 4 unless said
  --self           the old build against itself: what differs is timing
  --insert <file>  a stylesheet added to the build after: what a skin changes
  --wait <minutes> for a turn, 180 unless said; two runs go at once
  --list           names the pages and stops
`;

const say = (text) =>
  console.error(`${new Date().toTimeString().slice(0, 8)} ${text}`);

/** Custom properties that a class or a sheet of the app sets on an element. */
function variablesSet() {
  const found = new Set();
  for (const file of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!/\.(tsx?|css)$/.test(file)) continue;
    const text = readFileSync(join(SRC, file), "utf8");
    for (const m of text.matchAll(/[["'\s;{](--[a-z][\w-]*)["']?\s*:/g)) {
      found.add(m[1]);
    }
  }
  return [...found].filter((name) => !name.startsWith("--tw-"));
}

async function loadUnits() {
  const dir = join(import.meta.dirname, "units");
  const units = [];
  for (const file of readdirSync(dir).sort()) {
    const number = /^(\d\d)-.*\.mjs$/.exec(file)?.[1];
    if (number) units.push([Number(number), await import(join(dir, file))]);
  }
  return units;
}

/** Changes with anything a page of the run could show. */
function fingerprint(builds) {
  const hash = createHash("sha256");
  for (const build of builds) {
    // Its assets are named after what is in them.
    hash.update(readFileSync(join(build, "index.html")));
  }
  for (const dir of ["units", "lib"]) {
    for (const file of readdirSync(join(import.meta.dirname, dir)).sort()) {
      hash.update(readFileSync(join(import.meta.dirname, dir, file)));
    }
  }
  return hash.digest("hex");
}

/** Every stylesheet of a build, one after another. */
const stylesOf = (build) =>
  readdirSync(join(build, "assets"))
    .filter((file) => file.endsWith(".css"))
    .map((file) => readFileSync(join(build, "assets", file), "utf8"))
    .join("\n");

/**
 * Fails where the build after was not made from this tree's sheets, or weighs
 * their two sublayers the other way round.
 */
function checkBuild(build, classes, rules) {
  const css = stylesOf(build);
  const layers = partLayers(css);
  if (layers.join() !== "default,context") {
    throw new Error(
      `the build after names the sublayers of components in the order ${layers.join(", ")}: the look of a part by itself would win over the one it has in another`,
    );
  }
  const built = new Set(
    [...css.matchAll(/\.(todou-[\w-]+)/g)].map((m) => m[1]),
  );
  const own = new Set([...classes.values()].flatMap((names) => [...names]));
  const extra = [...built].filter((name) => !own.has(name));
  if (extra.length > 0) {
    throw new Error(
      `the build after draws ${extra.slice(0, 5).join(", ")}, which src/css has no rule for: build it again`,
    );
  }
  const drawn = new Set(rules.flatMap(({ selector }) => classesIn(selector)));
  const missing = [...own].filter(
    (name) => name.startsWith("todou-") && drawn.has(name) && !built.has(name),
  );
  if (missing.length > 0) {
    throw new Error(
      `the build after does not draw ${missing.slice(0, 5).join(", ")}: build it again`,
    );
  }
  const made = statSync(join(build, "index.html")).mtimeMs;
  for (const file of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (statSync(join(SRC, file)).mtimeMs > made) {
      say(`the build after is older than ${file}`);
      return;
    }
  }
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      before: { type: "string" },
      after: { type: "string" },
      unit: { type: "string" },
      sheet: { type: "string" },
      pages: { type: "string" },
      env: { type: "string", multiple: true },
      jobs: { type: "string", default: "4" },
      self: { type: "boolean", default: false },
      insert: { type: "string" },
      wait: { type: "string", default: "180" },
      list: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  // The pages are named after what the server was seeded with, whatever the
  // builds are, and one is enough to serve it.
  if (args.list) args.self = true;
  if (!args.before || (!args.after && !args.self)) {
    console.error(HELP);
    return 2;
  }
  const jobs = Math.min(6, Math.max(1, Number(args.jobs)));
  const environments = ENVIRONMENTS.filter(
    (e) => args.env === undefined || args.env.includes(e.name),
  );
  if (environments.length !== (args.env?.length ?? ENVIRONMENTS.length)) {
    console.error(`no environment called ${args.env}\n${HELP}`);
    return 2;
  }
  const units = await loadUnits();
  const { rules, classes } = await readSheets(ROOT);
  if (args.after && !args.self) checkBuild(args.after, classes, rules);

  const sources = readdirSync(SRC, {
    recursive: true,
    encoding: "utf8",
  }).filter((file) => /\.tsx?$/.test(file));
  const claimed = Object.fromEntries(units.map(([n, u]) => [n, u.sheets]));
  const mine = args.sheet
    ? new Set([`${args.sheet.replace(/\.css$/, "")}.css`])
    : args.unit
      ? sheetsOf(Number(args.unit), sources, claimed[args.unit])
      : new Set(classes.keys());
  const asked = new Set(
    [...classes].flatMap(([sheet, names]) =>
      mine.has(sheet) ? [...names] : [],
    ),
  );
  if (asked.size === 0) throw new Error("no sheet of src/css was asked for");

  const dir = join(SCRATCH, `run-${process.pid}`);
  const turn = await takeTurn({
    root: ROOT,
    dir,
    minutes: Number(args.wait),
    say,
  });
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ]) {
    process.once(signal, () => {
      turn.end().then(() => process.exit(code));
    });
  }
  try {
    mkdirSync(dir, { recursive: true });
    for (const file of readdirSync(SCRATCH)) {
      if (file.endsWith(".png")) rmSync(join(SCRATCH, file));
    }
    await waitForMemory(say);
    return await compareAll({
      args,
      jobs,
      environments,
      units,
      rules,
      classes,
      mine,
      asked,
      dir,
      turn,
    });
  } finally {
    await turn.end();
  }
}

async function compareAll(run) {
  const { args, jobs, environments, units, rules, classes, mine, asked } = run;
  const { dir, turn } = run;
  const started = Date.now();
  const { seeded, served } = await startStack({
    root: ROOT,
    dir,
    units,
    adopt: turn.adopt,
    builds: {
      before: resolve(args.before),
      ...(args.self ? {} : { after: resolve(args.after) }),
    },
  });
  served.after ??= served.before;
  say(`seeded and served in ${((Date.now() - started) / 1000).toFixed(0)} s`);

  const names = args.pages ? new RegExp(args.pages) : null;
  const pages = units
    .flatMap(([, unit]) => unit.pages?.(seeded) ?? [])
    .filter(({ name }) => names === null || names.test(name));
  const twice = pages.filter(
    (p, i) => pages.findIndex((q) => q.name === p.name) !== i,
  );
  if (twice.length > 0)
    throw new Error(`two pages are called ${twice[0].name}`);
  if (args.list) {
    for (const { name, path } of pages) console.log(name.padEnd(28), path);
    return 0;
  }

  const extra = args.insert
    ? shorten(readFileSync(args.insert, "utf8"), served.after.shortNames)
    : null;
  const tests = attributeTests(
    [args.before, ...(args.self ? [] : [args.after])]
      .map(stylesOf)
      .concat(extra ?? "")
      .join("\n"),
  );
  for (const [name, build] of Object.entries(served)) {
    const parts = Object.fromEntries(
      Object.entries(build.shortNames).map(([long, short]) => [short, long]),
    );
    build.config = {
      // Hours after the seeding and far from the turn of one, so that no
      // "3 hours ago" goes over to 4 between the two sides.
      now: started + 3.5 * 3_600_000,
      parts,
      placeholders: ["orz-skeleton", "orz-delayed-skeleton"]
        .map((part) => `.${build.shortNames[part]}`)
        .join(),
      variables: variablesSet(),
      watched: [...new Set([...classes.values()].flatMap((c) => [...c]))],
      pseudos: rules.flatMap(({ selector }) => {
        const m =
          /^(.*[^:])(::(?!before|after|placeholder|marker)[\w-]+)$/.exec(
            selector,
          );
        return m ? [{ selector: m[1], name: m[2] }] : [];
      }),
      stateful: statefulParts(rules, build.shortNames),
      asked: tests,
      focusable: FOCUSABLE,
      most: 400,
    };
    build.name = name;
  }
  served.control = { ...served.before, name: "control" };

  // A page that shows none of the asked parts in either build is not compared,
  // unless an element on it has other classes than it had: that may be a part
  // whose class got lost. Which those are is remembered for as long as the
  // builds and the data are the same.
  const memory = join(SCRATCH, "pages.json");
  const about = fingerprint([
    args.before,
    args.self ? args.before : args.after,
  ]);
  let known = {};
  try {
    const kept = JSON.parse(readFileSync(memory, "utf8"));
    if (kept.about === about) known = kept.pages;
  } catch {}
  const partial =
    asked.size < [...classes.values()].reduce((n, c) => n + c.size, 0);
  const shows = ({ classes: found, changed }) =>
    !partial || changed || found.some((name) => asked.has(name));

  const queue = environments.flatMap((environment) =>
    pages
      .filter(({ env }) => env === undefined || env.includes(environment.name))
      .filter(({ name }) => {
        const before = known[`${name} ${environment.name}`];
        return before === undefined || shows(before);
      })
      .map((spec) => ({ environment, spec })),
  );
  say(`${queue.length} pages to go, ${jobs} browsers`);

  const seen = new Map(environments.map((e) => [e.name, new Set()]));
  const probes = probesOf(rules, served.after.shortNames);
  const hits = new Set();
  const results = [];
  let done = 0;

  const work = async (slot, { environment, spec }) => {
    const sides = await slot.sides(environment);
    const options = { environment, seen: seen.get(environment.name) };
    const at = Date.now();
    let result;
    for (let tries = 0; tries < 2; tries++) {
      result = await comparePage([sides.before, sides.after], spec, {
        ...options,
        // A page tried again starts over with its parts.
        seen: tries ? new Set() : options.seen,
        wants: shows,
        probes,
        hits,
        insert: extra,
      });
      if (!result.failed) break;
    }
    Object.assign(result, {
      name: spec.name,
      environment: environment.name,
      ms: Date.now() - at,
    });
    if (result.shown) known[`${spec.name} ${environment.name}`] = result.shown;
    if (differs(result)) {
      await explain(result, sides, spec, environment, { insert: extra });
    }
    delete result.shots;
    delete result.forced;
    results.push(result);
    done++;
    say(
      `${String(done).padStart(3)}/${queue.length} ${environment.name} ${spec.name}: ${
        result.failed ??
        (result.skipped
          ? "shows none of the parts"
          : `${result.elements} elements, ${result.parts} parts, ${result.real ? "DIFFERS" : result.timing ? "timing" : "same"}`)
      } (${(result.ms / 1000).toFixed(1)} s)`,
    );
  };

  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async (_, i) => {
      const slot = new Slot(i, run, served);
      try {
        for (;;) {
          // The next page for the kind of pointer this browser has, or for
          // the other kind once those are gone.
          const free = queue.filter((job) => !job.taken);
          const job = free.find(slot.fits) ?? free[0];
          if (job === undefined) break;
          job.taken = true;
          await work(slot, job);
        }
      } finally {
        await slot.close();
      }
    }),
  );

  writeFileSync(memory, JSON.stringify({ about, pages: known }));
  const whole = names === null && args.env === undefined && !args.self;
  const coverage = args.self
    ? null
    : coverageOf({ rules, hits, mine, units, judged: whole });
  const words = report({
    results,
    environments,
    coverage,
    minutes: (Date.now() - started) / 60_000,
    title: `look-compare${args.unit ? ` --unit ${args.unit}` : ""}${args.sheet ? ` --sheet ${args.sheet}` : ""}${args.self ? " --self" : ""}`,
  });
  writeFileSync(join(SCRATCH, "report.txt"), `${words}\n`);
  writeFileSync(
    join(SCRATCH, "report.json"),
    JSON.stringify(results.map(({ shown: _, ...r }) => r)),
  );
  console.log(words);
  const bad =
    results.some((r) => r.failed || r.real) ||
    (coverage?.judged && coverage.missed.length + coverage.stale.length > 0);
  return bad ? 1 : 0;
}

const differs = (r) =>
  !r.failed &&
  !r.skipped &&
  (r.found.length > 0 ||
    r.shape.gone.length + r.shape.added.length > 0 ||
    r.pixels > 0);

/** What a page differs in besides its styles. */
const notesOf = (r) => [
  ...(r.shape.gone.length > 0
    ? [`${r.shape.gone.length} elements gone, ${r.shape.gone[0]}`]
    : []),
  ...(r.shape.added.length > 0
    ? [`${r.shape.added.length} elements more, ${r.shape.added[0]}`]
    : []),
  ...(r.more > 0 ? [`${r.more} elements more than are listed`] : []),
  ...(r.pixels > 0 ? ["the picture"] : []),
];

/**
 * Splits what a page differs in into timing and the rest: what the old build
 * also differs from itself in, and what is gone when both are opened again.
 * The second is for what only the first opening of a page in a tab does, such
 * as measuring a line before its font has come: the control never shows it,
 * having one tab that has been there before.
 */
async function explain(result, sides, spec, environment, options) {
  const place = (d) => [d.state, d.path, d.property].join("\n");
  const kind = (note) => note.replace(/, .*/, "").replace(/\d+/g, "");
  const again = (pair, more) =>
    comparePage(pair, spec, {
      environment,
      seen: new Set(),
      given: result.forced,
      ...more,
    });
  const ownDoing = new Set();
  const notes = new Set();
  for (let i = 0; i < 2; i++) {
    const control = await again([sides.before, sides.control]);
    if (control.failed) continue;
    for (const d of control.found) ownDoing.add(place(d));
    for (const note of notesOf(control)) notes.add(note);
  }
  let mine = result.found.filter((d) => !ownDoing.has(place(d)));
  let left = notesOf(result).filter((note) => !notes.has(note));
  if (mine.length + left.length > 0) {
    const stays = new Set();
    let opened = 0;
    for (let i = 0; i < 2; i++) {
      const next = await again([sides.before, sides.after], options);
      if (next.failed) continue;
      opened++;
      for (const d of next.found) stays.add(place(d));
      for (const note of notesOf(next)) stays.add(kind(note));
    }
    if (opened === 2) {
      mine = mine.filter((d) => stays.has(place(d)));
      left = left.filter((note) => stays.has(kind(note)));
    }
  }
  const base = join(SCRATCH, `${spec.name}-${environment.name}`);
  if (mine.length > 0 || left.length > 0) {
    result.real = { found: mine, notes: left };
    result.shots.forEach((shot, i) => {
      writeFileSync(
        `${base}-${["before", "after"][i]}.png`,
        Buffer.from(shot, "base64"),
      );
    });
  } else {
    result.timing = {
      found: result.found,
      notes: notesOf(result),
    };
  }
}

/** Which rules nothing was hit by, and which of those a test answers for. */
function coverageOf({ rules, hits, mine, units, judged }) {
  const asked = rules
    .map((rule, i) => ({ ...rule, hit: hits.has(i) }))
    .filter(({ sheet }) => mine.has(sheet))
    // No page here is in forced colours: `forced-colors.guard.test.ts` holds
    // those, for all of the sheets at once.
    .filter(
      ({ conditions }) =>
        !conditions.some(({ query }) => /forced-colors/.test(query)),
    );
  const tests = new Map(
    units.flatMap(([, unit]) =>
      (unit.tested ?? []).map(({ rule, test }) => {
        const text = readFileSync(
          join(ROOT, "projects/web/test", test),
          "utf8",
        );
        if (!text.includes("todouLook")) {
          throw new Error(
            `${test} is named for ${rule} and never asks todouLook`,
          );
        }
        return [rule, test];
      }),
    ),
  );
  const known = new Set(rules.map(({ key }) => key));
  return {
    judged,
    total: asked.length,
    hit: asked.filter((r) => r.hit).length,
    missed: asked.filter((r) => !r.hit && !tests.has(r.key)),
    tested: asked
      .filter((r) => !r.hit && tests.has(r.key))
      .map((r) => ({ ...r, test: tests.get(r.key) })),
    stale: judged
      ? [
          ...asked.filter((r) => r.hit && tests.has(r.key)).map((r) => r.key),
          ...[...tests.keys()].filter((key) => !known.has(key)),
        ]
      : [],
  };
}

/** One of the browsers, started again when it needs the other pointer. */
class Slot {
  #browser = null;
  #touch = null;
  #open = null;

  constructor(number, { dir, turn }, served) {
    this.dir = join(dir, `browser-${number}`);
    this.turn = turn;
    this.served = served;
  }

  static #last = Promise.resolve();
  /** One browser at a time, so that each sees the memory the last one took. */
  static #afterTheOthers(options) {
    const started = Slot.#last.then(async () => {
      await waitForMemory(say);
      return await startBrowser(options);
    });
    Slot.#last = started.catch(() => {});
    return started;
  }

  fits = ({ environment }) =>
    this.#touch === null || this.#touch === (environment.touch ?? false);

  /** The tabs of an environment: before, after, and one more of before. */
  async sides(environment) {
    if (this.#open?.name === environment.name) return this.#open.sides;
    const touch = environment.touch ?? false;
    if (this.#touch !== touch) {
      await this.close();
      mkdirSync(this.dir, { recursive: true });
      // Headless Chromium has neither a mouse nor a finger unless told.
      const pointer = touch
        ? "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"
        : "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";
      this.#browser = await Slot.#afterTheOthers({
        dir: this.dir,
        args: [
          `--blink-settings=${pointer}`,
          "--lang=en-US",
          // Pages gone by, six to a tab, are most of what a browser holds.
          "--disable-features=BackForwardCache",
          "--disable-renderer-backgrounding",
          "--disable-background-timer-throttling",
          "--disable-backgrounding-occluded-windows",
          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        ],
        registerChild: (child) => {
          this.turn.adopt(child);
          return () => stopProcessGroup(child);
        },
      });
      this.#touch = touch;
    }
    const sides = {};
    for (const name of ["before", "after", "control"]) {
      await this.#open?.sides[name].page.context.close();
      sides[name] = await Side.open(
        this.#browser,
        this.served[name],
        environment,
      );
    }
    this.#open = { name: environment.name, sides };
    return sides;
  }

  async close() {
    const browser = this.#browser;
    this.#browser = null;
    this.#open = null;
    if (browser === null) return;
    await browser.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof NoRoom ? error.message : error);
    process.exit(error instanceof NoRoom ? 75 : 2);
  },
);
