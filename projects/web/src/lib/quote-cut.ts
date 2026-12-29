import type { Definition, Html, Nodes, RootContent } from "mdast";
import { charMapOf } from "./char-map.ts";
import { blockquote } from "./quote-markdown.ts";
import { parsedDocument } from "./spec-parse.ts";

/** A stretch of a body's source, as `[from, to)` offsets. */
export type SourceSpan = { from: number; to: number };

/** A `<details>` whose two tags stand around markdown of its own. */
type Fold = {
  type: "fold";
  open: Html;
  close: Html;
  children: RootContent[];
  position: Html["position"];
};
type Node = Nodes | Fold;

/** What the references of a body stand for, by name. */
type Definitions = ReadonlyMap<string, Definition>;

/** What opens each line of a block: a quotation's `>`, or an item's indent. */
type Container = "quote" | number;

/** A node, or as much of one as is quoted. */
type Piece = {
  /** What it is written as: a table's cell on its own is a paragraph. */
  type: string;
  node: Node;
  /** The list it is in, for how far apart two of them stood. */
  among: readonly Node[];
  around: readonly Container[];
  /** All of the node, and nothing of it to be written another way. */
  whole: boolean;
  kids: Piece[];
  /** For one that has a text of its own: as much of it as is quoted. */
  value: string;
  from: number;
  to: number;
  /** An ordered list's first number. */
  start?: number;
  /** What a list's items open with, where they are not all of one list. */
  bullet?: string;
  /** Taken out of a table's cell, where a `|` had to be escaped. */
  lifted?: boolean;
  /** Shown as it is written, so it is quoted as words and not as markup. */
  raw?: boolean;
  /** What a code block made of something else is fenced as. */
  info?: string;
};

const startOf = (node: Node) => node.position?.start.offset ?? 0;
const endOf = (node: Node) => node.position?.end.offset ?? 0;
const kidsOf = (node: Node): readonly Node[] =>
  "children" in node ? (node.children as Node[]) : [];

/** Blocks that other blocks or words are in. */
const REWRITTEN = new Set(["paragraph", "blockquote", "list", "fold"]);
/** Blocks that are read as one, for quoting one whole rather than in part. */
const LEAF_BLOCKS = new Set(["paragraph", "heading", "table", "code", "html"]);
/** A code block drawn as a picture: a part of that is no part of the source. */
export const isDiagram = (code: Nodes) =>
  code.type === "code" && code.lang === "mermaid";

const DETAILS = /<(\/?)details(?:[ \t\n\f\r]+open)?[ \t\n\f\r]*>/gi;
const FOLD_TAG = /<\/?(?:details|summary)\b/i;

/** `children` with each `<details>` and what stands up to its end as one node. */
function folded(children: readonly Node[]): Node[] {
  const opens = (node: Node | undefined) =>
    node?.type !== "html"
      ? 0
      : [...node.value.matchAll(DETAILS)].reduce(
          (sum, [, slash]) => sum + (slash ? -1 : 1),
          0,
        );
  const out: Node[] = [];
  for (let i = 0; i < children.length; i++) {
    const open = children[i] as Node;
    let depth = opens(open);
    let j = i;
    while (depth > 0 && ++j < children.length) depth += opens(children[j]);
    const close = children[j];
    if (j === i || open.type !== "html" || close?.type !== "html") {
      out.push(open);
      continue;
    }
    out.push({
      type: "fold",
      open,
      close,
      children: children.slice(i + 1, j) as RootContent[],
      position:
        open.position === undefined || close.position === undefined
          ? undefined
          : { start: open.position.start, end: close.position.end },
    });
    i = j;
  }
  return out;
}

/**
 * Whether a node or one inside it does not say where in the source it is. Such
 * is an address without a scheme after a full-width comma, and the words on
 * either side of it.
 */
export function isPlaceless(node: Node): boolean {
  return (
    node.position?.start.offset === undefined || kidsOf(node).some(isPlaceless)
  );
}

function hasReference(node: Node): boolean {
  return (
    node.type === "linkReference" ||
    node.type === "imageReference" ||
    kidsOf(node).some(hasReference)
  );
}

