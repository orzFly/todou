/**
 * Every page state look-compare knows, opened in one theme: a picture of each,
 * sheets of them to look over, and the words on them that are hard to read.
 *
 * For a theme that brings a skin of its own (T-1075), which nothing can be
 * held against: what is left in the default look, or drawn over something,
 * has to be seen.
 *
 * Exits with 1 where a page failed, has a word under 4.5:1, or has a field a
 * finger writes in with words under 16px.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { faintWords } from "./lib/faint.mjs";
import { ENVIRONMENTS, loadUnits, pagesOf } from "./lib/pages.mjs";
import { PageFailed } from "./lib/side.mjs";
import { Slot } from "./lib/slot.mjs";
import { smallFields } from "./lib/small-fields.mjs";
import { startStack } from "./lib/stack.mjs";
import { NoRoom, takeTurn, waitForMemory } from "./lib/turn.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const HELP = `node scripts/look-compare/theme.mjs --build <dist> --theme <id>

  --pages <regex>  only pages whose name it matches
  --env <name>     only this environment, may be repeated
                   (${ENVIRONMENTS.map((e) => e.name).join(", ")})
  --out <dir>      for the pictures, .tmp/look-theme unless said
  --jobs <n>       browsers, 6 at most and 4 unless said
  --wait <minutes> for a turn, 180 unless said
`;
/** Pictures on a sheet, side by side and in all, and how wide each is. */
const SHEET = { across: 4, most: 12, width: 480 };

const say = (text) =>
  console.error(`${new Date().toTimeString().slice(0, 8)} ${text}`);

const { values: args } = parseArgs({
  options: {
    build: { type: "string" },
    theme: { type: "string" },
    pages: { type: "string" },
    env: { type: "string", multiple: true },
    out: { type: "string", default: join(ROOT, ".tmp/look-theme") },
    jobs: { type: "string", default: "4" },
    wait: { type: "string", default: "180" },
    help: { type: "boolean", default: false },
  },
});

async function main() {
  if (args.help || !args.build || !args.theme) {
    console[args.help ? "log" : "error"](HELP);
    return args.help ? 0 : 2;
  }
  const environments = ENVIRONMENTS.filter(
    ({ name }) => args.env === undefined || args.env.includes(name),
  );
  if (environments.length !== (args.env?.length ?? ENVIRONMENTS.length)) {
    console.error(`no environment called ${args.env}\n${HELP}`);
    return 2;
  }
  const out = resolve(args.out);
  const dir = join(ROOT, `.tmp/look-theme-${process.pid}`);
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
    process.once(signal, () => turn.end().then(() => process.exit(code)));
  }
  try {
    mkdirSync(dir, { recursive: true });
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    await waitForMemory(say);
    return await lookAtAll({ environments, dir, turn, out });
  } finally {
    await turn.end();
  }
}

async function lookAtAll({ environments, dir, turn, out }) {
  const units = await loadUnits();
  const started = Date.now();
  const { seeded, served } = await startStack({
    root: ROOT,
    dir,
    units,
    adopt: turn.adopt,
    builds: { theme: resolve(args.build) },
  });
  const { shortNames } = served.theme;
  served.theme.config = {
    now: started + 3.5 * 3_600_000,
    parts: Object.fromEntries(
      Object.entries(shortNames).map(([long, short]) => [short, long]),
    ),
    placeholders: ["orz-skeleton", "orz-delayed-skeleton"]
      .map((part) => `.${shortNames[part]}`)
      .join(),
    variables: [],
    watched: [],
    pseudos: [],
    stateful: [],
    asked: {},
    focusable: "",
    most: 0,
  };
  const pages = pagesOf(
    units,
    seeded,
    args.pages ? new RegExp(args.pages) : null,
  );
  const queue = environments.flatMap((environment) =>
    pages
      .filter(({ env }) => env === undefined || env.includes(environment.name))
      .map((spec) => ({ environment, spec })),
  );
  const jobs = Math.min(6, Math.max(1, Number(args.jobs)), queue.length);
  say(`${queue.length} pages to go, ${jobs} browsers`);

  const choice = JSON.stringify({ theme: args.theme, mode: "system" });
  const results = [];
  const work = async (slot, { environment, spec }) => {
    const { theme: side } = await slot.sides(environment);
    const result = { page: spec.name, environment: environment.name };
    for (let tries = 0; tries < 2; tries++) {
      try {
        await side.visit({
          ...spec,
          storage: { ...spec.storage, "todou-theme": choice },
        });
        await side.call("noCaret");
        const file = join(out, `${spec.name}-${environment.name}.png`);
        writeFileSync(file, Buffer.from(await side.screenshot(), "base64"));
        Object.assign(result, {
          file,
          failed: undefined,
          faint: await faintWords(side),
          small: await smallFields(side),
        });
        break;
      } catch (error) {
        if (!(error instanceof PageFailed)) throw error;
        result.failed = error.message;
      }
    }
    results.push(result);
    say(
      `${String(results.length).padStart(3)}/${queue.length} ${environment.name} ${spec.name}: ${
        result.failed ??
        ([
          result.faint.length > 0 && `${result.faint.length} faint`,
          result.small.length > 0 && `${result.small.length} small fields`,
        ]
          .filter(Boolean)
          .join(", ") ||
          "fine")
      }`,
    );
  };
  const slots = Array.from(
    { length: jobs },
    (_, i) => new Slot(i, { dir, turn, say, served }),
  );
  try {
    await Promise.all(
      slots.map(async (slot) => {
        for (;;) {
          const free = queue.filter((job) => !job.taken);
          const job = free.find(slot.fits) ?? free[0];
          if (job === undefined) break;
          job.taken = true;
          await work(slot, job);
        }
      }),
    );
    for (const environment of environments) {
      await sheetsOf(slots[0], environment, pages, results, out);
    }
  } finally {
    await Promise.all(slots.map((slot) => slot.close()));
  }
  const words = report(results);
  writeFileSync(join(out, "report.txt"), `${words}\n`);
  console.log(words);
  return results.some((r) => r.failed || r.faint.length || r.small.length)
    ? 1
    : 0;
}

