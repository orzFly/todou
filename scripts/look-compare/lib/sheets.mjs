/**
 * The rules of `projects/web/src/css`, one by one, and the page's own answer to
 * which of them an element was drawn with.
 *
 * Read from the source and not from the build: the build merges neighbours
 * that say the same thing into one rule, and there one part would pass for the
 * other. Each is written into the page again with a property of its own that
 * draws nothing, and an element that has the property was hit: the engine
 * weighs the media, container and style queries and the state it was forced
 * into. (Chromium's own rule usage says the same, and makes every change of a
 * state fifteen times slower.)
 */
import { join } from "node:path";
import {
  classesOf,
  outOfReach,
  sheetFiles,
  sheetRules,
  splitTop,
} from "../../../projects/web/test/look-css.ts";

/**
 * Every rule of every sheet: `{ sheet, selector, conditions, key }`, a list
 * taken apart into its selectors, since one that is never hit hides behind the
 * others. `key` is how a unit's file names a rule that a test covers. Throws
 * for a rule that a skin could not reach: what is compared here is only worth
 * something for a skin where every rule is in its place.
 */
export async function readSheets(root) {
  const web = join(root, "projects/web");
  const sheets = sheetFiles(web);
  const written = await sheetRules(web, sheets);
  const stray = outOfReach(written);
  if (stray.length > 0) {
    throw new Error(
      `src/css draws what a skin cannot win over:\n${stray.join("\n")}`,
    );
  }
  const rules = new Map();
  for (const rule of written) {
    const { sheet } = rule;
    // `@supports` holds wherever this runs, and its rule repeats the one ahead.
    const conditions = rule.conditions.filter((c) => c.kind !== "supports");
    for (const selector of splitTop(rule.selector)) {
      const key = [
        selector,
        ...conditions.map((c) => `@${c.kind} ${c.query}`),
      ].join(" ");
      rules.set(`${sheet} ${key}`, { sheet, selector, conditions, key });
    }
  }
  return {
    rules: [...rules.values()],
    /** Sheet names by class, for telling which sheet a page shows. */
    classes: new Map([...sheets].map(([name, css]) => [name, classesOf(css)])),
  };
}

const STATE = /:(?:hover|focus-visible|focus-within|focus|active)\b/g;
const hasState = (selector) => selector.search(STATE) >= 0;
/** A state with no more said of its element: `.x > :hover`. */
const ALONE_IN_A_STATE = new RegExp(
  `((?:^|[\\s>+~]))(?:${STATE.source})+(?=$|[\\s>+~])`,
  "g",
);
const STATES_AHEAD = new RegExp(`^(?:${STATE.source})+`);

/**
 * `selector` for an element in any state. What a state narrows inside of
 * `:not()` or widens inside of `:is()` is left out with it: taking the state
 * alone out of `.x:not(:hover, [data-on])` leaves a list that no browser
 * reads, and out of `.x:not(.y:hover)` one that passes over every `.y`.
 *
 * `behind`: `selector` is the rest of an element that something is said of
 * already, so that nothing left of it is no `*`: `.x*` is a syntax error, and
 * the page throws at it (T-1228).
 */