/** Where a code block's fence is, or null for one that is only indented. */
export function fenceOf(
  source: string,
  code: Nodes,
): { marks: string; info: string } | null {
  const [line = ""] = source.slice(startOf(code), endOf(code)).split("\n", 1);
  const [, marks, info = ""] = /^(`{3,}|~{3,})(.*)$/.exec(line.trimEnd()) ?? [];
  return marks === undefined ? null : { marks, info };
}

/**
 * Where in the source each line of a code block's text starts, past whatever
 * indents it, or null where the two do not read alike.
 */
export function codeLinesOf(
  source: string,
  code: Extract<Nodes, { type: "code" }>,
): number[] | null {
  let at = startOf(code);
  if (fenceOf(source, code) !== null) at = source.indexOf("\n", at) + 1;
  else at = source.lastIndexOf("\n", at - 1) + 1;
  const starts: number[] = [];
  for (const line of code.value.split("\n")) {
    const next = source.indexOf("\n", at);
    const end = next === -1 ? source.length : next;
    // Read from the line's end, as every indent is in front of it.
    const start = end - line.length;
    if (start < at || source.slice(start, end) !== line) return null;
    starts.push(start);
    at = end + 1;
  }
  return starts;
}

/** How far the text of a list's item stands in from its marker. */
function indentOf(source: string, item: Node): number {
  const at = startOf(item);
  const [line = ""] = source.slice(at, endOf(item)).split("\n", 1);
  const [, marker = "-", gap = "", rest = ""] =
    /^([-+*]|\d{1,9}[.)])([ \t]*)(.*)$/.exec(line) ?? [];
  const column = (item.position?.start.column ?? 1) - 1 + marker.length;
  let width = 0;
  for (const space of gap) {
    width += space === "\t" ? 4 - ((column + width) % 4) : 1;
  }
  return marker.length + (rest === "" || width > 4 ? 1 : width);
}

/** The offset past what the containers around a block open `line` with. */
function pastOpening(
  source: string,
  line: number,
  around: readonly Container[],
): number {
  let at = line;
  let column = 0;
  for (const container of around) {
    if (container === "quote") {
      const [mark] = /^ {0,3}>[ \t]?/.exec(source.slice(at, at + 5)) ?? [];
      // A line that leaves the mark out goes on with the paragraph before it.
      if (mark === undefined) return at;
      at += mark.length;
      column += mark.length;
      continue;
    }
    for (let width = 0; width < container; ) {
      const space = source[at];
      if (space !== " " && space !== "\t") return at;
      const step = space === "\t" ? 4 - (column % 4) : 1;
      at += 1;
      width += step;
      column += step;
    }
  }
  return at;
}

/** `source[from, to)` as it reads with none of its containers around it. */
function clean(
  source: string,
  from: number,
  to: number,
  around: readonly Container[],
): string {
  let text = "";
  for (let at = from; at < to; ) {
    const line = source.lastIndexOf("\n", at - 1) + 1;
    const next = source.indexOf("\n", at);
    const end = next === -1 || next >= to ? to : next + 1;
    text += source.slice(
      Math.min(end, Math.max(at, pastOpening(source, line, around))),
      end,
    );
    at = end;
  }
  return text;
}

/** Cuts a tree down to the part of its source from `from` to `to`. */
class Cutter {
  private readonly source: string;
  private readonly from: number;
  private readonly to: number;

  constructor(source: string, { from, to }: SourceSpan) {
    this.source = source;
    this.from = from;
    this.to = to;
  }

  private hits(node: Node): boolean {
    return startOf(node) < this.to && endOf(node) > this.from;
  }

  /** Whether nothing but a part of this one node is quoted. */
  private isInside(node: Node): boolean {
    const start = startOf(node);
    const end = endOf(node);
    return (
      this.from >= start &&
      this.to <= end &&
      !(this.from === start && this.to === end)
    );
  }

  private piece(
    node: Node,
    among: readonly Node[],
    around: readonly Container[],
    more: Partial<Piece> = {},
  ): Piece {
    return {
      type: node.type,
      node,
      among,
      around,
      whole: true,
      kids: [],
      value: "value" in node ? node.value : "",
      from: startOf(node),
      to: endOf(node),
      ...more,
    };
  }

  /** `piece` with these of its node's children. */
  private parent(
    node: Node,
    among: readonly Node[],
    around: readonly Container[],
    kids: Piece[],
  ): Piece[] {
    if (kids.length === 0) return [];
    const own = kidsOf(node);
    const whole =
      kids.length === own.length &&
      kids.every((kid, i) => kid.whole && kid.node === own[i]);
    return [this.piece(node, among, around, { kids, whole })];
  }

  blocks(children: readonly Node[], around: readonly Container[]): Piece[] {
    const among = folded(children);
    return among.flatMap((child) =>
      this.hits(child) ? this.block(child, among, around) : [],
    );
  }

  private block(
    node: Node,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    switch (node.type) {
      case "paragraph":
      case "heading":
        return isPlaceless(node)
          ? [this.piece(node, among, around)]
          : this.parent(
              node,
              among,
              around,
              this.inline(node.children, around),
            );
      case "blockquote":
        return this.parent(
          node,
          among,
          around,
          this.blocks(node.children, [...around, "quote"]),
        );
      case "list":
        return this.list(node, among, around);
      case "table":
        return this.table(node, among, around);
      case "code":
        return this.code(node, among, around);
      case "html":
        return [this.html(node, among, around)];
      case "fold":
        return this.fold(node, among, around);
      case "footnoteDefinition": {
        const kids = this.blocks(node.children, [...around, 4]);
        const [own] = this.parent(node, among, around, kids);
        return own?.whole ? [own] : kids;
      }
      // Drawn nowhere: what refers to it is written with its address.
      case "definition":
        return [];
      default:
        return (node.type as string) === "frontmatter"
          ? this.frontmatter(node, among, around)
          : [this.piece(node, among, around)];
    }
  }

  /**
   * As many of a list's items as are quoted. An item of whose own words none
   * is, only a list under it, has nothing to be a bullet for: what is under it
   * takes its place, as GitHub does it.
   */
  private list(
    node: Extract<Nodes, { type: "list" }>,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    const out: Piece[] = [];
    let current: Piece | null = null;
    for (const [i, item] of node.children.entries()) {
      if (!this.hits(item)) continue;
      const kids = this.blocks(item.children, [
        ...around,
        indentOf(this.source, item),
      ]);
      if (kids.length === 0 && item.children.length > 0) continue;
      const hasOwnWords = item.children.some(({ type }) => type !== "list");
      if (
        hasOwnWords &&
        kids.length > 0 &&
        kids.every((k) => k.type === "list")
      ) {
        out.push(...kids);
        current = null;
        continue;
      }
      const whole =
        kids.length === item.children.length && kids.every((kid) => kid.whole);
      if (current === null) {
        current = this.piece(node, among, around, {
          whole: false,
          start: (node.start ?? 1) + i,
        });
        out.push(current);
      }
      current.kids.push(
        this.piece(item, node.children, around, { kids, whole }),
      );
      current.whole =
        current.kids.length === node.children.length &&
        current.kids.every((kid) => kid.whole);
    }
    const lists: Piece[] = [];
    for (const list of out) {
      const last = lists.at(-1);
      if (last === undefined || isOrdered(last) || isOrdered(list)) {
        lists.push(list);
        continue;
      }
      lists[lists.length - 1] = {
        ...list,
        whole: false,
        bullet: this.source[startOf(list.node)],
        kids: [...last.kids, ...list.kids],
      };
    }
    return lists;
  }

  /**
   * The rows that are quoted, whole, under the table's head: without one they
   * are no table. Words of one cell alone are quoted as words.
   */
  private table(
    node: Extract<Nodes, { type: "table" }>,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    const cells = node.children.flatMap((row, i) =>
      this.hits(row)
        ? row.children.flatMap((cell) => {
            if (!this.hits(cell)) return [];
            const kids = isPlaceless(cell)
              ? [this.piece(cell, row.children, around)]
              : this.inline(cell.children, around);
            return kids.length === 0 ? [] : [{ row: i, cell, kids }];
          })
        : [],
    );
    const [first, second] = cells;
    if (first === undefined) return [];
    const { cell, kids } = first;
    const isOfMany = kidsOf(node).flatMap(kidsOf).length > 1;
    if (second === undefined && isOfMany && !isPlaceless(cell)) {
      return [
        this.piece(cell, among, around, {
          type: "paragraph",
          whole: false,
          lifted: true,
          kids,
        }),
      ];
    }
    const everything = new Cutter(this.source, {
      from: startOf(node),
      to: endOf(node),
    });
    const last = cells.at(-1)?.row ?? 0;
    const rows = node.children.filter(
      (_, i) => i === 0 || (i >= first.row && i <= last),
    );
    return [
      this.piece(node, among, around, {
        whole: rows.length === node.children.length,
        kids: rows.map((row) =>
          this.piece(row, node.children, around, {
            kids: row.children.map((cell) =>
              this.piece(cell, row.children, around, {
                kids: everything.inline(cell.children, around),
              }),
            ),
          }),
        ),
      }),
    ];
  }

  private code(
    node: Extract<Nodes, { type: "code" }>,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    const starts = codeLinesOf(this.source, node);
    if (starts === null || isDiagram(node)) {
      return [this.piece(node, among, around)];
    }
    let value = "";
    for (const [i, line] of node.value.split("\n").entries()) {
      const start = starts[i] ?? 0;
      const from = Math.max(this.from, start);
      const to = Math.min(this.to, start + line.length);
      if (to < from) continue;
      value += `${value === "" ? "" : "\n"}${this.source.slice(from, to)}`;
    }
    // A selection that starts at the end of a line takes in its break alone.
    const drawn = value.replace(/^\n+|\n+$/g, "");
    if (drawn.trim() === "" && node.value.trim() !== "") return [];
    const whole = value === node.value;
    return [
      this.piece(node, among, around, { whole, value: whole ? value : drawn }),
    ];
  }

  /** A tag is drawn as it is written: some of its letters are only words. */
  private html(
    node: Html,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece {
    const words = this.isInside(node)
      ? this.words(node, startOf(node), endOf(node))
      : null;
    return words === null || FOLD_TAG.test(words.value)
      ? this.piece(node, among, around)
      : this.piece(node, among, around, { ...words, whole: false, raw: true });
  }

  /**
   * A fold with the words on it, and as much of what is in it as is quoted.
   * What is in it is quoted without it where those words are not.
   */
  private fold(
    node: Fold,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    if (this.isInside(node.open)) {
      const own = this.html(node.open, among, around);
      if (own.raw) return [own];
    }
    const kids = this.blocks(node.children, around);
    const isOnlyTag = /^\s*<\/details\s*>\s*$/i.test(node.close.value);
    if (!this.hits(node.open) && (isOnlyTag || !this.hits(node.close))) {
      return kids;
    }
    return [
      this.piece(node, among, around, {
        kids,
        whole:
          kids.length === folded(node.children).length &&
          kids.every((kid) => kid.whole),
      }),
    ];
  }

  /**
   * Frontmatter opens a document and is a rule and a heading anywhere else, a
   * quotation included, so its fields are quoted as code.
   */
  private frontmatter(
    node: Node,
    among: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    const fields = kidsOf(node)
      .flatMap(kidsOf)
      .filter((field) => this.hits(field));
    const cells = fields.flatMap(kidsOf).filter((cell) => this.hits(cell));
    const [first] = fields;
    const last = fields.at(-1);
    if (first === undefined || last === undefined) return [];
    const [cell, other] = cells;
    if (cell !== undefined && other === undefined) {
      const words = this.words(
        kidsOf(cell)[0] ?? cell,
        startOf(cell),
        endOf(cell),
      );
      if (words !== null) {
        return [
          this.piece(cell, among, around, {
            ...words,
            type: "html",
            whole: false,
            raw: true,
          }),
        ];
      }
    }
    return [
      this.piece(node, among, around, {
        type: "code",
        whole: false,
        info: this.source.startsWith("+++", startOf(node)) ? "toml" : "yaml",
        value: this.source.slice(startOf(first), endOf(last)),
      }),
    ];
  }

  /** As much of the text of a node as is quoted, null for all or none of it. */
  private words(
    node: Node,
    start: number,
    end: number,
    options?: { code?: boolean },
  ): { value: string; from: number; to: number; whole: boolean } | null {
    if (!("value" in node)) return null;
    const { value } = node;
    const map = charMapOf(this.source, start, end, value, options);
    if (map === null || value === "") return null;
    const first = map.to.findIndex((to) => to > this.from);
    const last = map.from.findLastIndex((from) => from < this.to);
    if (first === -1 || last < first) {
      return { value: "", from: start, to: start, whole: false };
    }
    return {
      value: value.slice(first, last + 1),
      from: map.from[first] ?? start,
      to: map.to[last] ?? end,
      whole: first === 0 && last === value.length - 1,
    };
  }

  private inline(
    children: readonly Node[],
    around: readonly Container[],
  ): Piece[] {
    return children.flatMap((node) => {
      if (!this.hits(node)) return [];
      switch (node.type) {
        case "text":
        case "inlineCode": {
          const isCode = node.type === "inlineCode";
          const marks = isCode ? ticksOf(this.source, node).length : 0;
          const words = this.words(
            node,
            startOf(node) + marks,
            endOf(node) - marks,
            { code: isCode },
          );
          if (words?.value === "") return [];
          return [this.piece(node, children, around, words ?? {})];
        }
        case "html":
          return [this.html(node, children, around)];
        case "link":
          // An address written out, and a reference, which is drawn as what it
          // names: no part of either is one.
          if (
            this.source[startOf(node)] !== "[" ||
            /^[/#]/.test(node.url) ||
            node.children.length === 0
          ) {
            return [this.piece(node, children, around)];
          }
          break;
        case "emphasis":
        case "strong":
        case "delete":
        case "linkReference":
          break;
        default:
          return [this.piece(node, children, around)];
      }
      return this.parent(
        node,
        children,
        around,
        this.inline(node.children, around),
      );
    });
  }
}

/** The backticks that a code span opens with, and closes with. */
export function ticksOf(source: string, code: Node): string {
  return /^`+/.exec(source.slice(startOf(code), endOf(code)))?.[0] ?? "";
}

const isOrdered = ({ node }: Piece) => node.type === "list" && !!node.ordered;

/** Whether a task's item is done, null for one with no line for a box. */
const checkOf = ({ node, kids }: Piece): boolean | null =>
  node.type === "listItem" && kids[0]?.type === "paragraph"
    ? (node.checked ?? null)
    : null;

/**
 * `text`, which is a paragraph, with an escape where it would open a list, a
 * heading or another block: it did not where it was cut from.
 */
function escapeOpening(text: string): string {
  const number = /^(\d{1,9})([.)](?:[ \t\n]|$))/.exec(text);
  if (number !== null) return `${number[1]}\\${text.slice(number[1]?.length)}`;
  return /^(?:[-+*](?:[ \t\n]|$)|#{1,6}(?:[ \t\n]|$)|>|`{3}|~{3}|\[[^\]\n]+\]:|(?:[-_*=][ \t]*)+(?:\n|$))/.test(
    text,
  )
    ? `\\${text}`
    : text;
}

