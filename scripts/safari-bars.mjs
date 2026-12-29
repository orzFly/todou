#!/usr/bin/env node
/**
 * What colour Safari on an iPhone gives its status bar and its toolbar while
 * the dialogs, sheets, menus and toasts of todou are open (T-1274). The
 * `safari-bars` skill works that out, for any page; this serves a build on the
 * data of look-compare and hands the skill the pages to open.
 *
 *   git clone https://github.com/orzFly/skills .tmp/skills
 *   pnpm --filter @todou/web exec vite build --outDir "$PWD/.tmp/dist" --emptyOutDir
 *   node scripts/safari-bars.mjs --build .tmp/dist
 *
 * What comes after `--` goes to the skill's `bars.mjs`: `--shots <dir>`,
 * `--insert <file>`, `--why`. How to read its report, and what only a simulator
 * can say, is in the skill's SKILL.md.
 *
 * Exit: that of `bars.mjs`: 0 nothing to look at; 1 something; 2 it could not
 * run, or a page could not be opened.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { stopProcessGroup } from "./lib/browser-stack.mjs";
import { loadUnits, pagesOf } from "./look-compare/lib/pages.mjs";
import { shorten } from "./look-compare/lib/sheets.mjs";
import { startStack } from "./look-compare/lib/stack.mjs";

const HELP = `node scripts/safari-bars.mjs --build <dist> [options] [-- <options of bars.mjs>]

  --build <dir>     a finished vite build
  --pages <regex>   the states to open; without it one of each kind of overlay
  --all             every state look-compare has, some minutes a look
  --list            the names of the states, and nothing else
  --look <name>     light, dark or luna; again for each more (light and luna)
  --skill <dir>     where the skill is; else SAFARI_BARS, .tmp/skills, or
                    ~/.claude/skills
`;
const ROOT = resolve(import.meta.dirname, "..");
const PHONE = "touch-390-dark";
const LOOKS = {
  light: { theme: "default", mode: "light" },
  dark: { theme: "default", mode: "dark" },
  luna: { theme: "luna-desk", mode: "light" },
};

/** One of each thing that comes up to a bar. */
const SHORT = [
  "o-review", // a dialog
  "bars-dialog-twice",
  "o-details", // a sheet from below
  "u12-metadata", // a dialog over that sheet
  "o-assignees", // a menu over that sheet
  "o-theme", // a menu
  "bars-menu-twice",
  "bars-select",
  "u7-places", // sheets from the side: Projects,
  "u6-categories", // a project's settings,
  "u8-files", // the files of a spec
  "u9-comments", // a sheet with no scrim
  "bars-quote-bar", // a bar pinned to the foot
  "bars-spec-comment-bar",
  "bars-toast",
  "bars-leave-unsent",
];

/** Nothing a page writes reaches the database, which the others read too. */
const HOLD = (refused) => `{
  const real = window.fetch;
  window.fetch = (input, init) => {
    const { method, url } = new Request(input, init);
    const { pathname } = new URL(url);
    if (method === "GET" || pathname === "/api/batch") return real(input, init);
    return ${refused}
      ? Promise.resolve(Response.json({ error: { code: "internal", message: "It did not work" } }, { status: 500 }))
      : new Promise(() => {});
  };
}`;

/** The same overlay twice after one load, and what look-compare leaves out. */
function statesOf(pages) {
  const at = (name) => pages.find((page) => page.name === name).path;
  const card = at("card-questions");
  const theme = { click: /^theme$/i, among: "button" };
  const review = { click: /finish review/i };
  const select = (among) => ({
    what: "select a paragraph",
    js: `{
      const p = [...document.querySelectorAll(${JSON.stringify(among)})].find(
        (el) => el.textContent.trim().length > 20 && el.getBoundingClientRect().height > 0,
      );
      p.scrollIntoView({ block: "center" });
      getSelection().selectAllChildren(p);
    }`,
  });
  const unselect = {
    what: "let the selection go",
    js: "getSelection().removeAllRanges()",
  };
  const page = (name, path, acts, more) => ({ name, path, acts, ...more });
  return [
    // The skill has no files to give a page and no answers to change, but where
    // those are only more to see, and a finger hovers over nothing.
    ...pages.filter(
      ({ name, tall, wide, routes, acts = [] }) =>
        !tall &&
        !wide &&
        (!routes?.length || SHORT.includes(name)) &&
        !acts.some((act) => act.files) &&
        !(acts.length > 0 && acts.every((act) => act.hover)) &&
        // It is sent before the word comes that it cannot be, and here every
        // step is looked at for longer than that.
        name !== "u4-command-broken",
    ),
    page("bars-quote-bar", card, [select("article p, p")], { close: unselect }),
    page(
      "bars-spec-comment-bar",
      at("u9-counts"),
      [select("article p, main p")],
      {
        close: unselect,
      },
    ),
    page("bars-dialog-twice", at("o-review"), [
      review,
      { press: "Escape" },
      review,
    ]),
    page("bars-menu-twice", "/", [theme, { press: "Escape" }, theme]),
    page("bars-select", at("set-members"), [
      { click: "button[role=combobox]:not([disabled])" },
    ]),
    page(
      "bars-toast",
      // A short one: over a comment box at the window's foot a toast comes in
      // above the edge.
      at("u12-metadata-none"),
      [
        {
          click: /^(todo|backlog|next|in progress|ready to ship|shipped)$/i,
        },
        {
          click: /^done$/i,
          among:
            "[role=menuitem],[role=menuitemradio],[role=option],[role=menuitemcheckbox]",
        },
      ],
      { refused: true },
    ),
    page("bars-leave-unsent", `${card.replace(/\/\d+$/, "")}/new`, [
      { click: "#new-issue-title" },
      { type: "Dig" },
      { click: /^list$/i },
    ]),
  ];
}

