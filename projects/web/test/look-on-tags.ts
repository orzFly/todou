import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseSync } from "vite";
import {
  classesIn,
  type Declared,
  type FlatRule,
  flatten,
  stylesCompiler,
} from "./look-css.ts";

/**
 * What `look-on-tags.guard.test.ts` is made of: the class lists a source file
 * holds, and which classes of Tailwind's say how a part looks rather than how
 * it is laid out. A class is judged by the CSS it compiles to, so a new one
 * needs no entry anywhere.
 */

export type Kind =
  /** Colour, edge, corner, shadow, type, motion, cursor. */
  | "look"
  /** Padding, the gap between children, a height that is a number. */
  | "spacing"
  /** Everything else: display, order, place, width, margin, clipping. */
  | "layout";

const LOOK =
  /^(?:color$|background|border(?!-spacing|-collapse)|box-shadow$|outline|opacity$|font|line-height$|letter-spacing$|text-(?!align|overflow|wrap|indent)|fill$|stroke|transition|animation|filter$|backdrop-filter$|cursor$|accent-color$|caret-color$|mask|mix-blend-mode$|will-change$)/;
/** The parts Tailwind hands from one class to another. */
const HANDED =
  /^--tw-(?:shadow|ring|inset|border-style|gradient|leading|tracking|font|outline|duration|ease|enter|exit|drop-shadow|backdrop|text-shadow)/;
/** A variable orz draws with: setting it is drawing. */
const ORZ = /^--orz-/;
const SPACE = /^(?:padding|gap$|row-gap$|column-gap$)/;
const HEIGHT = /^(?:height|min-height|block-size|min-block-size)$/;
/** Room for a finger, which a part keeps whatever a skin makes of it. */
const TOUCH_SIZE = /--orz-spacing-(?:touch|field-touch|hit)\b/;