/** Lays an environment's pictures out by name, a dozen to a sheet. */
async function sheetsOf(slot, environment, pages, results, out) {
  const taken = pages.flatMap(({ name }) =>
    results.filter(
      (r) => r.file && r.page === name && r.environment === environment.name,
    ),
  );
  if (taken.length === 0) return;
  const { page } = (await slot.sides(environment)).theme;
  await page.navigate("about:blank");
  const { frameTree } = await page.send("Page.getFrameTree");
  for (let at = 0; at < taken.length; at += SHEET.most) {
    const pictures = taken.slice(at, at + SHEET.most).map(
      ({ file, page: name }) => `<figure><figcaption>${name}</figcaption>
        <img src="data:image/png;base64,${readFileSync(file, "base64")}"></figure>`,
    );
    await page.send("Page.setDocumentContent", {
      frameId: frameTree.frame.id,
      html: `<style>
        body { margin: 0; padding: 8px; background: #fff; font: 14px sans-serif;
          display: grid; grid-template-columns: repeat(${SHEET.across}, ${SHEET.width}px); gap: 8px; align-items: start; width: max-content }
        figure { margin: 0 } figcaption { padding: 2px 0 }
        img { display: block; width: 100%; max-height: 700px; object-fit: cover; object-position: top; outline: 1px solid #999 }
      </style>${pictures.join("")}`,
    });
    const { result } = await page.send("Runtime.evaluate", {
      expression: `Promise.all([...document.images].map((i) => i.decode())).then(() => {
        const { width, height } = document.body.getBoundingClientRect();
        return { width: Math.ceil(width), height: Math.ceil(height) };
      })`,
      awaitPromise: true,
      returnByValue: true,
    });
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, scale: 1, ...result.value },
    });
    const number = String(at / SHEET.most + 1).padStart(2, "0");
    writeFileSync(
      join(out, `sheet-${environment.name}-${number}.png`),
      Buffer.from(data, "base64"),
    );
  }
}

/**
 * The pages that failed, every part that is faint somewhere, and every field
 * too small for a finger.
 */
function report(results) {
  const failed = results.filter((r) => r.failed);
  const parts = new Map();
  for (const { page, environment, faint = [] } of results) {
    for (const word of faint) {
      const known = parts.get(word.part) ?? { ...word, pages: [] };
      // The page it is worst on comes first.
      if (word.ratio < known.ratio || known.pages.length === 0) {
        Object.assign(known, word);
        known.pages.unshift(`${page} (${environment})`);
      } else known.pages.push(`${page} (${environment})`);
      parts.set(word.part, known);
    }
  }
  const fields = new Map();
  for (const { page, environment, small = [] } of results) {
    for (const field of small) {
      const known = fields.get(field.part) ?? { ...field, pages: 0 };
      if (known.pages++ === 0) known.first = `${page} (${environment})`;
      fields.set(field.part, known);
    }
  }
  return [
    `${args.theme}: ${results.length} pages, ${failed.length} failed, ${parts.size} parts with a word under 4.5:1, ${fields.size} fields under 16px for a finger`,
    ...failed.map((r) => `  FAILED ${r.page} (${r.environment}): ${r.failed}`),
    ...[...parts.values()]
      .sort((a, b) => a.ratio - b.ratio)
      .map(
        ({ part, ratio, text, size, at, pages }) =>
          `  ${ratio.toFixed(2)} ${part} ${size} ${JSON.stringify(text)} on ${pages.length} pages, ${pages[0]} at ${at}`,
      ),
    ...[...fields.values()].map(
      ({ part, name, size, pages, first }) =>
        `  ${size}px ${part} ${JSON.stringify(name)} on ${pages} pages, ${first}`,
    ),
  ].join("\n");
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof NoRoom ? error.message : error);
    process.exit(error instanceof NoRoom ? 75 : 2);
  },
);
