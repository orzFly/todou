import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * A production build gives todou's own classes short names, as `orz()` gives
 * @orz/ui's: `todou-composer` is `PJkbY` in the stylesheets and in the scripts
 * alike. The dev server, the tests and the browser smokes keep the long ones.
 *
 * The stylesheets under `src` say which names are classes, and only those are
 * renamed: those that open with `todou-`, and the marks on a spec's text,
 * `spec-del` and `diff-addition-text` among them. A string that opens with
 * `todou-` and is neither a class nor in `KEPT` fails the build, so a storage
 * key is never renamed by mistake.
 *
 * `data-testid` and `data-slot` are left out, as @orz/ui leaves out its own.
 */

/** Names that open with `todou-` and are no class. */
export const KEPT: ReadonlySet<string> = new Set([
  // Keys of the browser's storage; another name would lose what is kept there.
  "todou-edit-history-wrap",
  "todou-spec-diff-wrap",
  "todou-spec-fold",
  "todou-spec-review",
  "todou-theme",
  "todou-theme-kind",
  "todou-theme-paint",
  // View transitions (styles.css).
  "todou-card",
  "todou-collection",
  "todou-header",
  "todou-sidebar",
]);

/** Classes that no stylesheet has a rule for. */
const UNDRAWN = ["spec-list-number-old"];

/**
 * What a tag is given for tests to find it by, and the props that hand one
 * down. No script or stylesheet of the app may read them.
 */
const FOR_TESTS: ReadonlySet<string> = new Set([
  "data-testid",
  "data-slot",
  "testId",
  "rowTestId",
]);

/** What a class of todou's own is called, and the places it is looked for in. */
const NAME = String.raw`(?:todou|spec|diff)-[\w-]*`;
/** A class in a selector, or a highlight, which goes by the class that stands in for it elsewhere. */
const IN_SHEETS = new RegExp(String.raw`(?<=\.|::highlight\()${NAME}`, "g");
/** One class of a class list, or one a selector writes after a dot. */
const IN_SCRIPTS = new RegExp(
  String.raw`(?<=^|\s)${NAME}(?=\s|$)|(?<=\.)${NAME}`,
  "g",
);
const ANYWHERE = new RegExp(String.raw`(?<![\w-])${NAME}`, "g");
const AT_THE_END = new RegExp(`${ANYWHERE.source}$`);
const AT_THE_START = new RegExp(`^${NAME}`);

const CLASS_MAP = ".vite/todou-class-map.json";
const ORZ_CLASS_MAP = ".vite/orz-class-map.json";

const FIRST = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const REST = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * The short name of a class, from the name alone, so that every build gives
 * the same one. This is orz's own function, which it does not export: FNV-1a,
 * then a capital, which no Tailwind class starts with, and four of 0-9a-zA-Z.
 */
export function shortName(name: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let out = FIRST[hash % 26] as string;
  hash = Math.floor(hash / 26);
  for (let i = 0; i < 4; i++) {
    out += REST[hash % 62];
    hash = Math.floor(hash / 62);
  }
  return out;
}

export type Names = ReadonlyMap<string, string>;

/** Each class of todou's own in the stylesheets under `dir`, with its short name. */
export function classNames(dir: string): Names {
  const found = new Set(UNDRAWN);
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".css")) continue;
    const css = readFileSync(resolve(dir, file), "utf8");
    for (const [name] of css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(IN_SHEETS))
      found.add(name);
  }
  const names = [...found].sort();
  const both = names.filter((name) => KEPT.has(name));
  if (both.length > 0)
    throw new Error(
      `${both.join(", ")}: a class, and in KEPT (vite/short-names.ts) as something else; rename the class`,
    );
  return new Map(names.map((name) => [name, shortName(name)]));
}

export const shortenCss = (css: string, names: Names): string =>
  css.replace(IN_SHEETS, (name) => names.get(name) ?? name);

export type Syntax = { type: string; start: number; end: number };

const isNode = (value: unknown): value is Syntax =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as Syntax).type === "string";

type Property = Syntax & { key: unknown; value: unknown; computed?: boolean };

const keyOf = ({ key, computed }: Property): unknown =>
  isNode(key) && !computed
    ? ((key as { name?: unknown }).name ?? (key as { value?: unknown }).value)
    : undefined;

/**
 * The script with the short names in its strings and without what is there for
 * tests, or null where it has neither. `program` is `code` parsed. Throws on a
 * class put together from pieces, which nothing here could find.
 */
