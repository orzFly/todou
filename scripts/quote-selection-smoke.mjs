#!/usr/bin/env node
/**
 * What Quote reply quotes, selected as a reader selects it (T-1299), which only
 * a browser can check: where a drag, three clicks or a select-all put the ends
 * of a selection, the lines of a code block, which are in a shadow root, and
 * the things that are drawn as what they name rather than as they are written.
 *
 * Every pick is made with the mouse or the keyboard, and quoted by the bar that
 * comes to it or by the comment's own menu. What is quoted has to be the
 * markdown that was selected, and once it is sent the quotation has to show the
 * very words that were selected.
 *
 * Every case runs once as the page is, and once more for each fault, an edit of
 * the app's own code that takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/quote-selection-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const SLUG = "quote";
const DESK = { width: 1280, height: 1000 };
const PHONE = { width: 390, height: 844, mobile: true };

/** `{card}` is another card, `{note}` and `{pic}` files of this one, `{me}` a login. */
const BODY = `First 中文段落 with **bold words here** and \`some code\` in it.

- one item
- two *slanted* words
  - under the second

3. third thing
4. fourth thing

- [x] a task that is done

> quoted words
> on two lines

After {card} comes [notes.txt]({note}) and then more.

Before the code.

\`\`\`ts title="x.ts"
const alpha = 1;
  const beta = 2;
\`\`\`

| head | column |
|---|---|
| one cell | two cells |
| three | four |

Before a file.

![]({note})

Before a picture.

![a picture]({pic})

Then @{me} says so at last.

<details open><summary>Fold title</summary>

inside words

</details>

\`\`\`mermaid
graph TD; Start-->Stop
\`\`\`

The last words of it.`;

/** Where `words` is drawn, shadow roots included; `shows` scrolls to it. */
function placeOf(words, edge, shows = false) {
  const texts = [];
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) texts.push(node);
    for (const kid of (node.shadowRoot ?? node).childNodes) visit(kid);
  };
  visit(document.querySelector("#quoted-body, .todou-comment .orz-markdown"));
  for (const text of texts) {
    const at = text.data.indexOf(words);
    if (at === -1 || !text.parentElement.checkVisibility()) continue;
    const range = document.createRange();
    const letter = edge === "start" ? at : at + words.length - 1;
    range.setStart(text, letter);
    range.setEnd(text, letter + 1);
    if (shows) text.parentElement.scrollIntoView({ block: "center" });
    const box = range.getBoundingClientRect();
    return {
      x: edge === "start" ? box.left + 1 : box.right - 1,
      y: box.top + box.height / 2,
    };
  }
  throw new Error(`nothing says "${words}"`);
}

const mouse = (page, type, at, clickCount = 1) =>
  page.send("Input.dispatchMouseEvent", {
    type,
    ...at,
    button: type === "mouseMoved" ? "none" : "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount,
  });

async function drag(page, from, to) {
  await mouse(page, "mousePressed", from);
  for (const part of [0.3, 0.7, 1]) {
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: from.x + (to.x - from.x) * part,
      y: from.y + (to.y - from.y) * part,
      button: "left",
      buttons: 1,
    });
    await sleep(20);
  }
  await mouse(page, "mouseReleased", to);
}

/** Where the two are, once the page has scrolled to them and stands still. */
async function placesOf(page, first, last) {
  await evaluate(page, placeOf, last, "end", true);
  for (let was = "", n = 0; n < 40; n++) {
    await sleep(80);
    const places = [
      await evaluate(page, placeOf, first, "start"),
      await evaluate(page, placeOf, last, "end"),
    ];
    if (JSON.stringify(places) === was) return places;
    was = JSON.stringify(places);
  }
  throw new Error(`"${last}" never stood still`);
}

/** From the start of `first` to the end of `last`; `backwards` the other way. */
async function dragOver(page, { first, last = first, backwards }) {
  const [from, to] = await placesOf(page, first, last);
  await (backwards ? drag(page, to, from) : drag(page, from, to));
}

async function click(page, at, times = 1) {
  for (let n = 1; n <= times; n++)
    for (const type of ["mousePressed", "mouseReleased"])
      await mouse(page, type, at, n);
}

async function until(page, what, fn, ...rest) {
  // A page of its own is a while in coming from the dev server.
  const patience = what.startsWith("the new page") ? 25_000 : 4_000;
  for (const end = Date.now() + patience; ; await sleep(40)) {
    const found = await evaluate(page, fn, ...rest).catch(() => null);
    if (found) return found;
    if (Date.now() > end) throw new Error(`never: ${what}`);
  }
}

