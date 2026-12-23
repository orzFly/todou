#!/usr/bin/env node
/**
 * Real-browser checks for IME composition beside a staged file's chip
 * (T-998). Independent of `pnpm test`/CI: whether the browser's composition
 * survives the editor rewriting what it typed is decided by the browser's
 * own composition machinery, which happy-dom does not have.
 *
 * Eight rows, run in the comment composer of a card and in the description
 * of a new card, each row in a fresh browser context so no draft carries
 * over. A row stages `id_rsa.pub`, sets the document to three lines with the
 * chip in the middle one, puts the caret beside the chip — through the
 * editor, or for rows 2 and 4 through `Selection` alone, at the DOM position
 * just before or after the chip's element — then composes with CDP
 * `Input.imeSetComposition` and commits with `Input.insertText`. Every row
 * must meet all four conditions:
 *   1. the committed document is the row's expected one, other lines intact;
 *   2. after each composition update the document is the starting one with
 *      the current candidate inserted at the caret, once;
 *   3. one `compositionstart` and one `compositionend`, nothing restarted;
 *   4. the caret sits right after the committed text.
 *
 * Usage: node scripts/staged-ime-smoke.mjs [--keep] [--help]
 * Preconditions: the devshell's Node 24+, installed workspace dependencies,
 * `flock`, and CHROMIUM (default /usr/bin/chromium). The runner starts one
 * isolated API/Vite stack under the repository's browser-smoke lock and one
 * browser, and seeds its own project and card through the real API.
 * Exit codes: 0 every row meets every condition; 1 a named condition fails;
 * 2 bad CLI input, missing prerequisite, startup or cleanup failure, or a row
 * that never reached what it grades (editor missing, file never staged, no
 * chip element or no text node beside it).
 * Limitations: the CDP IME commands drive Chromium's composition path on
 * Linux, not the macOS system input method, and not Safari or Firefox. The
 * caret of rows 2 and 4 is placed by this script: it stands for the browser's
 * caret resting beside the chip, not for any particular thing a user does to
 * put it there, which has not been measured.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const HELP = `staged-ime-smoke — IME composition beside a staged file's chip (T-998)

Usage:
  node scripts/staged-ime-smoke.mjs

Options:
  --keep       Keep the isolated stack directory after the run.
  --help       Print this help and exit.

Exit codes:
  0 checks passed; 1 a named condition failed; 2 usage, prerequisite,
  startup, cleanup, or a row that never reached its target.
`;

const NAME = "staged-ime-smoke";
const FILE = "id_rsa.pub";
const TOKEN = /\[id_rsa\.pub\]\(staged:[^)]+\)/;
const HEAD = "first line\n";
const TAIL = "\nlast line";

/**
 * `before` and `after` are the text either side of the chip's unit (the
 * token and one space on each side); `at` is the unit's end the caret goes
 * to, and `dom` places the browser's caret beside the chip's element instead.
 * `want` writes the token as ⟦T⟧.
 */
const ROWS = [
  {
    row: 1,
    before: "中文在前",
    after: "after",
    at: "before",
    steps: ["d", "da", "dan"],
    commit: "单",
    want: "中文在前单 ⟦T⟧ after",
  },
  {
    row: 2,
    before: "中文在前",
    after: "after",
    at: "before",
    dom: "before",
    steps: ["d", "da", "dan"],
    commit: "单",
    want: "中文在前单 ⟦T⟧ after",
  },
  {
    row: 3,
    before: "中文在前",
    after: "after",
    at: "after",
    steps: ["n", "ni"],
    commit: "你",
    want: "中文在前 ⟦T⟧ 你after",
  },
  {
    row: 4,
    before: "中文在前",
    after: "after",
    at: "after",
    dom: "after",
    steps: ["n", "ni"],
    commit: "你",
    want: "中文在前 ⟦T⟧ 你after",
  },
  {
    row: 5,
    before: "",
    after: "after",
    at: "before",
    steps: ["n", "ni"],
    commit: "你",
    want: "你 ⟦T⟧ after",
  },
  {
    row: 6,
    before: "中文 ",
    after: "after",
    at: "before",
    steps: ["n", "ni"],
    commit: "你",
    want: "中文 你 ⟦T⟧ after",
  },
  {
    row: 7,
    before: "中文在前",
    after: "after",
    at: "before",
    steps: [
      "c",
      "ch",
      "chu",
      "chua",
      "chuan",
      "chuang",
      "chuang j",
      "chuang ji",
      "chuang jia",
      "chuang jian",
    ],
    commit: "创建",
    want: "中文在前创建 ⟦T⟧ after",
  },
  {
    row: 8,
    before: "Before",
    after: "after",
    at: "before",
    steps: ["n", "ni"],
    commit: "你",
    want: "Before你 ⟦T⟧ after",
  },
];