export function shortenScript(
  code: string,
  program: unknown,
  names: Names,
): string | null {
  const edits: { start: number; end: number; text: string }[] = [];

  const strings = (start: number, end: number) => {
    for (const { 0: name, index } of code
      .slice(start, end)
      .matchAll(IN_SCRIPTS)) {
      const short = names.get(name);
      if (short === undefined) continue;
      edits.push({
        start: start + index,
        end: start + index + name.length,
        text: short,
      });
    }
  };
  const whole = (text: string, side: "before" | "after") => {
    const name = (side === "before" ? AT_THE_END : AT_THE_START).exec(
      text,
    )?.[0];
    if (name === undefined || KEPT.has(name)) return;
    if (
      name.startsWith("todou-") ||
      [...names.keys()].some((each) => each.startsWith(name))
    )
      throw new Error(
        `${name}: a class put together from pieces, which a production build cannot rename; write each whole`,
      );
  };

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isNode(node)) return;
    if (/^(?:Import|Export(?:All|Named))Declaration$/.test(node.type)) {
      // A module's address is no class list.
      visit((node as { declaration?: unknown }).declaration);
      return;
    }
    if (node.type === "ObjectExpression" || node.type === "ObjectPattern") {
      const { properties } = node as unknown as { properties: Property[] };
      for (const [i, property] of properties.entries()) {
        const name = keyOf(property);
        if (typeof name !== "string" || !FOR_TESTS.has(name)) {
          visit(property);
        } else if (node.type === "ObjectExpression") {
          const next = properties[i + 1];
          edits.push({
            start: property.start,
            end: next?.start ?? property.end,
            text: "",
          });
        } else if (
          isNode(property.value) &&
          property.value.type === "AssignmentPattern"
        ) {
          // The default of a prop nobody is given now.
          const { left } = property.value as unknown as { left: Syntax };
          edits.push({ start: left.end, end: property.value.end, text: "" });
        }
      }
      return;
    }
    if (node.type === "Literal") {
      const { value } = node as { value?: unknown };
      if (typeof value === "string") strings(node.start + 1, node.end - 1);
      return;
    }
    if (node.type === "TemplateLiteral") {
      const { quasis } = node as unknown as {
        quasis: (Syntax & { value: { raw: string } })[];
      };
      for (const [i, { start, value }] of quasis.entries()) {
        // Parsers differ in whether a piece starts at its backtick.
        const at = code.indexOf(value.raw, start);
        strings(at, at + value.raw.length);
        if (i < quasis.length - 1) whole(value.raw, "before");
        if (i > 0) whole(value.raw, "after");
      }
    }
    if (node.type === "BinaryExpression") {
      const { left, right, operator } = node as unknown as {
        left: { value?: unknown };
        right: { value?: unknown };
        operator: string;
      };
      if (operator === "+") {
        if (typeof left.value === "string") whole(left.value, "before");
        if (typeof right.value === "string") whole(right.value, "after");
      }
    }
    for (const value of Object.values(node))
      if (value !== null && typeof value === "object") visit(value);
  };
  visit(program);

  if (edits.length === 0) return null;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const { start, end, text } of edits) {
    out += code.slice(at, start) + text;
    at = end;
  }
  return out + code.slice(at);
}

/** The long names in `text`: each class, and all else that opens with `todou-` but what is kept. */
export const longNames = (text: string, names: Names): string[] => [
  ...new Set(
    [...text.matchAll(ANYWHERE)]
      .map(([name]) => name)
      .filter(
        (name) =>
          names.has(name) || (name.startsWith("todou-") && !KEPT.has(name)),
      ),
  ),
];

/** What is wrong with one that a script holds, or a file of the build. */
export const whatOf = (name: string, names: Names): string =>
  names.has(name)
    ? `${name}: still the long name of a class`
    : `${name}: no stylesheet has this class; give it a rule, or list it in KEPT (vite/short-names.ts) if it is no class`;

type Built =
  | { type: "chunk"; code: string }
  | { type: "asset"; source: string | Uint8Array };

const textOf = (file: Built): string =>
  file.type === "chunk"
    ? file.code
    : typeof file.source === "string"
      ? file.source
      : new TextDecoder().decode(file.source);

/** Throws on what a finished build must not hold. */
export function checkBuild(
  bundle: Readonly<Record<string, Built>>,
  names: Names,
): void {
  const problems: string[] = [];
  for (const [fileName, file] of Object.entries(bundle)) {
    if (!/\.(?:js|mjs|css|html|svg)$/.test(fileName)) continue;
    const text = textOf(file);
    for (const name of longNames(text, names))
      problems.push(`${fileName}: ${whatOf(name, names)}`);
  }

  const orz = bundle[ORZ_CLASS_MAP];
  if (orz === undefined) problems.push(`the build has no ${ORZ_CLASS_MAP}`);
  const taken = new Map<string, string>(
    orz === undefined
      ? []
      : Object.entries(JSON.parse(textOf(orz)) as Record<string, string>).map(
          ([name, short]) => [short, name],
        ),
  );
  for (const [name, short] of names) {
    const other = taken.get(short);
    if (other !== undefined)
      problems.push(
        `${other} and ${name} have one short name, ${short}; rename one`,
      );
    taken.set(short, name);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
}

/** Comes after `orz()`, whose map of names it reads. */
export function shortNames(): Plugin[] {
  let names: Names = new Map();
  return [
    {
      name: "todou:short-names",
      apply: "build",
      buildStart() {
        names = classNames(resolve(this.environment.config.root, "src"));
      },
      // No `enforce`: after JSX and Tailwind are compiled, and before Vite
      // names a stylesheet by its content.
      transform: {
        filter: {
          id: { exclude: /[\\/]node_modules[\\/]/ },
          code: /(?:todou|spec|diff)-|data-testid|data-slot|testId|rowTestId/,
        },
        handler(code, id) {
          const out = /\.css(?:$|\?)/.test(id)
            ? shortenCss(code, names)
            : shortenScript(code, this.parse(code), names);
          return out === null ? null : { code: out, map: null };
        },
      },
      generateBundle: {
        order: "post",
        handler(_, bundle) {
          checkBuild(bundle, names);
          this.emitFile({
            type: "asset",
            fileName: CLASS_MAP,
            source: `${JSON.stringify(Object.fromEntries(names), null, 1)}\n`,
          });
        },
      },
    },
  ];
}