/** The middle of the first thing `selector` finds that says `words`. */
function middleOf(selector, words, shows = false) {
  const found = [...document.querySelectorAll(selector)].find(
    (el) =>
      (words === null || el.textContent.trim() === words) &&
      el.checkVisibility(),
  );
  if (found === undefined) return null;
  if (shows) found.scrollIntoView({ block: "center" });
  const { x, y, width, height } = found.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
}

/** Selects the paragraph before the code, to the first letter of `what`. */
function selectTo(what) {
  const body = document.querySelector(".todou-comment .orz-markdown");
  const from = [...body.querySelectorAll("p")].find((p) =>
    p.textContent.startsWith("Before the code"),
  );
  const { shadowRoot } = body.querySelector("diffs-container");
  const to = {
    code: shadowRoot.querySelector("[data-line] span"),
    table: body.querySelector("th"),
  }[what];
  getSelection().setBaseAndExtent(from.firstChild, 0, to.firstChild, 0);
}

const composer = () =>
  document.querySelector(".todou-composer .cm-content")?.cmTile?.view ??
  document.querySelector(".todou-composer .cm-content")?.cmView?.view ??
  null;

/** What is in the comment box, which is emptied for the next. */
async function taken(page) {
  return evaluate(
    page,
    (find) => {
      const view = new Function(`return (${find})()`)();
      const text = view.state.doc.toString();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
      return text;
    },
    composer.toString(),
  );
}

/** A code block is plain until it is near the window, and then drawn anew. */
async function linesAreDrawn(page) {
  await evaluate(page, () =>
    document
      .querySelector(".todou-comment [data-loc-content-start]")
      .scrollIntoView({ block: "center" }),
  );
  await until(page, "the lines of the code block", () =>
    document
      .querySelector(".todou-comment diffs-container")
      ?.shadowRoot?.querySelector("[data-line] span[style*='--diffs-token']"),
  );
  await sleep(300);
}

const lines = (...all) => all.join("\n");
/** What the comment box has once `markdown` is quoted in it. */
const quoteOf = (markdown) =>
  `${markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n")}\n\n`;

async function byBar(page) {
  const at = await until(
    page,
    "the bar",
    middleOf,
    "[data-selection-action] button",
    "Quote reply",
  );
  await sleep(120);
  await click(
    page,
    (await evaluate(page, middleOf, "[data-selection-action] button", null)) ??
      at,
  );
  await sleep(120);
  return taken(page);
}

async function openMenu(page) {
  const button = ".todou-comment [aria-label^='Comment actions']";
  await until(page, "the menu's button", middleOf, button, null, true);
  await sleep(80);
  await click(page, await evaluate(page, middleOf, button, null));
  await until(page, "the menu", middleOf, "[role=menuitem]", "Quote reply");
  await sleep(200);
}

async function byMenu(page) {
  await openMenu(page);
  await click(
    page,
    await evaluate(page, middleOf, "[role=menuitem]", "Quote reply"),
  );
  await sleep(200);
  return taken(page);
}

/** Every pick, up to the first of which something else is quoted. */
const picks = (all) => async (page, at) => {
  await linesAreDrawn(page);
  for (const { wanted, how = byBar, ...pick } of all) {
    if (pick.clicks) {
      const [place] = await placesOf(page, pick.first, pick.first);
      await click(page, { ...place, x: place.x + 6 }, pick.clicks);
    } else await dragOver(page, pick);
    await sleep(80);
    const got = await how(page).catch((error) => String(error.message));
    const want = quoteOf(typeof wanted === "function" ? wanted(at) : wanted);
    if (got !== want) return { ok: false, saw: { got, want } };
    await evaluate(page, () => getSelection().removeAllRanges());
    await sleep(60);
  }
  return { ok: true, saw: all.length };
};

const SPANS = {
  module: "src/components/issue/entry-actions-menu.tsx",
  from: "rehypePlugins: [rehypeSourceLines, rehypeSourceSpan]",
  to: "rehypePlugins: [rehypeSourceLines]",
};
const SELECTION = "src/lib/quote-selection.ts";

