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
 * the app's own code or a script in the page that takes away what keeps it and
 * has to turn it red.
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

/**
 * Where `words` is drawn, shadow roots included; `shows` scrolls to it. Of the
 * comment that is quoted, or of all in the first that `scope` finds.
 */
function placeOf(words, edge, shows = false, scope = null) {
  const texts = [];
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) texts.push(node);
    const kids = node.assignedNodes?.({ flatten: true });
    for (const kid of kids ?? (node.shadowRoot ?? node).childNodes) visit(kid);
  };
  visit(
    document.querySelector(
      scope ?? "#quoted-body, .todou-comment .orz-markdown",
    ),
  );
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
    button: "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount,
  });

async function drag(page, from, to) {
  await mouse(page, "mousePressed", from);
  for (const part of [0.3, 0.7, 1]) {
    await mouse(page, "mouseMoved", {
      x: from.x + (to.x - from.x) * part,
      y: from.y + (to.y - from.y) * part,
    });
    await sleep(20);
  }
  await mouse(page, "mouseReleased", to);
}

/** Until the page has been drawn twice, which is late on a busy machine. */
const drawn = (page) =>
  evaluate(
    page,
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** What `read` tells, once it is the same after the page was drawn anew. */
async function atRest(page, what, read) {
  let was = null;
  for (const end = Date.now() + 4_000; Date.now() < end; ) {
    const is = await read();
    if (is && JSON.stringify(is) === was) return is;
    was = is && JSON.stringify(is);
    await drawn(page);
    await sleep(80);
  }
  throw new Error(`never ${was ? "at rest" : "there"}: ${what}`);
}

const pageAtRest = (page) =>
  atRest(page, "the page", () =>
    evaluate(page, () => [scrollY, document.documentElement.scrollHeight]),
  );

/** Where the two are, once the page has scrolled to them and stands still. */
async function placesOf(page, first, last, scope = null) {
  await evaluate(page, placeOf, last, "end", true, scope);
  return atRest(page, `"${last}"`, async () => [
    await evaluate(page, placeOf, first, "start", false, scope),
    await evaluate(page, placeOf, last, "end", false, scope),
  ]);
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

async function tap(page, at) {
  for (const [type, touchPoints] of [
    ["touchStart", [at]],
    ["touchEnd", []],
  ])
    await page.send("Input.dispatchTouchEvent", { type, touchPoints });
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
      el.checkVisibility({ visibilityProperty: true }),
  );
  if (found === undefined) return null;
  if (shows) found.scrollIntoView({ block: "center" });
  const { x, y, width, height } = found.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
}

/** Keeps the third click's selection from being set by a script, as orz does. */
const LEFT_AS_IT_IS = `{
  const { setBaseAndExtent } = Selection.prototype;
  let isUp = false;
  addEventListener("mouseup", ({ detail }) => { isUp = detail > 2; }, true);
  Selection.prototype.setBaseAndExtent = function (...ends) {
    if (!isUp) setBaseAndExtent.apply(this, ends);
  };
}`;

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

/** What comes to the comment box, "" for nothing; emptied for the next. */
async function taken(page) {
  await until(
    page,
    "anything in the comment box",
    (find) =>
      new Function(`return (${find})()`)()?.state.doc.length > 0 || null,
    composer.toString(),
  ).catch(() => {});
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
  await atRest(page, "the code block", () =>
    evaluate(
      page,
      () =>
        document.querySelector(".todou-comment diffs-container").shadowRoot
          .innerHTML,
    ),
  );
}

const lines = (...all) => all.join("\n");

/**
 * A document in two versions: after its line 29 a paragraph is gone, and of
 * those after line 33, which are as they were, some are folded in a comparison.
 */
const documentOf = (isOld) =>
  lines(
    "# Design",
    "",
    "Plain **one** and plainend.",
    "",
    "## Headed one headedend",
    "",
    "- Itema one itemaend",
    "- Itemb one itembend",
    "  - Itemc one itemcend",
    "- Itemd one itemdend",
    "",
    "Coded one codedend.",
    "",
    "```ts",
    'const one = "lineaend";',
    'const two = "linebend";',
    "```",
    "",
    "| Cella | cellaend |",
    "|---|---|",
    "| Cellb | cellbend |",
    "",
    "Ruled one ruledend.",
    "",
    "---",
    "",
    `Changed one, ${isOld ? "then" : "now"} changedend.`,
    "",
    "Left one leftend.",
    "",
    ...(isOld ? ["Gone one goneend.", ""] : []),
    ...["Above", "Folda", "Foldb", "Foldc", "Under"].flatMap((word) => [
      `${word} one ${word.toLowerCase()}end.`,
      "",
    ]),
    `Last one, ${isOld ? "then" : "now"} lastend.`,
    "",
  );

/** What the bar offers three clicks on each of `wanted`, by its last word. */
async function linesSaid(page, wanted) {
  const saw = {};
  for (const [word, lines] of Object.entries(wanted)) {
    const [place] = await placesOf(page, word, word, DOCUMENT);
    await click(page, { ...place, x: place.x + 6 }, 3);
    // At rest, for two of the clicks bring one up as well.
    const said = await atRest(page, "the bar", () =>
      evaluate(
        page,
        (bar) => document.querySelector(bar)?.innerText.trim(),
        BAR,
      ),
    ).catch(() => "nothing");
    if (said !== `Comment ${lines}`) saw[word] = { said, lines };
    await letGo(page);
  }
  return saw;
}

const chord = async (page, letter, modifiers = 0) => {
  for (const type of ["keyDown", "keyUp"])
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: letter,
      code: `Key${letter.toUpperCase()}`,
      windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
      modifiers,
    });
};

/** One browser has one clipboard: what copies waits for one another. */
let clipboard = Promise.resolve();

/**
 * What is copied once `pick` has picked it, which is what the reader sees
 * picked. `toString` goes by the document's order, and tells of a comment
 * between two lines of a file what is drawn over it.
 */
function copiedOf(page, pick) {
  const CONTROL = 2;
  const inField = (text) =>
    evaluate(
      page,
      (text) => {
        const field = document.createElement("textarea");
        field.id = "copied";
        field.style = "position: fixed; top: 0; left: 0; width: 40px";
        field.value = text;
        document.body.append(field);
        field.select();
      },
      text,
    );
  const taken = () =>
    evaluate(page, () => {
      const field = document.querySelector("#copied");
      field.remove();
      return field.value.replace(/\s+/g, " ").trim();
    });
  const mine = clipboard.then(async () => {
    // Or what was copied before is taken for this, had nothing been picked.
    await inField("nothing");
    await chord(page, "c", CONTROL);
    await sleep(60);
    await taken();
    await pick();
    await chord(page, "c", CONTROL);
    await sleep(60);
    await inField("");
    await chord(page, "v", CONTROL);
    await sleep(60);
    return taken();
  });
  clipboard = mine.catch(() => {});
  return mine;
}

/**
 * The source of a spec with comments on it, in the page. `Early` is under line
 * 29 of the first version; of the second, held against that one, `Later` is
 * under line 29 and `Lower` under 31.
 */