const EDITORS = [
  {
    name: "composer",
    label: "Write a comment",
    path: (seed) => `/projects/${seed.slug}/issues/${seed.number}`,
  },
  {
    name: "description",
    label: "Description",
    path: (seed) => `/projects/${seed.slug}/issues/new`,
  },
];

/** Page-side helpers: the editor's view, and the composition events seen. */
const PROBE = `(() => {
  const api = (window.__stagedIme = { starts: 0, ends: 0 });
  api.view = (label) => {
    const content =
      document.querySelector('.cm-content[aria-label="' + label + '"]') ??
      document
        .querySelector('[aria-label="' + label + '"]')
        ?.closest('.cm-editor')
        ?.querySelector('.cm-content');
    let tile = content && content.cmTile;
    while (tile && !tile.view) tile = tile.parent;
    return tile ? tile.view : null;
  };
  document.addEventListener('compositionstart', () => { api.starts++; }, true);
  document.addEventListener('compositionend', () => { api.ends++; }, true);
})()`;

class Coverage extends Error {}

async function seed(serverPort) {
  const base = `http://127.0.0.1:${serverPort}/api`;
  let cookie = "";
  const call = async (method, path, payload) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok)
      throw new Error(
        `${method} ${path} -> ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const slug = `t998-${randomUUID().slice(0, 8)}`;
  await call("POST", "/projects", { slug, name: "Staged IME" });
  const issue = await call("POST", `/projects/${slug}/issues`, {
    title: "A card to comment on",
    body: "seed",
  });
  return { cookie, slug, number: issue.number };
}

async function poll(read, tries = 100) {
  for (let i = 0; i < tries; i++) {
    const value = await read();
    if (value) return value;
    await sleep(100);
  }
  return null;
}

/** A line of `doc` as printed: the token as ⟦T⟧, the caret as ‸ when given. */
function shown(doc, token, caret) {
  const text =
    caret === undefined ? doc : `${doc.slice(0, caret)}‸${doc.slice(caret)}`;
  return text.replaceAll(token, "⟦T⟧");
}

async function docOf(page, label) {
  return evaluate(
    page,
    (l) => window.__stagedIme.view(l).state.doc.toString(),
    label,
  );
}

/** Stage the fixture through the editor's own file input; returns the token. */
async function stage(page, label, fixturePath) {
  const editor = await poll(() =>
    evaluate(page, (l) => !!window.__stagedIme.view(l), label),
  );
  if (!editor) throw new Coverage("editor-missing");
  await evaluate(page, (l) => window.__stagedIme.view(l).focus(), label);
  // The composer draws its toolbar, and the file input with it, on focus.
  const input = await poll(() =>
    evaluate(
      page,
      (l) => {
        let at = window.__stagedIme.view(l).dom;
        while (at && !at.querySelector('input[type="file"]'))
          at = at.parentElement;
        const found = at?.querySelector('input[type="file"]');
        if (!found) return false;
        found.setAttribute("data-staged-ime", "pick");
        return true;
      },
      label,
    ),
  );
  if (!input) throw new Coverage("file-input-missing");
  const { root } = await page.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await page.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: '[data-staged-ime="pick"]',
  });
  await page.send("DOM.setFileInputFiles", { nodeId, files: [fixturePath] });
  const token = await poll(
    async () => TOKEN.exec(await docOf(page, label))?.[0] ?? null,
    50,
  );
  if (!token) throw new Coverage("file-never-staged");
  return token;
}

/**
 * Three lines with the chip in the middle one, and the caret beside it:
 * through the editor, then for a `dom` row through `Selection` alone.
 */
async function prepare(page, label, row) {
  const result = await evaluate(
    page,
    (l, r, head, tail, source) => {
      const view = window.__stagedIme.view(l);
      const doc = view.state.doc.toString();
      const match = new RegExp(source).exec(doc);
      view.dispatch({
        changes: [
          { from: 0, to: match.index, insert: `${head}${r.before} ` },
          {
            from: match.index + match[0].length,
            to: doc.length,
            insert: ` ${r.after}${tail}`,
          },
        ],
        filter: false,
      });
      const unitFrom = head.length + r.before.length;
      const unitTo = unitFrom + 1 + match[0].length + 1;
      view.focus();
      view.dispatch({
        selection: { anchor: r.at === "before" ? unitFrom : unitTo },
      });
      if (!r.dom) return { placed: null };
      const chip = view.contentDOM.querySelector(".orz-staged-token");
      if (!chip) return { missing: "chip-element-missing" };
      let element = chip;
      while (
        element.parentElement &&
        !element.parentElement.classList.contains("cm-line")
      )
        element = element.parentElement;
      if (!element.parentElement) return { missing: "chip-element-missing" };
      const walker = document.createTreeWalker(
        element.parentElement,
        NodeFilter.SHOW_TEXT,
      );
      const outside = [];
      while (walker.nextNode()) {
        if (!element.contains(walker.currentNode))
          outside.push(walker.currentNode);
      }
      const node =
        r.dom === "before"
          ? outside
              .filter(
                (t) =>
                  t.compareDocumentPosition(element) &
                  Node.DOCUMENT_POSITION_FOLLOWING,
              )
              .at(-1)
          : outside.find(
              (t) =>
                t.compareDocumentPosition(element) &
                Node.DOCUMENT_POSITION_PRECEDING,
            );
      if (!node) return { missing: "text-node-beside-chip-missing" };
      const offset = r.dom === "before" ? node.nodeValue.length : 0;
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return { placed: { text: node.nodeValue, offset } };
    },
    label,
    row,
    HEAD,
    TAIL,
    TOKEN.source,
  );
  if (result.missing) throw new Coverage(result.missing);
  return result.placed;
}

async function frame(page) {
  await evaluate(
    page,
    () =>
      new Promise((done) => requestAnimationFrame(() => setTimeout(done, 30))),
  );
}

async function runRow(browser, stack, fixture, fixturePath, editor, row) {
  const failures = [];
  const fail = (check, extra) =>
    failures.push({ editor: editor.name, row: row.row, check, ...extra });
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      cookie: fixture.cookie,
      viewport: { width: 1280, height: 900 },
      scripts: [PROBE],
    });
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.navigate(`${stack.webUrl}${editor.path(fixture)}`);
    const token = await stage(page, editor.label, fixturePath);
    const placed = await prepare(page, editor.label, row);
    await sleep(150);

    const lineOf = (text) => `${HEAD}${text.replaceAll("⟦T⟧", token)}${TAIL}`;
    const startWant = lineOf(`${row.before} ⟦T⟧ ${row.after}`);
    const start = await evaluate(
      page,
      (l) => {
        const api = window.__stagedIme;
        api.starts = 0;
        api.ends = 0;
        const view = api.view(l);
        return {
          doc: view.state.doc.toString(),
          head: view.state.selection.main.head,
        };
      },
      editor.label,
    );
    if (start.doc !== startWant) throw new Coverage("document-not-prepared");
    const unitFrom = HEAD.length + row.before.length;
    const insertAt =
      row.at === "before" ? unitFrom : unitFrom + 1 + token.length + 1;

    for (const text of row.steps) {
      await page.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await frame(page);
      const doc = await docOf(page, editor.label);
      const want =
        start.doc.slice(0, insertAt) + text + start.doc.slice(insertAt);
      if (doc !== want)
        fail("2-candidate-at-caret", {
          step: text,
          want: shown(want, token),
          got: shown(doc, token),
        });
    }
    await page.send("Input.insertText", { text: row.commit });
    await sleep(200);
    const end = await evaluate(
      page,
      (l) => {
        const api = window.__stagedIme;
        const { main } = api.view(l).state.selection;
        return {
          doc: api.view(l).state.doc.toString(),
          anchor: main.anchor,
          head: main.head,
          starts: api.starts,
          ends: api.ends,
        };
      },
      editor.label,
    );
    const want = lineOf(row.want);
    if (end.doc !== want)
      fail("1-document", {
        want: shown(want, token),
        got: shown(end.doc, token),
      });
    if (end.starts !== 1 || end.ends !== 1)
      fail("3-one-composition", {
        want: "1 start / 1 end",
        got: `${end.starts} start / ${end.ends} end`,
      });
    const caret = insertAt + row.commit.length;
    if (end.anchor !== caret || end.head !== caret)
      fail("4-caret", {
        want: shown(want, token, caret),
        got:
          end.anchor === end.head
            ? shown(end.doc, token, end.head)
            : `selection ${end.anchor}-${end.head}`,
      });
    console.log(
      `OBSERVED ${JSON.stringify({
        editor: editor.name,
        row: row.row,
        placed,
        caretBefore: shown(start.doc, token, start.head).split("\n")[1],
        committed: shown(end.doc, token, end.head).split("\n")[1],
        compositions: `${end.starts} start / ${end.ends} end`,
      })}`,
    );
  } catch (error) {
    failures.push({
      editor: editor.name,
      row: row.row,
      check: "coverage",
      detail:
        error instanceof Coverage
          ? error.message
          : (error.stack ?? String(error)),
    });
  } finally {
    await context.close();
  }
  return failures;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const unknown = args.filter((arg) => arg !== "--keep");
  if (unknown.length > 0) {
    console.error(`${NAME}: unknown argument ${unknown[0]}\nTry --help.`);
    return 2;
  }
  let stack;
  let browser;
  let exitCode = 0;
  const failures = [];
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: `${NAME}-`,
      keep: args.includes("--keep"),
    });
    browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const fixturePath = join(stack.dir, FILE);
    writeFileSync(fixturePath, "ssh-ed25519 AAAAfake noreply@example.com\n");
    const fixture = await seed(stack.serverPort);
    for (const editor of EDITORS) {
      for (const row of ROWS) {
        failures.push(
          ...(await runRow(browser, stack, fixture, fixturePath, editor, row)),
        );
      }
    }
  } catch (error) {
    failures.push({ check: "coverage", detail: error.stack ?? String(error) });
  } finally {
    for (const entry of failures) console.log(`FAIL ${JSON.stringify(entry)}`);
    exitCode =
      failures.length === 0
        ? 0
        : failures.some((entry) => entry.check === "coverage")
          ? 2
          : 1;
    if (stack) {
      try {
        await stack.cleanup();
      } catch (error) {
        exitCode = 2;
        console.error(`${NAME} cleanup: ${error.stack ?? error}`);
      }
    }
  }
  console.log(
    `REPORT ${JSON.stringify({ name: NAME, exitCode, failures: failures.length })}`,
  );
  return exitCode;
}

process.exitCode = await main();