const CASES = [
  {
    name: "words",
    run: picks([
      { first: "段落 with", wanted: "段落 with" },
      { first: "words", wanted: "**words**" },
      { first: "with", last: "bold", wanted: "with **bold**" },
      { first: "with", last: "bold", backwards: true, wanted: "with **bold**" },
      { first: "code", wanted: "`code`" },
      {
        first: "here",
        last: "code",
        how: byMenu,
        wanted: "**here** and `some code`",
      },
    ]),
    faults: { "not-told-where-it-is-from": SPANS },
  },
  {
    name: "items",
    run: picks([
      { first: "slanted", wanted: "- *slanted*" },
      { first: "item", last: "slanted", wanted: "- item\n- two *slanted*" },
      {
        first: "under the",
        last: "third",
        wanted: "- under the second\n\n3. third",
      },
      { first: "rth thing", wanted: "4. rth thing" },
      { first: "task that", wanted: "- [x] task that" },
      { first: "quoted", last: "on two", wanted: "> quoted words\n> on two" },
    ]),
    faults: { "not-told-where-it-is-from": SPANS },
  },
  {
    name: "picked-whole",
    run: picks([
      {
        first: "First",
        clicks: 3,
        wanted:
          "First 中文段落 with **bold words here** and `some code` in it.",
      },
      { first: "one item", clicks: 3, wanted: "- one item" },
      // What is after each of these opens with a frame of its own.
      { first: "Before the code", clicks: 3, wanted: "Before the code." },
      { first: "Before a file", clicks: 3, wanted: "Before a file." },
      { first: "Before a picture", clicks: 3, wanted: "Before a picture." },
      { first: "inside words", clicks: 3, wanted: "inside words" },
      { first: "one cell", clicks: 3, wanted: "one cell" },
    ]),
    faults: {
      "an-icon-is-a-picture": {
        module: SELECTION,
        from: "!node.matches(ICONS)",
        to: "true",
      },
    },
  },
  {
    // Chromium ends three clicks at a title nobody can select, at a file's
    // download and at a person's initials, on either side of them (T-1302).
    name: "picked-whole-past-what-is-not-words",
    run: picks(
      [
        ["After", (at) => `After ${at.ref} comes ${at.file} and then more.`],
        ["comes", (at) => `After ${at.ref} comes ${at.file} and then more.`],
        ["and then", (at) => `After ${at.ref} comes ${at.file} and then more.`],
        ["Then", (at) => `Then ${at.mention} says so at last.`],
        ["at last", (at) => `Then ${at.mention} says so at last.`],
      ].map(([first, wanted]) => ({ first, clicks: 3, wanted })),
    ),
    faults: {
      "as-the-browser-ends-it": {
        module: "src/components/shared/markdown-view.tsx",
        from: "detail >= 3",
        to: "false",
      },
      "any-box-ends-it": {
        module: "src/lib/whole-paragraph.ts",
        from: "if (isApart) return NodeFilter.FILTER_REJECT;",
        to: "",
      },
    },
  },
  {
    name: "things-drawn-as-what-they-name",
    run: picks([
      {
        first: "After",
        last: "comes",
        wanted: (at) => `After ${at.ref} comes`,
      },
      {
        first: "comes",
        last: "notes.txt",
        wanted: (at) => `comes [notes.txt](${at.note})`,
      },
      { first: "and then", wanted: "and then" },
    ]),
    faults: {
      "nothing-stands-between-two": {
        module: SELECTION,
        from: "return this.between(parts, own, node) ?? span;",
        to: "return span;",
      },
    },
  },
  {
    name: "lines-of-code",
    run: picks([
      { first: "beta", wanted: '```ts title="x.ts"\nbeta\n```' },
      {
        first: "alpha",
        last: "beta",
        wanted: '```ts title="x.ts"\nalpha = 1;\n  const beta\n```',
      },
      {
        first: "alpha",
        last: "beta",
        how: byMenu,
        wanted: '```ts title="x.ts"\nalpha = 1;\n  const beta\n```',
      },
      {
        first: "then more",
        last: "const",
        wanted:
          'then more.\n\nBefore the code.\n\n```ts title="x.ts"\nconst\n```',
      },
      {
        first: "beta",
        last: "column",
        wanted: lines(
          '```ts title="x.ts"',
          "beta = 2;",
          "```",
          "",
          "| head | column |",
          "|---|---|",
        ),
      },
    ]),
    faults: {
      "no-line-is-known": {
        module: SELECTION,
        from: "if (row !== null) {",
        to: "if (false) {",
      },
      // Chrome's own range ends at the block.
      "not-seen-into-the-block": {
        module: SELECTION,
        from: 'typeof selection.getComposedRanges !== "function"',
        to: "true",
      },
    },
  },
  {
    // A block that takes its colours, or its rows, while something ends in it.
    name: "a-block-drawn-anew",
    run: async (page) => {
      await linesAreDrawn(page);
      await evaluate(page, selectTo, "code");
      await until(
        page,
        "the bar",
        middleOf,
        "[data-selection-action] button",
        "Quote reply",
      );
      await evaluate(page, () => {
        const { shadowRoot } = document.querySelector(
          ".todou-comment diffs-container",
        );
        for (const row of shadowRoot.querySelectorAll("[data-line]"))
          row.replaceWith(row.cloneNode(true));
      });
      const got = await byBar(page);
      return { ok: got === quoteOf("Before the code."), saw: { got } };
    },
    faults: {
      "worked-out-on-the-press": {
        module: "src/components/timeline/selection-quote.tsx",
        from: "quotedMarkdown(value.body, span)",
        to: "quotedMarkdown(value.body, spanBetween(value.element(), value.body, selection))",
      },
    },
  },
  {
    // What WebKit selects by them: up to the next words that are in no shadow
    // root. It is put there, as this is not WebKit; the click is told of alone.
    name: "three-clicks-as-in-webkit",
    run: async (page) => {
      await linesAreDrawn(page);
      await evaluate(page, selectTo, "table");
      await evaluate(page, () => {
        getSelection().anchorNode.parentElement.dispatchEvent(
          new MouseEvent("click", { detail: 3, bubbles: true }),
        );
      });
      await sleep(200);
      const words = await evaluate(page, () => {
        const { focusNode, focusOffset } = getSelection();
        return focusNode.data?.slice(0, focusOffset);
      });
      const got = await byBar(page);
      return {
        ok: words === "Before the code." && got === quoteOf(words),
        saw: { words, got },
      };
    },
    faults: {
      "left-as-it-is": {
        module: "src/components/timeline/quote-reply.tsx",
        from: "detail === 3",
        to: "false",
      },
    },
  },
  {
    name: "tables-folds-diagrams",
    run: picks([
      { first: "two cells", wanted: "two cells" },
      {
        first: "cells",
        last: "three",
        wanted: lines(
          "| head | column |",
          "|---|---|",
          "| one cell | two cells |",
          "| three | four |",
        ),
      },
      {
        first: "title",
        last: "inside",
        wanted:
          "<details open><summary>Fold title</summary>\n\ninside\n\n</details>",
      },
      { first: "title", wanted: "title" },
      {
        first: "Stop",
        last: "The last",
        wanted: "```mermaid\ngraph TD; Start-->Stop\n```\n\nThe last",
      },
    ]),
    faults: { "not-told-where-it-is-from": SPANS },
  },
  {
    // The words that were selected are the words that are shown.
    name: "reads-as-it-was-selected",
    run: async (page) => {
      await dragOver(page, { first: "words here", last: "comes" });
      const words = await evaluate(page, () => String(getSelection()));
      await until(
        page,
        "the bar",
        middleOf,
        "[data-selection-action] button",
        "Quote reply",
      );
      await sleep(120);
      await click(
        page,
        await evaluate(page, middleOf, "[data-selection-action] button", null),
      );
      await sleep(150);
      const before = await evaluate(
        page,
        () => document.querySelectorAll(".todou-comment").length,
      );
      await page.send("Input.insertText", { text: "Yes." });
      await click(
        page,
        await until(
          page,
          "Comment",
          middleOf,
          ".todou-composer button",
          "Comment",
        ),
      );
      const shown = await until(
        page,
        "the comment",
        (n) => {
          const all = document.querySelectorAll(".todou-comment");
          const quote = all[all.length - 1].querySelector("blockquote");
          if (
            all.length <= n ||
            quote?.querySelector("[data-ref-chip]") == null
          )
            return null;
          getSelection().selectAllChildren(quote);
          const text = String(getSelection());
          getSelection().removeAllRanges();
          return text;
        },
        before,
      );
      const bare = (text) => text.replace(/\s+/g, " ").trim();
      return {
        ok: bare(shown) === bare(words) && bare(words).startsWith("words here"),
        saw: { words: bare(words), shown: bare(shown) },
      };
    },
    faults: { "not-told-where-it-is-from": SPANS },
  },
  {
    // From the last words of the comment, out of it and down the page.
    name: "out-of-the-comment",
    run: async (page) => {
      const [from] = await placesOf(page, "words of it", "words of it");
      const to = await evaluate(page, () => {
        const next = document.querySelectorAll(".todou-comment")[1];
        const { x, y, height } = next
          .querySelector("p")
          .getBoundingClientRect();
        return { x: x + 30, y: y + height / 2 };
      });
      await drag(page, from, to);
      await sleep(400);
      const bar = await evaluate(
        page,
        () => document.querySelector("[data-selection-action]") !== null,
      );
      const got = await byMenu(page);
      return { ok: !bar && got === quoteOf("words of it."), saw: { bar, got } };
    },
    faults: {
      "nothing-outside-counts": {
        module: SELECTION,
        from: "const leaves = leavesIn(container, ends);",
        to: "const leaves = holds(container, ends.end.node) ? leavesIn(container, ends) : [];",
      },
    },
  },
  {
    name: "all-of-the-page",
    run: async (page, at) => {
      await evaluate(page, () => document.activeElement?.blur());
      await page.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "a",
        code: "KeyA",
        windowsVirtualKeyCode: 65,
        modifiers: 2,
        commands: ["selectAll"],
      });
      const got = await byMenu(page);
      const none = await byMenu(page);
      return {
        ok: got === quoteOf(at.body) && none === quoteOf(at.body),
        saw: { got: got.slice(0, 80), none: none.slice(0, 80) },
      };
    },
    faults: {},
  },
  {
    // The link of the menu, and the page it goes to.
    name: "a-new-issue",
    run: async (page, at, stack) => {
      await dragOver(page, { first: "bold", last: "one item" });
      await openMenu(page);
      const href = await evaluate(page, () =>
        document
          .querySelector("[role=menuitem][href*='/issues/new']")
          .getAttribute("href"),
      );
      await page.navigate(`${stack.webUrl}${href}`);
      const got = await until(page, "the new page", () => {
        const text = document.querySelector("form .cm-content")?.innerText;
        return /^>/m.test(text ?? "") ? text : null;
      });
      const wanted = quoteOf(
        "**bold words here** and `some code` in it.\n\n- one item",
      ).trimEnd();
      return {
        ok:
          got
            .replaceAll("\u200b", "")
            .replace(/\n+/g, "\n")
            .startsWith(
              `${wanted.replace(/\n+/g, "\n")}\n_Originally posted by`,
            ) && got.includes(`/issues/${at.card}#comment-${at.comment}`),
        saw: { href, got },
      };
    },
    faults: {
      "all-of-it-goes": {
        module: "src/components/issue/entry-actions-menu.tsx",
        from: "part === null ? {}",
        to: "true ? {}",
      },
    },
  },
  {
    // A finger's selection is the platform's own, so it is put there; the tap
    // on the bar at the foot, and on the time that opens the menu, are real.
    name: "on-a-phone",
    place: PHONE,
    run: async (page) => {
      const pick = () =>
        evaluate(page, () => {
          const strong = document.querySelector(
            ".todou-comment .orz-markdown strong",
          );
          strong.scrollIntoView({ block: "center" });
          getSelection().setBaseAndExtent(
            strong.firstChild,
            5,
            strong.nextSibling,
            4,
          );
        });
      const tap = async (at) => {
        await page.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [at],
        });
        await page.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      };
      await pick();
      await until(
        page,
        "the bar",
        middleOf,
        "[data-selection-action] button",
        "Quote reply",
      );
      await sleep(400);
      await tap(
        await evaluate(page, middleOf, "[data-selection-action] button", null),
      );
      await sleep(300);
      const bar = await taken(page);
      await evaluate(page, () => document.activeElement?.blur());
      await pick();
      await sleep(500);
      await tap(
        await evaluate(
          page,
          middleOf,
          ".todou-comment .todou-entry-time",
          null,
        ),
      );
      const item = await until(
        page,
        "the menu",
        middleOf,
        "[role=menuitem]",
        "Quote reply",
      );
      await sleep(500);
      await tap(
        (await evaluate(page, middleOf, "[role=menuitem]", "Quote reply")) ??
          item,
      );
      await sleep(400);
      const menu = await taken(page);
      const wanted = quoteOf("**words here** and");
      return { ok: bar === wanted && menu === wanted, saw: { bar, menu } };
    },
    faults: { "not-told-where-it-is-from": SPANS },
  },
];