const IN_THE_SOURCE = {
  before: async (at) => {
    await at.pushSpec(documentOf(true));
    await at.noteSpec(1, { 29: at.say("Early") });
  },
  first: async (page, at, stack) => {
    const spec = `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec`;
    await page.navigate(spec);
    const way = ["button, [role=radio], [role=tab], a", "Source"];
    await until(page, "the new page", middleOf, ...way);
    await pageAtRest(page);
    await click(page, await evaluate(page, middleOf, ...way));
    await IN_THE_SOURCE.isDrawn(page, "earlyend");
  },
  second: async (page, at, stack) => {
    await at.pushSpec(documentOf(false));
    await at.noteSpec(2, { 29: at.say("Later"), 31: at.say("Lower") });
    const spec = `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec`;
    await page.navigate(`${spec}?v=2&compare=1&view=source`);
    await IN_THE_SOURCE.isDrawn(page, "lowerend");
  },
  isDrawn: async (page, word) => {
    const there = [placeOf, word, "start", true, "diffs-container"];
    await until(page, "the new page", ...there);
    await pageAtRest(page);
  },
};

/** What a comment on a spec is begun on, by the head and the quote of its box. */
const begun = (page) =>
  atRest(page, "the box for the comment", () =>
    evaluate(page, () => {
      const box = document.querySelector("[data-testid=spec-composer]");
      const quote = box?.querySelector(".todou-spec-composer-quote");
      const [, lines] = /(L[^ ]+) · v/.exec(box?.innerText) ?? [];
      return lines && { lines, quote: quote?.innerText };
    }),
  );

/** What `c` begins one on, which is then given up. */
async function begunByKey(page) {
  await chord(page, "c");
  const got = await begun(page).catch(({ message }) => message);
  await evaluate(page, () =>
    document.querySelector("[aria-label='cancel comment']")?.click(),
  );
  await letGo(page);
  return got;
}

/** What the comment box has once `markdown` is quoted in it. */
const quoteOf = (markdown) =>
  `${markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n")}\n\n`;

const BAR = "[data-selection-action] button";
/** The document of a spec, as it is drawn. */
const DOCUMENT = "[data-testid=annotated-markdown]";
/** Where the bar's button is, once it is in sight and stands still. */
const barOf = (page) =>
  atRest(page, "the bar", () => evaluate(page, middleOf, BAR, "Quote reply"));

async function byBar(page) {
  await click(page, await barOf(page));
  return taken(page);
}

const itemOf = (page) =>
  atRest(page, "the menu", () =>
    evaluate(page, middleOf, "[role=menuitem]", "Quote reply"),
  );

async function openMenu(page) {
  const button = ".todou-comment [aria-label^='Comment actions']";
  await until(page, "the menu's button", middleOf, button, null, true);
  await click(
    page,
    await atRest(page, "the menu's button", () =>
      evaluate(page, middleOf, button, null),
    ),
  );
  return itemOf(page);
}

async function byMenu(page) {
  await click(page, await openMenu(page));
  return taken(page);
}

/** Lets go of what is selected, and has the bar go with it. */
async function letGo(page) {
  await evaluate(page, () => getSelection().removeAllRanges());
  await until(
    page,
    "the bar gone",
    (bar) => document.querySelector(bar) === null,
    BAR,
  );
}

/** Another's comment, higher than the window, once the page has it. */
async function aLongComment(page, at, words) {
  await at.post(Array(40).fill(words).join("\n\n"));
  await until(
    page,
    "the new comment",
    (words) =>
      [...document.querySelectorAll(".todou-comment p")].some(
        (p) => p.textContent === words,
      ),
    words,
  );
  await pageAtRest(page);
}

/** Every pick, up to the first of which something else is quoted. */
const picks = (all) => async (page, at) => {
  await linesAreDrawn(page);
  for (const { wanted, how = byBar, ...pick } of all) {
    if (pick.clicks) {
      const [place] = await placesOf(page, pick.first, pick.first);
      await click(page, { ...place, x: place.x + 6 }, pick.clicks);
    } else await dragOver(page, pick);
    const got = await how(page).catch((error) => String(error.message));
    const want = quoteOf(typeof wanted === "function" ? wanted(at) : wanted);
    if (got !== want) return { ok: false, saw: { got, want } };
    await letGo(page);
  }
  return { ok: true, saw: all.length };
};

const SPANS = {
  module: "src/components/issue/entry-actions-menu.tsx",
  from: "rehypePlugins: [rehypeSourceLines, rehypeSourceSpan]",
  to: "rehypePlugins: [rehypeSourceLines]",
};
const SELECTION = "src/lib/quote-selection.ts";
const NO_REGION = {
  module: "src/components/shared/whole-paragraphs.tsx",
  from: "return useSelectionRegion(null);",
  to: "return () => {};",
};
const TIMELINE = "src/components/timeline/timeline.tsx";
const IN_HAND = "src/lib/in-hand.ts";
const GOES_DOWN = {
  module: TIMELINE,
  from: "if (inHand.current) {",
  to: "if (false) {",
};

async function toEnd(page) {
  await evaluate(page, () =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await pageAtRest(page);
}

/**
 * What three clicks at the first word of a paragraph that `at.say` wrote, and
 * at its last, come to where there is nothing to do with it: all of it, and no
 * bar. Chromium itself stops at the file or the person between the two.
 */
async function takenWhole(page, words, scope = "body") {
  const saw = {};
  for (const word of words)
    for (const place of [`${word} one`, `${word.toLowerCase()}end`]) {
      const [at] = await placesOf(page, place, place, scope);
      await click(page, { ...at, x: at.x + 6 }, 3);
      const { text, hasBar } = await atRest(page, "the selection", () =>
        evaluate(
          page,
          (bar) => ({
            text: String(getSelection()).replace(/\s+/g, " ").trim(),
            hasBar: document.querySelector(bar) !== null,
          }),
          BAR,
        ),
      );
      const isWhole =
        text.startsWith(`${word} one`) &&
        text.endsWith(`${word.toLowerCase()}end.`);
      saw[place] = isWhole && !hasBar ? "whole" : { text, hasBar };
      await evaluate(page, () => getSelection().removeAllRanges());
    }
  return { ok: Object.values(saw).every((is) => is === "whole"), saw };
}

/** The last comment's own menu, in sight. */
const LAST = '.todou-timeline > :last-child [aria-label="Comment actions"]';
async function lastMenu(page) {
  await evaluate(
    page,
    (last) => document.querySelector(last).scrollIntoView({ block: "nearest" }),
    LAST,
  );
  return atRest(page, "the last comment's menu", () =>
    evaluate(page, middleOf, LAST, null),
  );
}

/** Edits the last comment in its place, and says where that is done. */
async function editLast(page) {
  // In a run its pencil comes with the mouse, beside its menu.
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...(await lastMenu(page)),
  });
  await click(
    page,
    await atRest(page, "the pencil", () =>
      evaluate(
        page,
        middleOf,
        '.todou-timeline > :last-child [aria-label="edit comment"]',
        null,
      ),
    ),
  );
  await until(
    page,
    "the editor",
    () => document.activeElement.closest("[data-in-hand]") !== null,
  );
  await page.send("Input.insertText", { text: "Typed. " });
  await pageAtRest(page);
  return () =>
    evaluate(page, () => {
      const { top } = document
        .querySelector("[data-in-hand]")
        .getBoundingClientRect();
      return Math.round(top);
    });
}