/**
 * `value` as markdown that reads as those very letters. `opens` where it is a
 * paragraph from its first letter on, and not some words of one.
 */
function escapeWords(value: string, { opens = false } = {}): string {
  return value
    .replace(/[\\`*[\]~]|<(?=[a-z/!?])|&(?=#?[\da-z]+;)/gi, "\\$&")
    .replace(/(?<![\da-z])_|_(?![\da-z])/gi, "\\_")
    .split("\n")
    .map((line, i) => (i > 0 || opens ? escapeOpening(line.trimStart()) : line))
    .join("\n");
}

/** Writes the pieces of `source` down again. */
class Writer {
  private readonly source: string;
  private readonly definitions: Definitions;
  /** Escapes every word of a text that is cut, where it is read otherwise. */
  private readonly escapes: boolean;

  constructor(source: string, definitions: Definitions, escapes: boolean) {
    this.source = source;
    this.definitions = definitions;
    this.escapes = escapes;
  }

  private clean({ around }: Piece, from: number, to: number): string {
    return clean(this.source, from, to, around);
  }

  blocks(pieces: readonly Piece[]): string {
    let text = "";
    let before: Piece | undefined;
    /** What closes the number of the ordered list just written. */
    let closed: string | undefined;
    for (const piece of pieces) {
      if (before !== undefined) text += this.gap(before, piece);
      let mark: string | undefined;
      if (isOrdered(piece)) {
        mark = this.numberMark(piece);
        // Two that stood at different depths would be one with one count.
        if (mark === closed && before?.among !== piece.among) {
          mark = mark === "." ? ")" : ".";
        }
      }
      closed = mark;
      text += this.block(piece, mark);
      before = piece;
    }
    return text;
  }

  /** What parts two pieces: an empty line where the source has one. */
  private gap(before: Piece, after: Piece): string {
    const isMade = [before, after].some(({ raw, lifted }) => raw || lifted);
    if (isMade || before.among !== after.among) return "\n\n";
    const line = this.source.lastIndexOf("\n", startOf(after.node) - 1);
    const above = this.source.lastIndexOf("\n", line - 1) + 1;
    return /^[\s>]*$/.test(this.source.slice(above, line)) ? "\n\n" : "\n";
  }

  private numberMark({ node }: Piece): string {
    return (
      /^\d+([.)])/.exec(this.source.slice(startOf(node), endOf(node)))?.[1] ??
      "."
    );
  }

  private block(piece: Piece, mark?: string): string {
    const { type, node, kids, whole } = piece;
    if (type === "code") return this.code(piece);
    if (piece.raw) return escapeWords(piece.value, { opens: true });
    if (
      whole &&
      !hasReference(node) &&
      !(this.escapes && REWRITTEN.has(type)) &&
      (mark === undefined || mark === this.numberMark(piece))
    ) {
      // An item's first paragraph is said to start at the box of its task.
      const start = type === "paragraph" ? (kidsOf(node)[0] ?? node) : node;
      return this.clean(piece, startOf(start), endOf(node));
    }
    switch (type) {
      case "paragraph":
      case "heading":
        return this.words(piece);
      case "blockquote":
        return blockquote(this.blocks(kids));
      case "list":
        return this.list(piece, mark);
      case "table":
        return this.table(piece);
      case "fold": {
        const { open, close } = node as Fold;
        return [
          this.clean(piece, startOf(open), endOf(open)),
          this.blocks(kids),
          this.clean(piece, startOf(close), endOf(close)),
        ]
          .filter((part) => part !== "")
          .join("\n\n");
      }
      default:
        return this.clean(piece, startOf(node), endOf(node));
    }
  }

  private words(piece: Piece): string {
    const { type, node, kids } = piece;
    const own = kidsOf(node);
    const [first] = own;
    const last = own.at(-1);
    if (first === undefined || last === undefined) return "";
    const isHeading = type === "heading";
    const open = isHeading
      ? this.clean(piece, startOf(node), startOf(first))
      : "";
    const close = isHeading ? this.clean(piece, endOf(last), endOf(node)) : "";
    const words = this.inline(kids, piece)
      .replace(/\n[ \t]+/g, "\n")
      .trim();
    const isCut =
      piece.lifted || this.escapes || (kids[0]?.from ?? 0) > startOf(first);
    return `${open}${open === "" && isCut ? escapeOpening(words) : words}${close}`;
  }

  private inline(kids: readonly Piece[], block: Piece): string {
    let text = "";
    let before: Piece | undefined;
    for (const kid of kids) {
      if (before !== undefined) {
        text += this.clean(block, endOf(before.node), startOf(kid.node));
      }
      text += this.phrase(kid, block);
      before = kid;
    }
    return text;
  }

  private phrase(piece: Piece, block: Piece): string {
    const { type, node, kids, whole, value } = piece;
    const drawn = (from: number, to: number) => {
      const text = this.clean(piece, from, to);
      return block.lifted ? text.replaceAll("\\|", "|") : text;
    };
    const all = () => drawn(startOf(node), endOf(node));
    if (piece.raw) return escapeWords(value);
    switch (type) {
      case "text":
        return this.escapes && !(whole && !block.lifted)
          ? escapeWords(value)
          : drawn(piece.from, piece.to);
      case "html":
        return this.escapes ? escapeWords(value) : all();
      case "inlineCode": {
        if (whole) return all();
        const ticks = ticksOf(this.source, node);
        const words = drawn(piece.from, piece.to);
        const space = /^`|`$/.test(words) ? " " : "";
        return `${ticks}${space}${words}${space}${ticks}`;
      }
      case "imageReference": {
        const { identifier, alt } = node as {
          identifier: string;
          alt?: string;
        };
        return `![${(alt ?? "").replace(/[\\[\]]/g, "\\$&")}](${this.address(identifier)})`;
      }
      default:
        break;
    }
    if (kids.length === 0) return all();
    const own = kidsOf(node);
    const inside = this.inline(kids, block);
    if (node.type === "linkReference") {
      return `[${inside}](${this.address(node.identifier)})`;
    }
    const open = drawn(startOf(node), startOf(own[0] as Node));
    const close = drawn(endOf(own.at(-1) as Node), endOf(node));
    return `${open}${inside}${close}`;
  }

  /** What a reference stands for, which its own place in the body says. */
  private address(identifier: string): string {
    const { url = "", title } = this.definitions.get(identifier) ?? {};
    const address = /^[^\s<>()\\]+$/.test(url)
      ? url
      : `<${url.replace(/[<>\\]/g, "\\$&")}>`;
    return title ? `${address} "${title.replace(/["\\]/g, "\\$&")}"` : address;
  }

  private list(piece: Piece, mark: string | undefined): string {
    const bullet = piece.bullet ?? this.source[startOf(piece.node)] ?? "-";
    let text = "";
    let before: Piece | undefined;
    for (const [i, item] of piece.kids.entries()) {
      const marker =
        mark === undefined ? bullet : `${(piece.start ?? 1) + i}${mark}`;
      const checked = checkOf(item);
      const box = checked === null ? "" : checked ? "[x] " : "[ ] ";
      const indent = " ".repeat(marker.length + 1);
      const lines = `${box}${this.blocks(item.kids)}`
        .split("\n")
        .map((line, n) => (n === 0 || line === "" ? line : `${indent}${line}`));
      if (before !== undefined) {
        text += before.among === item.among ? this.gap(before, item) : "\n";
      }
      text += `${marker} ${lines.join("\n")}`.trimEnd();
      before = item;
    }
    return text;
  }

  private table(piece: Piece): string {
    const [head, ...rows] = piece.kids;
    if (head === undefined) return "";
    const under = this.source.indexOf("\n", endOf(head.node)) + 1;
    const end = this.source.indexOf("\n", under);
    const row = ({ node, kids }: Piece) =>
      hasReference(node)
        ? `| ${kids.map((cell) => this.inline(cell.kids, cell)).join(" | ")} |`
        : this.clean(piece, startOf(node), endOf(node));
    return [
      row(head),
      this.clean(piece, under, end === -1 ? this.source.length : end),
      ...rows.map(row),
    ].join("\n");
  }

  private code(piece: Piece): string {
    const { node, value, info } = piece;
    const fence =
      info === undefined ? fenceOf(this.source, node as Nodes) : null;
    const longest = Math.max(
      2,
      ...[...value.matchAll(/`+/g)].map(([run]) => run.length),
    );
    const marks = fence?.marks ?? "`".repeat(longest + 1);
    return [
      `${marks}${info ?? fence?.info ?? ""}`,
      ...(value === "" ? [] : [value]),
      marks,
    ].join("\n");
  }
}

/** The tree that pieces, written down, have to be read as. */
function treeOf(piece: Piece): Node[] {
  const { type, node, kids, value } = piece;
  if (piece.raw) {
    return [{ type: "paragraph", children: [{ type: "text", value }] }];
  }
  if (type === "fold") {
    const { open, close } = node as Fold;
    return [open, ...kids.flatMap(treeOf), close];
  }
  if (type === "code") {
    const lang = piece.info ?? ("lang" in node ? node.lang : null);
    return [{ type, lang, value } as Node];
  }
  if (type === "table") {
    return [{ ...node, children: kids.map((row) => row.node) } as Node];
  }
  if (piece.whole) return [node];
  const children = kids.flatMap(treeOf);
  return [
    {
      ...node,
      type,
      ...("value" in node ? { value } : { children }),
      ...(piece.start === undefined ? {} : { start: piece.start }),
      ...(node.type === "listItem" ? { checked: checkOf(piece) } : {}),
    } as Node,
  ];
}

type Shape = (string | number | boolean | null | Shape)[];
type Run = { kind: string; marks: string; link: string; value: string };

const MARKS = new Set(["emphasis", "strong", "delete"]);
const spaced = (text: string) => text.replace(/\s+/g, " ");

/**
 * What a tree says and what it says it as, for whether two of them come to
 * the same: not how it is written, nor which of two marks is inside the other.
 */
class Reader {
  private readonly definitions: Definitions;

  constructor(definitions: Definitions) {
    this.definitions = definitions;
  }

  blocks(nodes: readonly Node[]): Shape {
    const shape: Shape = [];
    for (const node of nodes) {
      const own = this.block(node);
      if (own === null) continue;
      const last = shape.at(-1);
      // Two lists of bullets one after the other are drawn as one.
      if (own[0] === "ul" && Array.isArray(last) && last[0] === "ul") {
        last.push(...own.slice(1));
      } else shape.push(own);
    }
    return shape;
  }

  private block(node: Node): Shape | null {
    switch (node.type) {
      case "definition":
        return null;
      case "paragraph":
      case "tableCell":
        return ["p", ...this.words(node.children)];
      case "heading":
        return ["h", node.depth, ...this.words(node.children)];
      case "code":
        return ["code", node.lang ?? "", node.value];
      case "html":
        return ["html", spaced(node.value).trim()];
      case "list":
        return node.ordered
          ? ["ol", node.start ?? 1, ...this.blocks(node.children)]
          : ["ul", ...this.blocks(node.children)];
      case "listItem":
        return ["li", node.checked ?? null, ...this.blocks(node.children)];
      case "footnoteDefinition":
        return ["note", node.identifier, ...this.blocks(node.children)];
      default:
        return [node.type, ...this.blocks(kidsOf(node))];
    }
  }

  private words(nodes: readonly Node[]): Shape {
    const runs: Run[] = [];
    this.collect(nodes, new Set(), "", runs);
    for (const run of runs) run.value = spaced(run.value);
    const [first] = runs;
    const last = runs.at(-1);
    if (first?.kind === "text") first.value = first.value.trimStart();
    if (last?.kind === "text") last.value = last.value.trimEnd();
    return runs
      .filter(({ value }) => value !== "")
      .map(({ kind, marks, link, value }) => [kind, marks, link, value]);
  }

  private collect(
    nodes: readonly Node[],
    marks: ReadonlySet<string>,
    link: string,
    runs: Run[],
  ): void {
    const push = (kind: string, value: string, to = link) => {
      const own = [...marks].sort().join();
      const last = runs.at(-1);
      if (
        kind === "text" &&
        last?.kind === kind &&
        last.marks === own &&
        last.link === to
      ) {
        last.value += value;
      } else runs.push({ kind, marks: own, link: to, value });
    };
    for (const node of nodes) {
      switch (node.type) {
        // A tag among words is drawn as it is written.
        case "text":
        case "html":
          push("text", node.value);
          break;
        case "break":
          push("text", "\n");
          break;
        case "inlineCode":
          push("code", node.value);
          break;
        case "image":
          push("image", `${node.alt ?? ""} ${node.url}`);
          break;
        case "imageReference":
          push("image", `${node.alt ?? ""} ${this.urlOf(node.identifier)}`);
          break;
        case "footnoteReference":
          push("note", node.identifier);
          break;
        case "link":
        case "linkReference": {
          const url =
            node.type === "link" ? node.url : this.urlOf(node.identifier);
          const [only] = node.children;
          // An address on its own is a link wherever it is written.
          const isAddress = only?.type === "text" && url.endsWith(only.value);
          this.collect(node.children, marks, isAddress ? "" : url, runs);
          break;
        }
        default:
          this.collect(
            kidsOf(node),
            MARKS.has(node.type) ? new Set([...marks, node.type]) : marks,
            link,
            runs,
          );
      }
    }
  }

  private urlOf(identifier: string): string {
    return this.definitions.get(identifier)?.url ?? "";
  }
}

function definitionsIn(
  node: Node,
  found = new Map<string, Definition>(),
): Map<string, Definition> {
  if (node.type === "definition" && !found.has(node.identifier)) {
    found.set(node.identifier, node);
  }
  for (const child of kidsOf(node)) definitionsIn(child, found);
  return found;
}

/** Whether `text`, once it is in a quotation, reads as `pieces` do. */
function readsAs(
  text: string,
  pieces: readonly Piece[],
  definitions: Definitions,
): boolean {
  const read = parsedDocument(blockquote(text)) as Nodes;
  const [quote, ...rest] = kidsOf(read);
  if (quote?.type !== "blockquote" || rest.length > 0) return false;
  const wanted = new Reader(definitions).blocks(pieces.flatMap(treeOf));
  const got = new Reader(definitionsIn(read)).blocks(kidsOf(quote));
  return JSON.stringify(wanted) === JSON.stringify(got);
}

/** The footnotes that pieces refer to and do not hold. */
function notesOf(
  source: string,
  root: Node,
  pieces: readonly Piece[],
): Piece[] {
  const own = new Map<string, Node>();
  const wanted = new Set<string>();
  const gather = (node: Node) => {
    if (node.type === "footnoteDefinition") own.set(node.identifier, node);
    for (const child of kidsOf(node)) gather(child);
  };
  gather(root);
  if (own.size === 0) return [];
  const held = new Set<string>();
  const ask = (node: Node) => {
    if (node.type === "footnoteDefinition") held.add(node.identifier);
    if (node.type === "footnoteReference" && !wanted.has(node.identifier)) {
      wanted.add(node.identifier);
      const note = own.get(node.identifier);
      for (const child of note === undefined ? [] : kidsOf(note)) ask(child);
    }
    for (const child of kidsOf(node)) ask(child);
  };
  for (const node of pieces.flatMap(treeOf)) ask(node);
  return [...wanted].flatMap((name) => {
    const note = own.get(name);
    if (note === undefined || held.has(name)) return [];
    const all = { from: startOf(note), to: endOf(note) };
    return new Cutter(source, all).blocks([note], []);
  });
}

/** From the first of a body that is drawn to the last of it. */
function drawnSpan(source: string, root: Node): SourceSpan | null {
  let from: number | null = null;
  let to = 0;
  const visit = (node: Node) => {
    let start = startOf(node);
    let end = endOf(node);
    if (node.type === "code") {
      const starts = codeLinesOf(source, node);
      const last = node.value.slice(node.value.lastIndexOf("\n") + 1);
      start = starts?.[0] ?? start;
      end = starts === null ? end : (starts.at(-1) ?? 0) + last.length;
    } else if (node.type === "inlineCode") {
      const marks = ticksOf(source, node).length;
      start += marks;
      end -= marks;
    } else if (
      !("value" in node) &&
      node.type !== "image" &&
      node.type !== "imageReference" &&
      node.type !== "footnoteReference"
    ) {
      for (const child of kidsOf(node)) visit(child);
      return;
    }
    from = Math.min(from ?? start, start);
    to = Math.max(to, end);
  };
  visit(root);
  return from === null ? null : { from, to };
}

/** `span` without the spaces at its ends, but for those that indent code. */
function trimmed(source: string, root: Node, span: SourceSpan): SourceSpan {
  let { from, to } = span;
  const isSpace = (at: number) =>
    /\s/.test(source[at] ?? "") && innermost(root, at)?.type !== "code";
  while (from < to && isSpace(from)) from++;
  while (from < to && isSpace(to - 1)) to--;
  return { from, to };
}

function innermost(node: Node, at: number): Node | null {
  if (at < startOf(node) || at >= endOf(node)) return null;
  for (const child of kidsOf(node)) {
    const found = innermost(child, at);
    if (found !== null) return found;
  }
  return node;
}

/** `span` out to the ends of the blocks it starts and ends in. */
function widened(root: Node, span: SourceSpan): SourceSpan {
  let { from, to } = span;
  const visit = (node: Node) => {
    if (startOf(node) >= span.to || endOf(node) <= span.from) return;
    if (LEAF_BLOCKS.has(node.type)) {
      from = Math.min(from, startOf(node));
      to = Math.max(to, endOf(node));
    } else for (const child of kidsOf(node)) visit(child);
  };
  visit(root);
  return { from, to };
}

/**
 * The markdown for the part of `body` that `span` covers, "" where nothing of
 * that is drawn. What stands around a part goes on standing around it: a word
 * out of a bold one is bold, one out of an item is an item, lines out of a code
 * block are a code block in the same language.
 *
 * What is written is read once more, and has to say what was picked and be
 * what it was. Where it does not, more is quoted rather than something broken:
 * the paragraphs the ends are in, and in the end the blocks as they stand in
 * the body.
 */
export function cutMarkdown(body: string, span: SourceSpan): string {
  const root = parsedDocument(body) as Nodes;
  const drawn = drawnSpan(body, root);
  if (drawn === null) return "";
  const picked = trimmed(body, root, {
    from: Math.max(0, span.from),
    to: Math.min(body.length, span.to),
  });
  if (picked.from >= picked.to) return "";
  const [first] = kidsOf(root);
  if (
    picked.from <= drawn.from &&
    picked.to >= drawn.to &&
    (first?.type as string) !== "frontmatter"
  ) {
    return body;
  }
  const definitions = definitionsIn(root);
  for (const part of [picked, widened(root, picked)]) {
    const cut = new Cutter(body, part).blocks(kidsOf(root), []);
    if (cut.length === 0) return "";
    const pieces = [...cut, ...notesOf(body, root, cut)];
    for (const escapes of [false, true]) {
      const text = new Writer(body, definitions, escapes).blocks(pieces);
      if (readsAs(text, pieces, definitions)) return text;
    }
  }
  const blocks = folded(kidsOf(root)).filter(
    (node) => startOf(node) < picked.to && endOf(node) > picked.from,
  );
  // What such a one stands for is said somewhere else in the body.
  if (blocks.some(hasReference)) return body;
  return body.slice(startOf(blocks[0] as Node), endOf(blocks.at(-1) as Node));
}

/** The markdown to quote `span` of `body` with, all of it for none. */
export function quotedMarkdown(body: string, span: SourceSpan | null): string {
  const part = span === null ? "" : cutMarkdown(body, span);
  return part === "" ? body : part;
}