async function seed(stack) {
  let cookie = "";
  const send = async (method, path, body) => {
    const isForm = body instanceof FormData;
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        ...(isForm ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      body: isForm ? body : body && JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${method} ${path}: ${await response.text()}`);
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";", 1)[0];
    const text = await response.text();
    return text === "" ? null : JSON.parse(text);
  };
  await send("POST", "/auth/login");
  const me = await send("GET", "/me");
  await send("POST", "/projects", { slug: SLUG, name: "Q", description: "" });
  const issues = `/projects/${SLUG}/issues`;
  const other = await send("POST", issues, {
    title: "A card of another name",
    body: "",
  });
  const card = await send("POST", issues, {
    title: "What is quoted",
    body: "Its own text.",
  });
  const upload = async (name, type, text) => {
    const form = new FormData();
    form.append("file", new File([text], name, { type }));
    form.append("issue_number", String(card.number));
    return (await send("POST", `/projects/${SLUG}/attachments`, form)).url;
  };
  const note = await upload("notes.txt", "text/plain", "one line\n");
  const pic = await upload(
    "p.svg",
    "image/svg+xml",
    '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"/>',
  );
  const comment = await send("POST", `${issues}/${card.number}/comments`, {
    body: BODY.replace("{card}", `#${other.number}`)
      .replace("{me}", me.login)
      .replaceAll("{note}", note)
      .replaceAll("{pic}", pic),
  });
  await send("POST", `${issues}/${card.number}/comments`, {
    body: "The next comment.",
  });
  const { body } = comment;
  const [ref] = /\[#\d+\]\([^)]+\)/.exec(body) ?? [];
  const [file, kept] = /\[notes\.txt\]\(([^)]+)\)/.exec(body) ?? [];
  const [mention] = /\[@[^\]]+\]\([^)]+\)/.exec(body) ?? [];
  if ([ref, file, mention].includes(undefined))
    throw new Error(`no reference, no file or no mention in ${body}`);
  return {
    cookie,
    at: {
      card: card.number,
      comment: comment.id,
      body,
      ref,
      file,
      note: kept,
      mention,
    },
  };
}