const paragraphs = (name, count) =>
  Array.from({ length: count }, (_, i) => `${name} ${i + 1}.`).join("\n\n");

/** Where the paragraph that says `words` is; null while there is none. */
const topOf = (page, words) =>
  evaluate(
    page,
    (words) => {
      const said = [...document.querySelectorAll(".todou-comment p")].find(
        (p) => p.textContent === words,
      );
      return said ? Math.round(said.getBoundingClientRect().top) : null;
    },
    words,
  );
const isSaid = (page, words, is = true) =>
  until(
    page,
    `${words} ${is ? "said" : "gone"}`,
    (words, is) =>
      [...document.querySelectorAll(".todou-comment p")].some(
        (p) => p.textContent === words,
      ) === is,
    words,
    is,
  );

/** Turns the wheel until `words` are `top` from the window's, or to the end. */
async function wheelTo(page, words, top) {
  for (let n = 0; n < 5; n++) {
    const by = words === null ? 20_000 : (await topOf(page, words)) - top;
    if (Math.abs(by) < 1) return;
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 600,
      y: 500,
      deltaX: 0,
      deltaY: by,
    });
    await drawn(page);
    await pageAtRest(page);
    if (words === null) return;
  }
}

/** A comment with room for others to change over it, and a short last one. */
async function aTalk(page, at) {
  const { id } = await at.post(paragraphs("Between", 30));
  await at.post("The last one.");
  await isSaid(page, "The last one.");
  await pageAtRest(page);
  return id;
}

/** As the timeline was until T-1312. */
const TOLD_NOT_TO = {
  module: TIMELINE,
  from: "todou-timeline relative",
  to: "todou-timeline [overflow-anchor:none] relative",
};

/** How far `place` goes with each thing that others do to the first comment. */
async function changesOver(page, at, place) {
  const saw = {};
  const after = async (what, words, is) => {
    await isSaid(page, words, is);
    await pageAtRest(page);
    const now = await place();
    saw[what] = now - was;
    was = now;
  };
  let was = await place();
  await at.edit(at.comment, paragraphs("Longer", 60));
  await after("longer", "Longer 60.");
  await at.edit(at.comment, "Longer no more.");
  await after("shorter", "Longer no more.");
  await at.remove(at.comment);
  await after("gone", "Longer no more.", false);
  return { ok: isStill(saw), saw };
}

/** The window goes by whole pixels, and what is in it is a fraction high. */
const isStill = (moves) =>
  Object.values(moves).every((by) => Math.abs(by) <= 1);

const KEEPS = "src/components/timeline/use-keep-reading.ts";
const NOTHING_KEEPS_IT = {
  module: KEEPS,
  from: "const by = movedBy(seen);",
  to: "const by = 0;",
};
/** As Safari was before 27: the page is not anchored, and says so. */
const DOES_NOT_ANCHOR = `{
  const { supports } = CSS;
  CSS.supports = (...asked) =>
    asked[0] !== "overflow-anchor" && supports.apply(CSS, asked);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("html, html * { overflow-anchor: none !important }");
  document.adoptedStyleSheets = [sheet];
}`;

/** How far the page is from its end, and what New messages lies on. */
const foot = (page) =>
  evaluate(page, () => {
    const { scrollHeight, clientHeight } = document.documentElement;
    const pill = document
      .querySelector(".todou-timeline-new-messages")
      ?.getBoundingClientRect();
    const box = document
      .querySelector("[data-in-hand]")
      ?.getBoundingClientRect();
    return {
      below: Math.round(scrollHeight - clientHeight - scrollY),
      hasPill: pill !== undefined,
      isOnIt:
        pill !== undefined &&
        box !== undefined &&
        pill.top < box.bottom &&
        pill.bottom > box.top,
    };
  });

/** As a handle leaves it: to the end of `to`, or to before its first letter. */
const select = (page, scope, from, to, isBefore = false) =>
  evaluate(
    page,
    (scope, from, to, isBefore) => {
      const texts = document.createTreeWalker(
        document.querySelector(scope),
        NodeFilter.SHOW_TEXT,
      );
      const ends = [];
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        if (ends.length === 0 && text.data.includes(from))
          ends.push(text, text.data.indexOf(from));
        if (ends.length === 2 && text.data.includes(to))
          ends.push(text, text.data.indexOf(to) + (isBefore ? 0 : to.length));
      }
      getSelection().setBaseAndExtent(...ends);
    },
    scope,
    from,
    to,
    isBefore,
  );

/** A finger comes down on the handle at the selection's end. */
async function fingerDown(page) {
  await evaluate(page, () => {
    const at = getSelection().focusNode;
    (at instanceof Element ? at : at.parentElement).dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        composed: true,
        isPrimary: true,
        pointerType: "touch",
      }),
    );
  });
  // What is selected is read a moment after the finger comes down, moved or
  // not, and a drag goes on for longer than that.
  await sleep(600);
}

/**
 * What `user-select` comes to, told as Safari on iOS 27.3 tells it: a property
 * of its own beside the prefixed one and handed down to nothing, where Chrome
 * has the two names for one. It counts as written where the prefixed one is not
 * what is round it.
 */