export function inAnyState(selector, behind = false) {
  const bare = (text) =>
    text.replace(ALONE_IN_A_STATE, "$1*").replace(STATE, "");
  const open = /:(not|is|where|has)\(/.exec(selector);
  if (!open) return bare(selector);
  const from = open.index + open[0].length;
  let to = from;
  for (let depth = 1; depth > 0; to++) {
    if (selector[to] === undefined) throw new Error(`no ) in ${selector}`);
    if (selector[to] === "\\") to++;
    else if (selector[to] === "(") depth++;
    else if (selector[to] === ")") depth--;
  }
  const list = splitTop(selector.slice(from, to - 1));
  const [, name] = open;
  const kept =
    name === "not"
      ? list.filter((one) => !hasState(one))
      : list.map((one) => inAnyState(one));
  const before = bare(selector.slice(0, open.index));
  const alone = (before === "" ? !behind : /[\s>+~]$/.test(before)) ? "*" : "";
  const inner = kept.length > 0 ? `:${name}(${kept.join(", ")})` : alone;
  // A state right behind the bracket is of the same element.
  const rest = selector.slice(to).replace(STATES_AHEAD, "");
  return `${before}${inner}${inAnyState(rest, true)}`;
}

/** The names of classes as a build writes them. */
export const shorten = (css, shortNames) =>
  css.replace(
    /(?<=\.|::highlight\()[a-z][\w-]*/g,
    (name) => shortNames[name] ?? name,
  );

/**
 * What the page needs to try each rule: `css` to insert, `where` the elements
 * it may hit, whatever state they are in, `element` its pseudo-element, and
 * `state` whether it asks for one.
 */
export function probesOf(rules, shortNames) {
  return rules.map((rule, id) => {
    const selector = shorten(rule.selector, shortNames);
    const [, bare, element = ""] = /^(.*?)(::[\w-]+)?$/.exec(selector);
    const open = rule.conditions.map((c) => `@${c.kind} ${c.query}{`).join("");
    return {
      id,
      css:
        `@property --look-compare-${id}{syntax:"*";inherits:false}` +
        `${open}${selector}{--look-compare-${id}:1}${"}".repeat(rule.conditions.length)}`,
      where: inAnyState(bare) || "*",
      element,
      state: hasState(bare),
    };
  });
}

/** What the pointer and the keyboard act on, for a rule that does not say. */
export const FOCUSABLE =
  ":is(a[href],button,input,select,textarea,summary,[tabindex])";

/**
 * What the rules hang a state on, in whatever state it is: `.todou-x a` for
 * `.todou-x a:hover`, and for `.todou-x:has(a:hover)` too.
 */
export function statefulParts(rules, shortNames) {
  const found = new Set();
  for (const { selector } of rules) {
    for (const { index } of selector.matchAll(STATE)) {
      let bare = "";
      let rest = upToState(selector.slice(0, index));
      if (/:has\((?:[^()]*,)?\s*$/.test(rest)) rest += FOCUSABLE;
      else if (/[\s>+~]$/.test(rest)) rest += "*";
      // Out of each bracket still open here, the innermost first.
      for (;;) {
        const open = unclosed(rest);
        const inner = splitTop(rest.slice(open + 1)).at(-1) ?? "";
        bare = [inner, bare].filter(Boolean).join(" ");
        if (open < 0) break;
        const [outer, name] = [
          rest.slice(0, open).replace(/:[\w-]+$/, ""),
          /[\w-]+$/.exec(rest.slice(0, open))?.[0],
        ];
        // The state is on what is inside; anywhere else on the element
        // itself, or on another that the brackets name by themselves.
        if (name !== "has" && bare !== "") break;
        rest = outer;
      }
      if (/[.#[]/.test(bare)) found.add(shorten(bare, shortNames));
    }
  }
  return [...found];
}

/** `inAnyState` of a selector cut off at a state, some of its brackets open. */
function upToState(text) {
  const open = unclosed(text);
  if (open < 0) return inAnyState(text);
  const name = text.slice(0, open).search(/:[\w-]+$/);
  return `${upToState(text.slice(0, name))}${text.slice(name, open + 1)}${inAnyState(text.slice(open + 1))}`;
}

/** Where the last bracket that is opened and not closed stands, or -1. */
function unclosed(text) {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i - 1] === "\\") continue;
    if (text[i] === ")") depth++;
    else if (text[i] === "(" && depth-- === 0) return i;
  }
  return -1;
}

/**
 * Every test that a stylesheet makes of an attribute, by the attribute's name:
 * `{ "data-level": ['[data-level="3"]'], disabled: ["[disabled]"] }`. An
 * attribute it never asks for draws nothing.
 */
export function attributeTests(css) {
  const found = {};
  for (const [test, name] of css.matchAll(
    /(?<!\\)\[([a-z][\w-]*)(?:[~|^$*]?=(?:"[^"]*"|'[^']*'|[\w-]+)\s*[is]?)?\]/g,
  )) {
    if (name === "class" || name === "style") continue;
    found[name] ??= new Set();
    found[name].add(test);
  }
  return Object.fromEntries(
    Object.entries(found).map(([name, tests]) => [name, [...tests].sort()]),
  );
}