async function once(browser, stack, fixture, test, fault) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 1, ...(test.place ?? DESK) },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
    });
    const rewrites = fault === undefined ? [] : [{ ...fault }];
    if (fault !== undefined) await rewriteModules(page, rewrites);
    await page.navigate(
      `${stack.webUrl}/projects/${SLUG}/issues/${fixture.at.card}`,
    );
    for (const end = Date.now() + 30_000; ; await sleep(60)) {
      const isDrawn = await evaluate(page, () => {
        const body = document.querySelector(".todou-comment .orz-markdown");
        return (
          document.fonts.status === "loaded" &&
          document.querySelectorAll(".todou-comment").length >= 2 &&
          body.querySelector("[data-ref-chip]") !== null &&
          body.querySelector("diffs-container") !== null &&
          body.querySelector("[data-slot=content-loading]") === null &&
          document.querySelector(".todou-composer .cm-content") !== null
        );
      }).catch(() => false);
      if (isDrawn) break;
      if (Date.now() > end) throw new Error("the card was never drawn");
    }
    await sleep(500);
    if (rewrites.some(({ applied }) => !applied))
      throw new Error(`the fault is not in ${fault.module}`);
    return await test.run(page, fixture.at, stack);
  } finally {
    await context.close();
  }
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/quote-selection-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "quote-selection-smoke-",
      keep: args.keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      // A mouse, which a headless browser says it has none of: without one the
      // bar stands at the window's foot.
      args: [
        "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
      ],
    });
    stack.addCleanup(() => browser.close());
    const runs = tests.flatMap((test) => [
      { test, name: test.name, wanted: true },
      ...Object.entries(test.faults).map(([fault, how]) => ({
        test,
        fault: how,
        name: `${test.name} / ${fault}`,
        wanted: false,
      })),
    ]);
    // The first page alone: Vite transforms the client for it.
    await once(browser, stack, fixture, { run: () => {} }).catch(() => {});
    const turn = async () => {
      for (let run = runs.shift(); run; run = runs.shift()) {
        // One case that never gets where it measures costs the others nothing.
        const { ok, saw } = await once(
          browser,
          stack,
          fixture,
          run.test,
          run.fault,
        ).catch((error) => ({ ok: null, saw: String(error) }));
        if (ok === null) exitCode = 2;
        else if (ok !== run.wanted) exitCode ||= 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok === null ? "not measured" : ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
        );
      }
    };
    await Promise.all([1, 2, 3].map(turn));
  } catch (error) {
    exitCode = 2;
    console.error(`quote-selection-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`quote-selection-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