const AS_ON_IOS_27 = `{
  const real = window.getComputedStyle;
  const elements = new WeakMap();
  const around = (el) => {
    let at = el.assignedSlot ?? el.parentNode;
    while (at && !(at instanceof Element)) at = at.host ?? at.parentNode;
    return at ?? null;
  };
  const prefixedOf = (el) => {
    const rule = el && real.call(window, el).getPropertyValue("user-select");
    return !rule || rule === "auto" ? "text" : rule;
  };
  window.getComputedStyle = (el, pseudo) => {
    const style = real.call(window, el, pseudo);
    elements.set(style, el);
    return style;
  };
  const answer = (name, computed, own) =>
    Object.defineProperty(CSSStyleDeclaration.prototype, name, {
      configurable: true,
      get() {
        const el = elements.get(this);
        return el ? computed(el) : own(this);
      },
      set(value) {
        this.setProperty("user-select", value);
      },
    });
  answer("webkitUserSelect", prefixedOf, (style) =>
    style.getPropertyValue("user-select"));
  answer("userSelect", (el) => {
    const rule = prefixedOf(el);
    return rule === prefixedOf(around(el)) ? "auto" : rule;
  }, () => "");
}`;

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
    // orz takes the paragraph whole once the button is up (UI-786).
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
      "as-the-browser-ends-it": { script: LEFT_AS_IT_IS },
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
      await barOf(page);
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
    // root. It is put there, as this is not WebKit, while the button is down;
    // orz sets it back as it comes up (UI-783).
    name: "three-clicks-as-in-webkit",
    run: async (page) => {
      await linesAreDrawn(page);
      const [at] = await placesOf(page, "the code.", "the code.");
      await click(page, at, 2);
      await mouse(page, "mousePressed", at, 3);
      await evaluate(page, selectTo, "table");
      await mouse(page, "mouseReleased", at, 3);
      await barOf(page);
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
      "left-as-it-is": { script: LEFT_AS_IT_IS },
    },
  },
  {
    // Chromium ends three clicks on the last paragraph past the icon that the
    // next thing opens with, and those on an action at its time (T-1314).
    name: "three-clicks-with-an-icon-or-a-time-next",
    before: async (at) => {
      await at.describe("Its own text.");
      await at.pushSpec("# Design\n");
      at.acted = (await at.post(at.say("Acts"), { kind: "action" })).body;
    },
    run: async (page, at) => {
      const saw = {};
      for (const [words, wanted] of [
        ["own text", "Its own text."],
        ["actsend", at.acted],
      ]) {
        const [place] = await placesOf(page, words, words, "body");
        await click(page, { ...place, x: place.x + 6 }, 3);
        const got = await byBar(page).catch(({ message }) => message);
        saw[words] = got === quoteOf(wanted) ? "quoted" : { got, wanted };
        await letGo(page);
        // The box folds as it is left, and moves the page under the clicks.
        await evaluate(page, () => document.activeElement?.blur());
        await pageAtRest(page);
      }
      return { ok: Object.values(saw).every((is) => is === "quoted"), saw };
    },
    faults: {
      "as-the-browser-ends-it": { script: LEFT_AS_IT_IS },
      "by-where-the-end-is": {
        module: SELECTION,
        from: "return leavesIn(scope, ends).every(",
        to: "return false && leavesIn(scope, ends).every(",
      },
    },
  },
  {
    // A person is a link that cannot be selected, and in it the name that can:
    // at either end of a paragraph three clicks left it out (T-1317).
    name: "three-clicks-with-a-person-at-an-end",
    before: async (at) => {
      at.opens = `${at.mention} Opens one opensend.`;
      at.closes = `Closes one closesend ${at.mention}`;
      await at.post(lines(at.opens, "", at.closes, "", "The end."));
    },
    run: async (page, at) => {
      const saw = {};
      for (const [word, wanted] of [
        ["opensend", at.opens],
        ["Closes one", at.closes],
      ]) {
        const pick = async () => {
          const [place] = await placesOf(page, word, word, "body");
          await click(page, { ...place, x: place.x + 6 }, 3);
          await barOf(page);
        };
        // The name, and not the letters its picture is drawn with.
        const says = wanted.replace(at.mention, `@${at.login}`);
        const copied = await copiedOf(page, pick).catch(
          ({ message }) => message,
        );
        await pick();
        const selected = await evaluate(page, () =>
          String(getSelection()).trim(),
        );
        const quoted = await byBar(page).catch(({ message }) => message);
        if (selected !== says || copied !== says || quoted !== quoteOf(wanted))
          saw[word] = { selected, copied, quoted };
        await letGo(page);
        // The box folds as it is left, and moves the page under the clicks.
        await evaluate(page, () => document.activeElement?.blur());
        await pageAtRest(page);
      }
      return { ok: Object.keys(saw).length === 0, saw };
    },
    faults: { "as-the-browser-ends-it": { script: LEFT_AS_IT_IS } },
  },
  {
    // What three clicks take is put right in the next frame, and on a busy
    // machine the fourth comes before that: it took what the browser had left
    // for its own, and no bar came (T-1316).
    name: "four-clicks-before-the-page-is-drawn",
    before: async (at) => {
      await at.describe("Its own text.");
      await at.pushSpec("# Design\n");
    },
    script: `{
      const { requestAnimationFrame } = window;
      window.requestAnimationFrame = (draw) =>
        window.isBusy
          ? setTimeout(() => requestAnimationFrame(draw), 200)
          : requestAnimationFrame(draw);
    }`,
    run: async (page) => {
      const [place] = await placesOf(page, "own text", "own text", "body");
      await evaluate(page, () => {
        window.isBusy = true;
      });
      await click(page, { ...place, x: place.x + 6 }, 4);
      await evaluate(page, () => {
        window.isBusy = false;
      });
      const got = await byBar(page).catch(({ message }) => message);
      return { ok: got === quoteOf("Its own text."), saw: got };
    },
    faults: { "as-the-browser-ends-it": { script: LEFT_AS_IT_IS } },
  },
  {
    // orz takes a paragraph whole only in a region that a bar may come up
    // over, and there is none for any of these (T-1313).
    name: "three-clicks-in-a-question",
    before: (at) => at.ask(at.say("Asks"), at.say("Tells")),
    run: (page) => takenWhole(page, ["Asks", "Tells"]),
    faults: { "in-no-region": NO_REGION },
  },
  {
    name: "three-clicks-in-a-hover-card",
    before: async (at) => {
      const near = await at.post(at.say("Near"));
      await at.post(`See #${at.card}#comment-${near.id} there.`);
    },
    run: async (page) => {
      const link = await atRest(page, "the link", () =>
        evaluate(
          page,
          middleOf,
          ".todou-comment .orz-markdown a[href*='#comment-']",
          null,
          true,
        ),
      );
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...link,
      });
      const card = "[data-radix-popper-content-wrapper]";
      await until(page, "the card", placeOf, "nearend", "start", false, card);
      return takenWhole(page, ["Near"], card);
    },
    faults: { "in-no-region": NO_REGION },
  },
  {
    name: "three-clicks-on-a-spec",
    before: (at) => at.reviewSpec(at.say("Spec"), at.say("Noted")),
    run: async (page, at, stack) => {
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec`,
      );
      const badge = ".todou-block-comment-trigger";
      await until(page, "the new page", middleOf, badge, null, true);
      await click(
        page,
        await atRest(page, "the note", () =>
          evaluate(page, middleOf, badge, null),
        ),
      );
      const list = ".todou-block-comment-list";
      await until(page, "the notes", placeOf, "notedend", "start", false, list);
      return takenWhole(page, ["Noted"], list);
    },
    faults: { "in-no-region": NO_REGION },
  },
  {
    // One who may not comment has no bar, and the same three clicks.
    name: "three-clicks-for-a-reader",
    as: "reader",
    before: async (at) => {
      await at.describe(at.say("Described"));
      await at.post(at.say("Commented"));
    },
    run: (page) => takenWhole(page, ["Described", "Commented"]),
    faults: {
      "nothing-without-a-comment-box": {
        module: "src/components/timeline/selection-quote.tsx",
        from: "const { available, quote } = useQuoteReply();",
        to: "const { available, quote } = useQuoteReply(); if (!available) return null;",
      },
    },
  },
  {
    name: "three-clicks-on-a-spec-for-a-reader",
    as: "reader",
    before: (at) => at.reviewSpec(at.say("Spec"), at.say("Noted")),
    run: async (page, at, stack) => {
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec`,
      );
      await until(
        page,
        "the new page",
        placeOf,
        "specend",
        "start",
        false,
        "body",
      );
      return takenWhole(page, ["Spec"]);
    },
    faults: {
      "nothing-for-who-may-not-comment": {
        module: "src/components/spec/annotated-markdown.tsx",
        from: "jsxDEV(SelectionAction,",
        to: "jsxDEV(onStage === undefined ? () => null : SelectionAction,",
      },
    },
  },
  {
    // Chromium and WebKit end three clicks at the start of whatever is next,
    // which is on other lines, on none, or gone since (T-1315).
    name: "three-clicks-are-on-their-own-lines",
    before: (at) => at.pushSpec(documentOf(true)),
    run: async (page, at, stack) => {
      const open = async (search, word) => {
        await page.navigate(
          `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec${search}`,
        );
        const isThere = [placeOf, word, "start", false, DOCUMENT];
        await until(page, "the new page", ...isThere);
        await pageAtRest(page);
      };
      await open("", "plainend");
      const saw = await linesSaid(page, {
        plainend: "L3",
        headedend: "L5",
        itemaend: "L7",
        // Of what is under it nothing is picked, nor is it to be marked.
        itembend: "L8:3–20",
        itemcend: "L9",
        itemdend: "L10",
        codedend: "L12",
        lineaend: "L15",
        linebend: "L16",
        cellbend: "L21:11–18",
        ruledend: "L23",
      });
      const [place] = await placesOf(page, "plainend", "plainend", DOCUMENT);
      await click(page, { ...place, x: place.x + 6 }, 3);
      await click(
        page,
        await atRest(page, "the bar", () =>
          evaluate(page, middleOf, BAR, null),
        ),
      );
      const { lines, quote } = await begun(page);
      if (lines !== "L3" || quote !== "Plain **one** and plainend.")
        saw.begun = { lines, quote };
      await at.pushSpec(documentOf(false));
      await open("?v=2&compare=1&view=rendered", "leftend");
      Object.assign(
        saw,
        await linesSaid(page, { leftend: "L29", aboveend: "L31" }),
      );
      return { ok: Object.keys(saw).length === 0, saw };
    },
    faults: {
      "by-where-the-end-is": {
        module: "src/components/spec/annotated-markdown.tsx",
        from: "pickedIn(container, ends)",
        to: "null",
      },
      "with-the-items-under-it": {
        module: "src/components/spec/annotated-markdown.tsx",
        from: "if (node === el) return loc;",
        to: "return loc;",
      },
      "with-what-is-folded": {
        module: SELECTION,
        from: "&& isDrawn(leaf)",
        to: "",
      },
    },
  },
  {
    // No bar comes to a mouse in the source, but `c` takes what is selected.
    name: "three-clicks-in-the-source-are-on-their-own-line",
    before: async (at) => {
      await at.pushSpec(documentOf(true));
      await at.pushSpec(documentOf(false));
    },
    run: async (page, at, stack) => {
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec?v=2&compare=1&view=source`,
      );
      const file = "diffs-container";
      await until(
        page,
        "the new page",
        placeOf,
        "leftend",
        "start",
        false,
        file,
      );
      await pageAtRest(page);
      const saw = {};
      // The first is a line that is gone, over the one that took its place.
      for (const [word, wanted] of [
        [
          "changedend",
          { lines: "L27", quote: "Changed one, then changedend." },
        ],
        ["leftend", { lines: "L29", quote: "Left one leftend." }],
        ["aboveend", { lines: "L31", quote: "Above one aboveend." }],
      ]) {
        const [place] = await placesOf(page, word, word, file);
        await click(page, { ...place, x: place.x + 6 }, 3);
        const got = await begunByKey(page);
        if (JSON.stringify(got) !== JSON.stringify(wanted)) saw[word] = got;
      }
      return { ok: Object.keys(saw).length === 0, saw };
    },
    faults: {
      "by-where-the-end-is": {
        module: "src/lib/source-passages.ts",
        from: "pickedIn(document.body, ends, root) ?? ends",
        to: "ends",
      },
    },
  },
  {
    // A comment stands in a slot between the lines, and the lines are in the
    // shadow root: where three clicks end was told the wrong way round (T-1316).
    name: "three-clicks-in-a-comment-between-the-lines",
    before: IN_THE_SOURCE.before,
    run: async (page, at, stack) => {
      const saw = {};
      const look = async (word) => {
        const last = `${word.toLowerCase()}end`;
        for (const words of [`${word} one`, `then ${last}`, last]) {
          const [place] = await placesOf(page, words, words, "diffs-container");
          const text = await copiedOf(page, async () => {
            await click(page, { ...place, x: place.x + 6 }, 3);
            await drawn(page);
          });
          const isWhole =
            text.startsWith(`${word} one`) && text.endsWith(`${last}.`);
          if (!isWhole) saw[words] = text;
          await evaluate(page, () => getSelection().removeAllRanges());
        }
      };
      await IN_THE_SOURCE.first(page, at, stack);
      await look("Early");
      await IN_THE_SOURCE.second(page, at, stack);
      await look("Later");
      await look("Lower");
      return { ok: Object.keys(saw).length === 0, saw };
    },
    faults: { "left-as-it-is": { script: LEFT_AS_IT_IS } },
  },
  {
    name: "a-drag-between-a-comment-and-the-lines",
    before: IN_THE_SOURCE.before,
    run: async (page, at, stack) => {
      const saw = {};
      const look = async (first, last, wanted) => {
        for (const backwards of [false, true]) {
          const [from, to] = await placesOf(
            page,
            first,
            last,
            "diffs-container",
          );
          await (backwards ? drag(page, to, from) : drag(page, from, to));
          await drawn(page);
          const got = await begunByKey(page);
          if (JSON.stringify(got) !== JSON.stringify(wanted))
            saw[`${first}, ${backwards ? "up" : "down"}`] = got;
        }
      };
      const left = { lines: "L29", quote: "Left one leftend." };
      await IN_THE_SOURCE.first(page, at, stack);
      await look("Left one", "earlyend", left);
      await look("Early one", "aboveend", {
        lines: "L31–33",
        quote: "Gone one goneend.\n\nAbove one aboveend.",
      });
      await IN_THE_SOURCE.second(page, at, stack);
      await look("Left one", "laterend", left);
      const above = { lines: "L31", quote: "Above one aboveend." };
      await look("then laterend", "aboveend", above);
      await look("Later one", "Lower one", above);
      return { ok: Object.keys(saw).length === 0, saw };
    },
    faults: {
      "in-the-order-of-the-document": {
        module: "src/lib/source-passages.ts",
        from: "from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_PRECEDING",
        to: "false",
      },
      "from-a-line-alone": {
        module: "src/lib/source-passages.ts",
        from: "over.collapsed) return null;",
        to: "over.collapsed || !shadow.contains(over.startContainer)) return null;",
      },
      "with-the-comments": {
        module: "src/lib/source-passages.ts",
        from: "pickedIn(document.body, ends, root)",
        to: "pickedIn(document.body, ends)",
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
      await click(page, await barOf(page));
      const before = await evaluate(
        page,
        () => document.querySelectorAll(".todou-comment").length,
      );
      await page.send("Input.insertText", { text: "Yes." });
      await click(
        page,
        await atRest(page, "Comment", () =>
          evaluate(page, middleOf, ".todou-composer button", "Comment"),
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
      await drawn(page);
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
    // Something new at the end of the card, which the page goes down to for a
    // reader who is there: not with the words they are about to quote (T-1309).
    name: "a-comment-comes-to-the-selection",
    run: async (page, at) => {
      await dragOver(page, { first: "last words" });
      await barOf(page);
      const place = () => evaluate(page, placeOf, "last words", "start");
      const was = await place();
      await aLongComment(page, at, "A long one.");
      const is = await place();
      const hasPill = await evaluate(
        page,
        middleOf,
        ".todou-timeline-new-messages",
        "New messages",
      );
      const got = await byBar(page).catch(({ message }) => message);
      // They are not at its end any more, so the next moves nothing either.
      const left = await atRest(page, "the words", place);
      await aLongComment(page, at, "Another long one.");
      const after = await place();
      return {
        ok:
          is.y === was.y &&
          hasPill !== null &&
          got === quoteOf("last words") &&
          after.y === left.y,
        saw: { was, is, hasPill, got, left, after },
      };
    },
    faults: { "goes-down-to-it": GOES_DOWN },
  },
  {
    name: "a-comment-comes-under-the-drag",
    run: async (page, at) => {
      const [from, to] = await placesOf(page, "last words", "last words");
      const middle = { ...from, x: (from.x + to.x) / 2 };
      await mouse(page, "mousePressed", from);
      await mouse(page, "mouseMoved", middle);
      await aLongComment(page, at, "A long one.");
      await mouse(page, "mouseMoved", to);
      await mouse(page, "mouseReleased", to);
      const got = await byBar(page).catch(({ message }) => message);
      return { ok: got === quoteOf("last words"), saw: { got } };
    },
    faults: { "goes-down-to-it": GOES_DOWN },
  },
  {
    // Nor from under the hands of somebody who edits (T-1311); and what says
    // that it is there does not lie on what they write.
    name: "a-comment-comes-to-an-edit",
    run: async (page, at) => {
      const place = await editLast(page);
      // Where New messages is to stand, but for this.
      await toEnd(page);
      const was = await place();
      await aLongComment(page, at, "A long one.");
      const saw = { was, is: await place(), ...(await foot(page)) };
      return { ok: saw.is === was && saw.hasPill && !saw.isOnIt, saw };
    },
    faults: {
      "goes-down-to-it": GOES_DOWN,
      "lies-on-it": {
        module: "src/components/timeline/new-messages.tsx",
        from: "if (by !== 0)",
        to: "if (false)",
      },
    },
  },
  {
    // On a card that is all on the screen, what is above its timeline too.
    name: "a-comment-comes-to-the-title",
    place: { width: 1280, height: 2_600 },
    run: async (page, at) => {
      await click(
        page,
        await atRest(page, "the title's pencil", () =>
          evaluate(page, middleOf, '[aria-label="edit title"]', null),
        ),
      );
      await until(
        page,
        "the title's field",
        () => document.activeElement.getAttribute("aria-label") === "Title",
      );
      await aLongComment(page, at, "A long one.");
      await aLongComment(page, at, "Another long one.");
      const saw = await evaluate(page, () => ({
        y: scrollY,
        top: Math.round(document.activeElement.getBoundingClientRect().top),
      }));
      const { below } = await foot(page);
      return { ok: saw.y === 0 && saw.top > 0 && below > 1, saw };
    },
    faults: {
      "the-timeline-alone": {
        module: TIMELINE,
        from: "page?.current ?? listRef.current",
        to: "listRef.current",
      },
    },
  },
  {
    // The editor is lower than the comment, so that the page comes up at its
    // end, and a browser with nothing of the timeline to anchor the page by
    // would have it down again. It has to be a long one: the editor is much too
    // high until it has measured its lines.
    name: "a-comment-comes-to-an-edit-that-made-the-page-shorter",
    rewrite: NOTHING_KEEPS_IT,
    run: async (page, at) => {
      const line = `Of a tall one, ${"which goes on for a while, ".repeat(3)}`;
      const lines = [...Array(4).fill("# Tall"), ...Array(18).fill(line)];
      await at.post(lines.join("\n"));
      await until(
        page,
        "the tall one",
        () => document.querySelectorAll(".todou-comment p br").length >= 17,
      );
      await toEnd(page);
      const high = await evaluate(page, () => scrollY);
      const place = await editLast(page);
      const was = await place();
      const low = await evaluate(page, () => scrollY);
      await aLongComment(page, at, "A long one.");
      const is = await place();
      return { ok: low < high && is === was, saw: { high, low, was, is } };
    },
    faults: { "the-browser-has-it-back": TOLD_NOT_TO },
  },
  {
    // What is open or has the keyboard on it stays as well, and a button that
    // only got the focus back does not keep the page.
    name: "a-comment-comes-to-a-menu-and-the-keyboard",
    run: async (page, at) => {
      const press = async (key, code) => {
        for (const type of ["keyDown", "keyUp"])
          await page.send("Input.dispatchKeyEvent", {
            type,
            key,
            code: key,
            windowsVirtualKeyCode: code,
            ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
          });
      };
      const isOn = (last) => document.activeElement.matches(last);
      const saw = {};
      const comes = async (to) => {
        await toEnd(page);
        await aLongComment(page, at, `One for ${to}.`);
        saw[to] = (await foot(page)).below > 1;
      };
      // By the keyboard alone, back from the comment box.
      await click(
        page,
        await atRest(page, "the comment box", () =>
          evaluate(page, middleOf, ".todou-composer .cm-content", null),
        ),
      );
      await press("Escape", 27);
      for (let n = 0; n < 12 && !(await evaluate(page, isOn, LAST)); n++) {
        await page.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
          modifiers: 8,
        });
        await drawn(page);
      }
      if (!(await evaluate(page, isOn, LAST)))
        throw new Error("the keyboard never got there");
      await comes("keyboard");
      const onOneMore = async (words) => {
        await at.post(words);
        await until(
          page,
          words,
          (words) =>
            document
              .querySelector(".todou-timeline > :last-child")
              .textContent.includes(words),
          words,
        );
        await click(page, await lastMenu(page));
        await itemOf(page);
      };
      await onOneMore("A short one.");
      await comes("menu");
      await press("Escape", 27);
      await onOneMore("Another short one.");
      await press("Escape", 27);
      await until(page, "the focus back", isOn, LAST);
      await comes("nothing");
      return { ok: saw.keyboard && saw.menu && !saw.nothing, saw };
    },
    faults: {
      "the-keyboard-is-nowhere": {
        module: IN_HAND,
        from: "at === wentTo",
        to: "false",
      },
      "a-menu-is-nothing": {
        module: IN_HAND,
        from: "if (hasWordsSelected()) return true;",
        to: "return hasWordsSelected() || inHandOf(page).length > 0;",
      },
      "wherever-the-focus-is": {
        module: IN_HAND,
        from: "at === wentTo",
        to: "true",
      },
    },
  },
  {
    // Others change an earlier comment, and neither what is written nor what
    // is read goes from where it is (T-1312).
    name: "a-comment-over-an-edit-changes",
    run: async (page, at) => {
      const between = await aTalk(page, at);
      const place = await editLast(page);
      await toEnd(page);
      const { saw } = await changesOver(page, at, place);
      // One that is in sight over the editor, and first in the window.
      const was = await place();
      await at.edit(between, paragraphs("Between", 50));
      await isSaid(page, "Between 50.");
      await pageAtRest(page);
      saw.inSight = (await place()) - was;
      return { ok: isStill(saw), saw };
    },
    faults: { "nothing-more-is-done": NOTHING_KEEPS_IT },
  },
  {
    name: "the-comment-that-is-read-changes",
    run: async (page, at) => {
      const between = await aTalk(page, at);
      const saw = {};
      const changes = async (to, last, words) => {
        const was = await topOf(page, words);
        await at.edit(between, to);
        await isSaid(page, last);
        await pageAtRest(page);
        saw[last] = (await topOf(page, words)) - was;
      };
      // At the end, all that is in sight stays, and grows out at the top.
      await wheelTo(page, null);
      await changes(paragraphs("Between", 50), "Between 50.", "The last one.");
      // Within it, by the paragraph, whatever came in before that.
      await wheelTo(page, "Between 20.", 120);
      await changes(
        `${paragraphs("New", 8)}\n\n${paragraphs("Between", 50)}`,
        "New 8.",
        "Between 20.",
      );
      return { ok: isStill(saw), saw };
    },
    faults: {
      "nothing-more-is-done": NOTHING_KEEPS_IT,
      "by-the-element-alone": {
        module: KEEPS,
        from: "el.textContent === words",
        to: "true",
      },
      "the-end-is-nowhere": {
        module: KEEPS,
        from: "const last = atEnd()",
        to: "const last = false",
      },
    },
  },
  {
    name: "a-comment-changes-where-the-browser-does-not-anchor",
    script: DOES_NOT_ANCHOR,
    run: async (page, at) => {
      await aTalk(page, at);
      await wheelTo(page, "Between 20.", 120);
      return changesOver(page, at, () => topOf(page, "Between 20."));
    },
    faults: { "nothing-keeps-it": NOTHING_KEEPS_IT },
  },
  {
    // Nor is it to be left to the timeline where a browser anchors the page:
    // that does so while the reader is scrolling as well.
    name: "a-comment-changes-and-the-browser-alone-sees-to-it",
    rewrite: NOTHING_KEEPS_IT,
    run: async (page, at) => {
      await aTalk(page, at);
      await wheelTo(page, "Between 20.", 120);
      return changesOver(page, at, () => topOf(page, "Between 20."));
    },
    faults: {
      "told-not-to": TOLD_NOT_TO,
      "by-the-head-of-the-run": {
        module: "src/components/timeline/timeline-run.tsx",
        from: " [overflow-anchor:none]",
        to: "",
      },
    },
  },
  {
    // The older comments come in over the fold, and who came up to that from
    // the end stays with what is below it (T-30).
    name: "load-more-from-below",
    // Without a mouse at work a page is never idle here, and that is when the
    // comments are drawn.
    script: "window.requestIdleCallback = undefined;",
    run: async (page, at) => {
      for (let n = 1; n <= 110; n++) await at.post(`Said ${n}.`);
      await page.send("Page.reload");
      await until(page, "the new page", () =>
        document.body.textContent.includes("Said 110."),
      );
      const button = () =>
        [...document.querySelectorAll("button")].find((el) =>
          el.textContent.includes("Load more"),
        );
      await until(
        page,
        "the new page's fold",
        (find) => {
          const fold = new Function(`return (${find})()`)();
          return fold && document.querySelector("[data-unfilled]") === null;
        },
        button.toString(),
      );
      await pageAtRest(page);
      // The newest fifty are below it.
      await wheelTo(page, "Said 61.", 300);
      const was = await topOf(page, "Said 61.");
      await evaluate(
        page,
        (find) => new Function(`return (${find})()`)().click(),
        button.toString(),
      );
      await isSaid(page, "Said 60.");
      await pageAtRest(page);
      const is = await topOf(page, "Said 61.");
      return { ok: isStill({ by: is - was }), saw: { was, is } };
    },
    faults: {
      "with-what-is-above": {
        module: TIMELINE,
        from: "seam.current = blockTop",
        to: "seam.current = 1e9 + blockTop",
      },
    },
  },
  {
    // The page still goes down for a reader who writes, a caret in a field and
    // what is selected in one being no words of the page.
    name: "a-comment-comes-to-a-writer",
    run: async (page, at) => {
      await evaluate(page, () => {
        const field = document.createElement("input");
        field.style.cssText = "position: fixed; top: 0; left: 0";
        document.body.append(field);
      });
      const saw = [];
      for (const box of [".todou-composer .cm-content", "body > input"]) {
        // A press, as the page stays at its end by itself until there is one.
        await click(
          page,
          await atRest(page, box, () => evaluate(page, middleOf, box, null)),
        );
        await page.send("Input.insertText", { text: "Words" });
        await evaluate(
          page,
          (find) => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            if (document.activeElement.localName === "input") return;
            const view = new Function(`return (${find})()`)();
            view.dispatch({ selection: { anchor: 0, head: 5 } });
          },
          composer.toString(),
        );
        await aLongComment(page, at, `One for ${box}.`);
        saw.push(
          await evaluate(page, () => {
            const { scrollHeight, clientHeight } = document.documentElement;
            return Math.round(scrollHeight - clientHeight - scrollY);
          }),
        );
      }
      return { ok: saw.every((below) => below <= 1), saw };
    },
    faults: {
      "a-field-is-of-the-page": {
        module: SELECTION,
        from: "textarea, [contenteditable=true]",
        to: "textarea",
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
      await pick();
      await tap(page, await barOf(page));
      const bar = await taken(page);
      await evaluate(page, () => document.activeElement?.blur());
      await pick();
      await barOf(page);
      await tap(
        page,
        await atRest(page, "the comment's time", () =>
          evaluate(page, middleOf, ".todou-comment .todou-entry-time", null),
        ),
      );
      await tap(page, await itemOf(page));
      const menu = await taken(page);
      const wanted = quoteOf("**words here** and");
      return { ok: bar === wanted && menu === wanted, saw: { bar, menu } };
    },
    faults: { "not-told-where-it-is-from": SPANS },
  },
  {
    // iOS 27.3 tells of a selection's handle with a finger that goes down, and
    // never of its going up (T-1318). The handle is the platform's own, so what
    // it does is done here: the finger, and then the selection.
    name: "a-handle-that-is-not-told-to-be-let-go",
    place: PHONE,
    before: (at) => at.pushSpec(documentOf(true)),
    run: async (page, at, stack) => {
      const said = (what) =>
        atRest(page, what, () =>
          evaluate(
            page,
            (bar) => document.querySelector(bar)?.innerText.trim(),
            BAR,
          ),
        ).catch(({ message }) => message);
      const saw = {};
      // Over the end of the comment there is nothing to quote.
      await select(
        page,
        ".todou-timeline",
        "The last words",
        "The next comment",
      );
      await fingerDown(page);
      await select(page, ".todou-timeline", "The last words", "of it");
      saw.comment = await said("the bar over the comment");
      await page.navigate(
        `${stack.webUrl}/projects/${SLUG}/issues/${at.card}/spec`,
      );
      const isThere = [placeOf, "codedend", "start", true, DOCUMENT];
      await until(page, "the new page", ...isThere);
      await pageAtRest(page);
      await select(page, DOCUMENT, "Coded", "one");
      saw.before = await said("the bar over the document");
      await fingerDown(page);
      await select(page, DOCUMENT, "Coded", "codedend");
      saw.after = await until(
        page,
        "the lines of what is selected now",
        (bar, was) => {
          const is = document.querySelector(bar)?.innerText.trim();
          return is !== was && is;
        },
        BAR,
        saw.before,
      ).catch(({ message }) => message);
      const wanted = {
        comment: "Quote reply",
        before: "Comment L12:1–9",
        after: "Comment L12:1–18",
      };
      return { ok: JSON.stringify(saw) === JSON.stringify(wanted), saw };
    },
    faults: {
      // As the bar was before: what is selected under a finger was not looked at.
      "waits-for-the-finger": {
        script: `{
          let isDown = false;
          addEventListener("pointerdown", () => { isDown = true; }, true);
          addEventListener("pointerup", () => { isDown = false; }, true);
          addEventListener("selectionchange", (event) => {
            if (isDown) event.stopImmediatePropagation();
          }, true);
        }`,
      },
    },
  },
  {
    // Let go a little under the last line of a comment, a handle leaves the end
    // before the first word of the next one. On iOS 27.3 what stands between
    // the two said `auto`, and was taken for something picked there (T-1319).
    name: "a-handle-let-go-under-the-last-line",
    place: PHONE,
    script: AS_ON_IOS_27,
    run: async (page) => {
      await select(page, ".todou-timeline", "The last words", "words");
      await fingerDown(page);
      await select(page, ".todou-timeline", "The last words", "The next", true);
      // Until it has been read, the bar is that of the words before.
      await sleep(600);
      const under = await barOf(page)
        .then(async (at) => {
          await tap(page, at);
          return taken(page);
        })
        .catch(({ message }) => message);
      // A word of the next comment as well is more than there is to quote.
      await evaluate(page, () => document.activeElement?.blur());
      await select(page, ".todou-timeline", "The last words", "The next");
      await sleep(600);
      const past = await evaluate(
        page,
        (bar) => document.querySelector(bar) !== null,
        BAR,
      );
      return {
        ok: under === quoteOf("The last words of it.") && !past,
        saw: { under, past },
      };
    },
    faults: {
      "what-says-auto-is-taken-for-picked": {
        module: "@orz_ui_components_selection-action.js",
        from: 'rule === "auto" && isAutoWritten(el)',
        to: 'rule === "auto"',
      },
    },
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
  const { id: reader } = await send("POST", "/agents", {
    login: "newcomer",
    display_name: "newcomer",
  });
  await send("POST", `/projects/${SLUG}/members`, {
    login: "newcomer",
    role: "reader",
  });
  const { token } = await send("POST", `/agents/${reader}/tokens`, {
    name: "smoke",
  });
  const other = await send("POST", issues, {
    title: "A card of another name",
    body: "",
  });
  // One for each run: what a run writes on its card comes to every page that
  // shows it, and those are in the middle of runs of their own.
  const cardOf = async () => {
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
    const comments = `${issues}/${card.number}/comments`;
    const post = (body, more) => send("POST", comments, { body, ...more });
    const edit = (id, body) => send("PATCH", `${comments}/${id}`, { body });
    const remove = (id) => send("DELETE", `${comments}/${id}`);
    const describe = (text) =>
      send("PATCH", `${issues}/${card.number}`, { body: text });
    /** A paragraph with a file and a person between its first word and its last. */
    const say = (word) =>
      `${word} one [notes.txt](${note}) and @${me.login} then ${word.toLowerCase()}end.`;
    const ask = (question, description) =>
      post("To settle.", {
        component: {
          type: "questions",
          questions: [
            {
              question,
              options: [{ label: "This way", description }, { label: "That" }],
            },
          ],
        },
      });
    const pushSpec = (body) =>
      send("POST", `${issues}/${card.number}/spec/push`, {
        files: [{ path: "design.md", body }],
      });
    /** What is said of a version, by the line it is said of. */
    const noteSpec = (version, said) =>
      send("POST", `${issues}/${card.number}/spec/reviews`, {
        version,
        verdict: "comment",
        comments: Object.entries(said).map(([line, body]) => ({
          anchor: {
            path: "design.md",
            version,
            line_start: Number(line),
            line_end: Number(line),
          },
          body,
        })),
      });
    /** A document of one paragraph, and what is said of it. */
    const reviewSpec = async (paragraph, said) => {
      await pushSpec(`# Design\n\n${paragraph}\n\nThe end.\n`);
      await noteSpec(1, { 3: said });
    };
    const { id, body } = await post(
      BODY.replace("{card}", `#${other.number}`)
        .replace("{me}", me.login)
        .replaceAll("{note}", note)
        .replaceAll("{pic}", pic),
    );
    await post("The next comment.");
    const [ref] = /\[#\d+\]\([^)]+\)/.exec(body) ?? [];
    const [file, kept] = /\[notes\.txt\]\(([^)]+)\)/.exec(body) ?? [];
    const [mention] = /\[@[^\]]+\]\([^)]+\)/.exec(body) ?? [];
    if ([ref, file, mention].includes(undefined))
      throw new Error(`no reference, no file or no mention in ${body}`);
    return {
      card: card.number,
      comment: id,
      login: me.login,
      post,
      edit,
      remove,
      describe,
      say,
      ask,
      pushSpec,
      noteSpec,
      reviewSpec,
      body,
      ref,
      file,
      note: kept,
      mention,
    };
  };
  return { cookie, token, cardOf };
}