const own = process.argv.slice(2);
const cut = own.indexOf("--");
const rest = cut === -1 ? [] : own.splice(cut).slice(1);
const { values: args } = parseArgs({
  args: own,
  options: {
    build: { type: "string" },
    pages: { type: "string" },
    all: { type: "boolean", default: false },
    list: { type: "boolean", default: false },
    look: { type: "string", multiple: true, default: ["light", "luna"] },
    skill: { type: "string" },
    help: { type: "boolean", default: false },
  },
});
if (args.help || args.build === undefined) {
  console.log(HELP);
  process.exit(args.help ? 0 : 2);
}
const places = [
  args.skill ?? process.env.SAFARI_BARS,
  join(ROOT, ".tmp/skills/skills/safari-bars"),
  join(homedir(), ".claude/skills/safari-bars"),
].filter(Boolean);
const bars = places
  .map((place) => join(resolve(place), "scripts/bars.mjs"))
  .find((file) => existsSync(file));
if (bars === undefined && !args.list) {
  console.error(
    `found no safari-bars skill in ${places.join(", ")}: see the head of this script`,
  );
  process.exit(2);
}
const strange = args.look.find((look) => LOOKS[look] === undefined);
if (strange !== undefined) {
  console.error(
    `no look ${strange}; there are ${Object.keys(LOOKS).join(" ")}`,
  );
  process.exit(2);
}

const dir = join(ROOT, ".tmp/safari-bars", `run-${process.pid}`);
mkdirSync(dir, { recursive: true });
const children = [];
const stop = async () => {
  for (const child of children) await stopProcessGroup(child).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
};
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  process.once(signal, () => void stop().finally(() => process.exit(code)));
}
try {
  const units = await loadUnits();
  const { seeded, served } = await startStack({
    root: ROOT,
    dir,
    builds: { app: resolve(args.build) },
    units,
    adopt: (child) => children.push(child),
  });
  const { url, shortNames, cookie } = served.app;
  const all = statesOf(pagesOf(units, seeded, null));
  if (args.list) {
    for (const { name } of all) {
      console.log(`${name}${SHORT.includes(name) ? " *" : ""}`);
    }
  } else {
    const wanted = args.pages && new RegExp(args.pages);
    const states = all.filter(
      ({ name, env }) =>
        (env === undefined || env.includes(PHONE)) &&
        (wanted ? wanted.test(name) : args.all || SHORT.includes(name)),
    );
    if (states.length === 0) throw new Error("there is no such state");
    const short = (selector) => selector && shorten(selector, shortNames);
    const stepOf = ({ click, among, ...act }) =>
      click === undefined
        ? act
        : {
            // By the name in the source; a build has given it a short one.
            what: `click ${click}`,
            click: typeof click === "string" ? short(click) : String(click),
            among: short(among),
          };
    const plan = {
      names: Object.fromEntries(
        Object.entries(shortNames).map(([name, brief]) => [brief, name]),
      ),
      pages: states.flatMap(
        ({ name, path, acts = [], storage, close, refused }) =>
          args.look.map((look) => ({
            name: `${name} ${look}`,
            url: `${url}${path}`,
            cookies: [cookie],
            dark: LOOKS[look].mode === "dark",
            storage: {
              ...storage,
              "todou-theme": JSON.stringify({ ui: LOOKS[look] }),
            },
            before: HOLD(refused === true),
            steps: acts
              .filter(
                (act) =>
                  act.hover === undefined &&
                  (act.in === undefined || act.in.includes(PHONE)),
              )
              .map(stepOf),
            close,
          })),
      ),
    };
    const file = join(dir, "plan.json");
    writeFileSync(file, JSON.stringify(plan));
    const child = spawn(process.execPath, [bars, "--plan", file, ...rest], {
      stdio: "inherit",
      detached: true,
    });
    children.push(child);
    const [code] = await once(child, "exit");
    process.exitCode = code ?? 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
} finally {
  await stop();
}