/** A height that follows the content, the line or the window. */
const followed = (value: string) =>
  /^(?:0|0px|auto|calc\(var\(--spacing\) \* 0\))$|%|\d(?:lh|[dls]?v[hb]|cq[hb])\b|content|var\(--(?!spacing|orz-)/.test(
    value,
  );

function kindOf(rule: FlatRule, { prop, value }: Declared): Kind {
  const touch = rule.conditions.some((c) => /pointer:\s*coarse/.test(c.query));
  if (LOOK.test(prop) || HANDED.test(prop) || ORZ.test(prop)) return "look";
  if (SPACE.test(prop)) return TOUCH_SIZE.test(value) ? "layout" : "spacing";
  if (HEIGHT.test(prop)) {
    return touch || TOUCH_SIZE.test(value) || followed(value)
      ? "layout"
      : "spacing";
  }
  // `space-y-2` is a gap, written as a margin on all children but the last.
  if (/^margin/.test(prop) && /> :not\(:last-child\)/.test(rule.selector)) {
    return "spacing";
  }
  return "layout";
}

/** The kind of each of `words` that Tailwind has a utility for. */
export async function kindsOf(
  web: string,
  words: ReadonlySet<string>,
): Promise<Map<string, Kind>> {
  const { rules } = flatten((await stylesCompiler(web)).build(words));
  const byWord = new Map<string, FlatRule[]>();
  for (const rule of rules) {
    if (rule.layer !== "utilities") continue;
    // A variant puts what it asks after into the name, and into the selector
    // beside it: `group-hover/row:…` and `group/row`, `[&_.orz-x]:…` and
    // `orz-x`. The class the rule was made for is the longest of them.
    const [word] = classesIn(rule.selector)
      .filter((name) => words.has(name))
      .sort((a, b) => b.length - a.length);
    if (word === undefined) {
      throw new Error(`no word of the source stands for ${rule.selector}`);
    }
    byWord.set(word, [...(byWord.get(word) ?? []), rule]);
  }
  return new Map(
    [...byWord].map(([word, all]) => {
      const declared = all.flatMap((rule) =>
        rule.declarations.map((d) => ({ d, kind: kindOf(rule, d) })),
      );
      // `sr-only` sets an edge and a padding to 0 on what nobody sees.
      const unseen = declared.some(
        ({ d }) => d.prop === "clip-path" && d.value === "inset(50%)",
      );
      const kinds = new Set(declared.map(({ kind }) => kind));
      return [
        word,
        unseen
          ? "layout"
          : kinds.has("look")
            ? "look"
            : kinds.has("spacing")
              ? "spacing"
              : "layout",
      ];
    }),
  );
}

export type Word = {
  text: string;
  file: string;
  line: number;
  /** Written elsewhere, in a constant this list names. */
  named: boolean;
  /** Put together with a value at run time: `todou-note--size-${size}`. */
  cut: boolean;
};

/** Classes that end up on one element, as far as the source says so. */
export type ClassList = {
  line: number;
  /** In a prop that takes classes, rather than in any other string. */
  onTag: boolean;
  words: Word[];
};

// oxc's tree, as far as this reads it.
type Node = { type: string; start: number; [key: string]: unknown };
type Imported = { from: string; name: string };
type SourceFile = {
  program: Node;
  lineOf: (at: number) => number;
  /** What each `const` and each imported name stands for. */
  constants: Map<string, Node[]>;
  imports: Map<string, Imported>;
};

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string";

const childrenOf = (node: Node): Node[] =>
  Object.values(node)
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter(isNode);

/** `x as const` and `x!` around what they are written on. */
function bare(node: Node): Node {
  return /^(?:TS(?:As|Satisfies|NonNull)Expression|ParenthesizedExpression|JSXExpressionContainer|ChainExpression)$/.test(
    node.type,
  ) && isNode(node.expression)
    ? bare(node.expression)
    : node;
}

const isJoin = (node: Node) =>
  node.type === "CallExpression" &&
  isNode(node.callee) &&
  node.callee.type === "Identifier" &&
  node.callee.name === "clsx";

const nameOf = (node: unknown): string =>
  isNode(node) && typeof node.name === "string" ? node.name : "";

export class Sources {
  readonly #src: string;
  readonly #texts: Map<string, string>;
  readonly #parsed = new Map<string, SourceFile>();

  /** `texts`: source by path under `src`, where it is not the files there. */
  constructor(web: string, texts?: Map<string, string>) {
    this.#src = join(web, "src");
    this.#texts =
      texts ??
      new Map(
        readdirSync(this.#src, { recursive: true, encoding: "utf8" })
          .filter((file) => /\.tsx?$/.test(file))
          .sort()
          .map((file) => [
            file.split(sep).join("/"),
            readFileSync(join(this.#src, file), "utf8"),
          ]),
      );
  }

  get files(): string[] {
    return [...this.#texts.keys()];
  }

  #file(path: string): SourceFile {
    const known = this.#parsed.get(path);
    if (known) return known;
    const text = this.#texts.get(path) ?? "";
    const { program, errors } = parseSync(path, text);
    if (errors.length > 0) {
      throw new Error(`${path}: ${errors[0].message}`);
    }
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") starts.push(i + 1);
    }
    const file: SourceFile = {
      program: program as unknown as Node,
      lineOf: (at) => {
        let line = starts.findIndex((start) => start > at);
        if (line < 0) line = starts.length;
        return line;
      },
      constants: new Map(),
      imports: new Map(),
    };
    const collect = (node: Node) => {
      if (node.type === "ImportDeclaration") {
        const from = this.#resolve(path, String((node.source as Node).value));
        for (const spec of (node.specifiers as Node[]) ?? []) {
          if (from !== null && spec.type === "ImportSpecifier") {
            file.imports.set(nameOf(spec.local), {
              from,
              name: nameOf(spec.imported),
            });
          }
        }
        return;
      }
      if (node.type === "VariableDeclarator" && isNode(node.init)) {
        const name = nameOf(node.id);
        if (name) {
          file.constants.set(name, [
            ...(file.constants.get(name) ?? []),
            node.init,
          ]);
        }
      }
      for (const child of childrenOf(node)) collect(child);
    };
    collect(file.program);
    this.#parsed.set(path, file);
    return file;
  }

  /** Where an import of ours leads, relative to `src`; null for a package. */
  #resolve(from: string, specifier: string): string | null {
    const target = specifier.startsWith("@/")
      ? specifier.slice(2)
      : specifier.startsWith(".")
        ? relative(this.#src, join(this.#src, from, "..", specifier))
        : null;
    return target !== null && this.#texts.has(target) ? target : null;
  }

  /**
   * The words of an expression that joins strings. A constant it names counts
   * with what it stands for, in this file or the one it comes from; what a
   * function returns or a caller passes in does not.
   */
  #words(
    path: string,
    expression: Node,
    resolve: boolean,
    named = false,
    seen = new Set<Node>(),
  ): Word[] {
    const node = bare(expression);
    if (seen.has(node)) return [];
    seen.add(node);
    const file = this.#file(path);
    const inner = (child: unknown): Word[] =>
      isNode(child) ? this.#words(path, child, resolve, named, seen) : [];
    const init = (from: string, node: Node) =>
      this.#words(from, node, resolve, true, seen);
    const split = (text: string, at: number, cut = [false, false]): Word[] => {
      const parts = text.split(/\s+/);
      return parts.flatMap((part, i) =>
        part === ""
          ? []
          : [
              {
                text: part,
                file: path,
                line: file.lineOf(at),
                named,
                cut: (cut[0] && i === 0) || (cut[1] && i === parts.length - 1),
              },
            ],
      );
    };
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string"
          ? split(node.value, node.start)
          : [];
      case "TemplateLiteral": {
        const quasis = node.quasis as Node[];
        return [
          ...quasis.flatMap((quasi, i) => {
            const { cooked } = quasi.value as { cooked: string };
            return split(cooked, quasi.start, [i > 0, i < quasis.length - 1]);
          }),
          ...(node.expressions as Node[]).flatMap(inner),
        ];
      }
      case "ConditionalExpression":
        return [...inner(node.consequent), ...inner(node.alternate)];
      case "LogicalExpression":
        return node.operator === "&&"
          ? inner(node.right)
          : [...inner(node.left), ...inner(node.right)];
      case "BinaryExpression":
        return node.operator === "+"
          ? [...inner(node.left), ...inner(node.right)]
          : [];
      case "ArrayExpression":
        return (node.elements as unknown[]).flatMap(inner);
      case "CallExpression":
        return isJoin(node) ? (node.arguments as Node[]).flatMap(inner) : [];
      case "ObjectExpression":
        // `clsx({ "px-2": wide })`, and a table a class is picked from.
        return (node.properties as Node[]).flatMap((property) => [
          ...(isNode(property.key) && property.key.type === "Literal"
            ? inner(property.key)
            : []),
          ...inner(property.value),
        ]);
      case "MemberExpression":
        return resolve ? inner(node.object) : [];
      case "Identifier": {
        if (!resolve) return [];
        const name = nameOf(node);
        const own = file.constants.get(name);
        if (own) return own.flatMap((node) => init(path, node));
        const imported = file.imports.get(name);
        if (!imported) return [];
        return (
          this.#file(imported.from).constants.get(imported.name) ?? []
        ).flatMap((node) => init(imported.from, node));
      }
      default:
        return [];
    }
  }

  /** Every string of a file, those that meet on one element together. */
  lists(path: string): ClassList[] {
    const file = this.#file(path);
    const out: ClassList[] = [];
    const add = (node: Node, onTag: boolean) => {
      const words = this.#words(path, node, onTag);
      if (words.length > 0) {
        out.push({ line: file.lineOf(node.start), onTag, words });
      }
    };
    const joins = (node: Node): boolean =>
      node.type === "Literal" ||
      node.type === "TemplateLiteral" ||
      isJoin(node) ||
      (node.type === "BinaryExpression" && node.operator === "+") ||
      // A list of rows or of elements is no list of classes.
      (node.type === "ArrayExpression" &&
        childrenOf(node).every((child) =>
          /^(?:(?:Conditional|Logical)Expression|Identifier)$/.test(
            bare(child).type,
          )
            ? true
            : joins(bare(child)),
        ));
    /**
     * What stands in a joined list and is no part of it: a call, a function.
     * `clsx`'s objects are part of it, an object anywhere else is not.
     */
    const rest = (expression: Node, joined: boolean) => {
      const node = bare(expression);
      if (node.type === "Literal") return;
      const within =
        joins(node) ||
        /^(?:Conditional|Logical)Expression$/.test(node.type) ||
        (joined && /^(?:ObjectExpression|Property)$/.test(node.type));
      if (!within) {
        visit(node);
        return;
      }
      for (const child of childrenOf(node)) rest(child, joined || joins(node));
    };
    const visit = (node: Node) => {
      if (
        node.type === "ImportDeclaration" ||
        (node.type.startsWith("Export") && !isNode(node.declaration)) ||
        (node.type.startsWith("TS") && bare(node) === node)
      ) {
        return;
      }
      if (node.type === "JSXAttribute") {
        if (!isNode(node.value)) return;
        const value = bare(node.value);
        // `variant="outline"`: a prop that takes no class list holds none, but
        // an object handed to one may. An inline style is not a class.
        if (/class(?:name)?$/i.test(nameOf(node.name))) add(value, true);
        if (nameOf(node.name) !== "style") rest(value, false);
        return;
      }
      if (joins(node)) {
        add(node, false);
        rest(node, true);
        return;
      }
      if (node.type === "BinaryExpression" || node.type === "SwitchCase") {
        // What a value is compared with is no class.
        for (const child of childrenOf(node)) {
          if (!/Literal$/.test(bare(child).type)) visit(child);
        }
        return;
      }
      if (node.type === "Property" && node.computed !== true) {
        if (isNode(node.value)) visit(node.value);
        return;
      }
      for (const child of childrenOf(node)) visit(child);
    };
    visit(file.program);
    return out;
  }
}

/** The names of the files whose look is still on their tags. */
export function pendingFiles(web: string): string[] {
  const list = join(web, "test/look-on-tags.pending.txt");
  if (!existsSync(list)) return [];
  return readFileSync(list, "utf8").split("\n").filter(Boolean);
}