async function once(browser, stack, { cookie, token, cardOf }, test, fault) {
  const at = await cardOf();
  await test.before?.(at);
  const isReader = test.as === "reader";
  const context = await browser.newContext();
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 1, ...(test.place ?? DESK) },
      cookie: isReader
        ? undefined
        : {
            name: cookie.split("=")[0],
            value: cookie.slice(cookie.indexOf("=") + 1),
            url: stack.webUrl,
          },
      scripts: [test.script, fault?.script].filter(Boolean),
    });
    if (isReader) {
      await page.send("Network.enable");
      await page.send("Network.setExtraHTTPHeaders", {
        headers: { authorization: `Bearer ${token}` },
      });
    }
    const rewrites = [test.rewrite, fault?.module && fault]
      .filter(Boolean)
      .map((rewrite) => ({ ...rewrite }));
    if (rewrites.length > 0) await rewriteModules(page, rewrites);
    await page.navigate(`${stack.webUrl}/projects/${SLUG}/issues/${at.card}`);
    for (const end = Date.now() + 30_000; ; await sleep(60)) {
      const isDrawn = await evaluate(
        page,
        (isReader) => {
          const body = document.querySelector(".todou-comment .orz-markdown");
          return (
            document.fonts.status === "loaded" &&
            document.querySelectorAll(".todou-comment").length >= 2 &&
            body.querySelector("[data-ref-chip]") !== null &&
            body.querySelector("diffs-container") !== null &&
            body.querySelector("[data-slot=content-loading]") === null &&
            (isReader ||
              document.querySelector(".todou-composer .cm-content") !== null)
          );
        },
        isReader,
      ).catch(() => false);
      if (isDrawn) break;
      if (Date.now() > end) throw new Error("the card was never drawn");
    }
    await pageAtRest(page);
    const unmade = (isUnmade) => {
      const { module } =
        rewrites.find(({ applied }) => isUnmade(applied)) ?? {};
      if (module) throw new Error(`not in ${module} any more`);
    };
    unmade((applied) => applied === false);
    const result = await test.run(page, at, stack);
    // By now the page of the spec as well, which a case goes on to.
    unmade((applied) => !applied);
    return result;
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
