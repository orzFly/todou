import { isPairImage } from "@orz/ui-markdown/lib/rehype-image-pairs";
import type { Element, ElementContent, Root, RootContent, Text } from "hast";
import { type RangeLookup, rangeLookup } from "./range-lookup.ts";
import {
  type BaselineTree,
  baselineAncestor,
  extractBaselineNode,
  FRONTMATTER_CLASS,
} from "./spec-baseline-tree.ts";
import {
  type CellPart,
  offsetInText,
  piecesOfText,
  type SegmentIndex,
  type SourceRange,
  type TextPiece,
} from "./spec-source-index.ts";
import type {
  StructuralBlockRef,
  StructuralDeletion,
} from "./spec-structure.ts";

/**
 * What a decorated run of text means. `ins` is word-level diff output;
 * `comment` and `draft` are the precise slice a reviewer selected, which
 * replaces the whole-block wash the annotation used to get (T-142).
 */
export type SpanKind = "ins" | "comment" | "draft";

/** Absolute source offsets, half-open, into the markdown being rendered. */
export type SpanDecoration = {
  kind: SpanKind;
  start: number;
  end: number;
  /** The annotation this mark belongs to, so a chip can flash it. */
  key?: string;
};

/**
 * Text the new version no longer has. `at` is where it used to sit, in the
 * *new* document's coordinates — a caret, not a span. `block` marks the
 * structural case (a paragraph, a table row, a whole table went away): there
 * is no line left to strike through, so it stands on its own between the
 * blocks instead of inside one.
 */
export type DeletionDecoration = {
  at: number;
  text: string;
  block: boolean;
  /**
   * The same content cut around the images inside it (T-223). Present only on
   * a block marker that actually holds one, so `text` stays what it was and
   * every path that reads it — the inline marker, the `title` attribute — is
   * untouched.
   */
  parts?: DeletionPart[];
};

/**
 * One piece of a structural marker: removed source, or a removed image
 * (T-223). The same two runs a table cell is made of, so the two share one
 * type rather than drifting apart (T-229).
 */
export type DeletionPart = CellPart;

/** An image the new version put in another one's place (T-223). */
export type ImageSwap = {
  /** The new image's source range; how its `<img>` is recognised in the tree. */
  at: SourceRange;
  /** The one it replaced; null when only alt or title moved and the url did not. */
  old: { url: string; alt: string } | null;
};

/**
 * What a paired table's new side no longer has (T-221). A removed column or
 * row has no element on the page to strike through, so one is built and put
 * back where it stood: `at` is an index into the *final* order — the new
 * table's own rows and columns with the removed ones spliced in — so applying
 * these in ascending order is what produces that order.
 */
export type TableOverlay = {
  /** The table's source range in the new document; how its `<table>` is found. */
  table: SourceRange;
  /** Removed columns, in final column order; `cells` in rendered row order. */
  columns: Array<{ at: number; cells: CellPart[][] }>;
  /** Removed rows, in final row order (0 is the header); `cells` in final column order. */
  rows: Array<{ at: number; cells: CellPart[][] }>;
  /**
   * Content a cell that stayed no longer has — prose it was emptied of, an
   * image that went (T-229); the coordinates are pre-splice.
   */
  lost: Array<{ row: number; col: number; parts: CellPart[] }>;
};

export type Decorations = {
  spans: SpanDecoration[];
  deletions: DeletionDecoration[];
  /**
   * Source ranges that are new in their entirety (T-158). The outermost
   * element inside each gets one class and keeps its children plain —
   * "which words changed" has no answer worth rendering when it is all of
   * them.
   */
  blocks: SourceRange[];
  tables: TableOverlay[];
  images: ImageSwap[];
  /** Whole removed blocks rendered from the baseline tree when possible. */
  structures: StructuralDeletion[];
  baselineTree?: BaselineTree;
  /** The old and new indices retain independent ordered-list ordinals. */
  baselineIndex?: SegmentIndex;
  currentIndex?: SegmentIndex;
};

export const NO_DECORATIONS: Decorations = {
  spans: [],
  deletions: [],
  blocks: [],
  tables: [],
  images: [],
  structures: [],
};

/** Whether there is anything to paint. */
export function hasDecorations(decorations: Decorations): boolean {
  return (
    decorations.spans.length > 0 ||
    decorations.deletions.length > 0 ||
    decorations.blocks.length > 0 ||
    decorations.tables.length > 0 ||
    decorations.images.length > 0 ||
    decorations.structures.length > 0
  );
}

/** Carries the annotation key so the popover can flash its exact mark. */
export const MARK_KEY_ATTR = "data-mark-key";

export const INS_BLOCK_CLASS = "spec-ins-block";

/**
 * Whole-block stand-ins for the marks, worn by an element whose insides
 * cannot carry one (T-164). Only code blocks need them so far.
 */
export const COMMENT_BLOCK_CLASS = "spec-mark-comment-block";
export const DRAFT_BLOCK_CLASS = "spec-mark-draft-block";

/**
 * The two halves of a swapped image, side by side, in the table cell the swap
 * happened in (T-223) — outside a table `IMG_COMPARE_CLASS` below draws it.
 * They carry layout and nothing else: the colours come from `spec-del-block`
 * and `spec-ins-block`, which the fold pass, the ↑↓ navigation and the
 * annotation walker already know about, so a swap joins all three without
 * being taught.
 */
export const IMG_DEL_CLASS = "spec-img-del";
export const IMG_NEW_CLASS = "spec-img-new";

/**
 * A swapped embed outside a table (T-722): the new `<img>` keeps its place and
 * carries the old one's address, and `spec-elements.tsx` draws the two, as
 * pictures or as whatever files they are (T-1037). Nothing is spliced in
 * beside it, so the paragraph keeps the children it was parsed with.
 */
export const IMG_COMPARE_CLASS = "spec-img-compare";
/** As React hands them to the `img` override; hast spells them `dataSwapSrc`/`dataSwapAlt`. */
export const SWAP_SRC_ATTR = "data-swap-src";
export const SWAP_ALT_ATTR = "data-swap-alt";
/** Where the swap stands (`SwapPlace`), which decides what there is room for. */
export const SWAP_PLACE_ATTR = "data-swap-place";
/**
 * `alone`: all its paragraph or list item holds. `beside`: a direct child of
 * one, with words around it. `inside`: in emphasis or a heading, which hold
 * no block.
 */
export type SwapPlace = "alone" | "beside" | "inside";

const CLASS_OF: Record<SpanKind, string> = {
  ins: "spec-ins",
  comment: "spec-mark-comment",
  draft: "spec-mark-draft",
};

const TAG_OF: Record<SpanKind, string> = {
  ins: "ins",
  comment: "mark",
  draft: "mark",
};

/** Outermost first: an inserted word that also carries a comment reads as both. */
const NESTING: SpanKind[] = ["ins", "comment", "draft"];

function wrap(
  children: ElementContent[],
  kinds: SpanKind[],
  key: string | undefined,
) {
  let content = children;
  for (const kind of [...kinds].reverse()) {
    const element: Element = {
      type: "element",
      tagName: TAG_OF[kind],
      properties: {
        className: [CLASS_OF[kind]],
        ...(key !== undefined && kind !== "ins"
          ? { [MARK_KEY_ATTR]: key }
          : {}),
      },
      children: content,
    };
    content = [element];
  }
  return content;
}

/** Spans overlapping a node's half-open source range. */
function hitsOf(
  spans: RangeLookup<SpanDecoration>,
  from: number,
  to: number,
): SpanDecoration[] {
  return spans(from, to).filter((s) => s.start < to && s.end > from);
}

function kindsOf(hits: SpanDecoration[]): SpanKind[] {
  return NESTING.filter((k) => hits.some((h) => h.kind === k));
}

function addClass(element: Element, name: string): void {
  const existing = element.properties.className;
  element.properties.className = Array.isArray(existing)
    ? [...existing, name]
    : typeof existing === "string"
      ? [existing, name]
      : [name];
}

/** Whether an element's whole source span sits inside one of `ranges`. */
function fullyInside(
  element: Element,
  ranges: RangeLookup<SourceRange>,
): boolean {
  const start = element.position?.start.offset;
  const end = element.position?.end.offset;
  if (start === undefined || end === undefined) return false;
  return ranges(start, end).some(
    (range) => range.start <= start && range.end >= end,
  );
}

function placeOf(element: Element, parent: Root | Element): SwapPlace {
  if (parent.type !== "element" || !/^(?:p|li)$/.test(parent.tagName)) {
    return "inside";
  }
  return parent.children.every(
    (child) =>
      child === element || (child.type === "text" && child.value.trim() === ""),
  )
    ? "alone"
    : "beside";
}

function inlineDeletion(deletion: DeletionDecoration): Element {
  return {
    type: "element",
    tagName: "del",
    properties: { className: ["spec-del"], title: deletion.text },
    // Plain text on purpose: the removed source may be half a markdown
    // construct, and re-rendering it would inject stray emphasis or worse.
    children: [{ type: "text", value: deletion.text }],
  };
}

/**
 * The whole removed source, line breaks and all. Nothing in the document
 * survived to be struck through, so this marker is the only place the content
 * appears at all — a preview with the rest in a `title` (what T-209 found)
 * left a removed table showing half its header row and nothing else, and put
 * every deleted paragraph out of reach of the page's own search.
 */
function blockDeletion(deletion: DeletionDecoration): Element {
  return {
    type: "element",
    tagName: "del",
    properties: { className: ["spec-del-block"] },
    // Plain text, for `inlineDeletion`'s reason and one more: a removed table
    // row is half a construct, so re-rendering it would invent a whole table
    // around it. The CSS keeps the newlines, which is what lets the rows of a
    // removed table still read as rows.
    children:
      deletion.parts === undefined
        ? [{ type: "text", value: deletion.text.trim() }]
        : deletionParts(deletion.parts),
  };
}

/**
 * A marker cut around its images (T-223). Images are the one construct that
 * gets rendered rather than quoted, because quoting one shows the reader a url
 * where the marker's whole job is to show them what went. Everything else
 * stays source text, on the reasoning above.
 *
 * The head and the tail are trimmed, which is what `text.trim()` does to the
 * undivided marker; whitespace between two parts is the document's own and is
 * left alone.
 */
function deletionParts(parts: DeletionPart[]): ElementContent[] {
  const out: ElementContent[] = [];
  parts.forEach((part, i) => {
    if (part.kind === "image") {
      out.push({
        type: "element",
        tagName: "img",
        properties: { src: part.url, alt: part.alt },
        children: [],
      });
      return;
    }
    let value = part.text;
    if (i === 0) value = value.trimStart();
    if (i === parts.length - 1) value = value.trimEnd();
    if (value !== "") out.push({ type: "text", value });
  });
  return out;
}

/**
 * The image a swap replaced, put back beside the one that replaced it (T-223).
 * It carries no `position`, so `fullyInside` refuses it and no "wholly new"
 * class can land on it — the same guard `deletedCell` relies on (T-221).
 */
function swappedOutImage(old: { url: string; alt: string }): Element {
  return {
    type: "element",
    tagName: "del",
    properties: { className: ["spec-del-block", IMG_DEL_CLASS] },
    children: [
      {
        type: "element",
        tagName: "img",
        properties: { src: old.url, alt: old.alt },
        children: [],
      },
    ],
  };
}

export const DEL_CELL_CLASS = "spec-del-cell";
export const DEL_ROW_CLASS = "spec-del-row";
/**
 * An old image a table put back into a cell (T-229). Not `IMG_DEL_CLASS`
 * above, which is the layout half of a swap's side-by-side pair: this one only
 * ever holds down a size, and it goes on the `<img>` itself because the same
 * image also lands in cells that carry neither `DEL_CELL_CLASS` nor
 * `DEL_ROW_CLASS`.
 */
export const DEL_IMG_CLASS = "spec-del-img";

/** Element children only: the `\n` text nodes between cells are not cells. */
function elementsOf(parent: Element, tagNames: string[]): Element[] {
  return parent.children.filter(
    (child): child is Element =>
      child.type === "element" && tagNames.includes(child.tagName),
  );
}

/** Where the `n`th element child sits among all children; the end past it. */
function childIndexOf(parent: Element, n: number): number {
  let seen = 0;
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i]?.type !== "element") continue;
    if (seen === n) return i;
    seen++;
  }
  return parent.children.length;
}

/** The element of `tagName` whose source starts exactly at `start`, or null. */
function elementStartingAt(
  parent: Root | Element,
  tagName: string,
  start: number,
): Element | null {
  for (const child of parent.children as ElementContent[]) {
    if (child.type !== "element") continue;
    if (child.tagName === tagName && child.position?.start.offset === start) {
      return child;
    }
    // A table can sit inside a list item or a blockquote, so this recurses.
    const found = elementStartingAt(child, tagName, start);
    if (found !== null) return found;
  }
  return null;
}

/**
 * What a table puts back into a cell, run by run (T-229). Prose is struck
 * through as it always was; an image is rendered rather than quoted, for
 * `deletionParts`' reason — a spec uses a screenshot as its evidence, so what
 * a reader needs from a removed one is the picture, and a url is not that.
 *
 * None of these nodes carries a `position`, so `fullyInside` refuses them all
 * and no "wholly new" class can land on one — the same guard `deletedCell` and
 * T-223's `swappedOutImage` rely on.
 */
function partNodes(parts: CellPart[]): ElementContent[] {
  return parts.map((part) =>
    part.kind === "image"
      ? {
          type: "element",
          tagName: "img",
          properties: {
            src: part.url,
            alt: part.alt,
            className: [DEL_IMG_CLASS],
          },
          children: [],
        }
      : inlineDeletion({ at: 0, text: part.text, block: false }),
  );
}

/**
 * A cell the new version does not have, built to stand in the column or the
 * row it was spliced into (T-221). Empty `parts` give an empty cell, which is
 * what a cell that showed nothing renders as.
 */
function deletedCell(
  tagName: "th" | "td",
  parts: CellPart[],
  className: string[],
): Element {
  return {
    type: "element",
    tagName,
    properties: { className },
    children: partNodes(parts),
  };
}

/**
 * Splice a paired table's removed columns and rows back into it (T-221).
 * Everything a diff draws elsewhere is a wrapper around content that is on
 * the page; a removed column has none, so this is the one place the pass adds
 * elements. It stays additive all the same: an overlay whose table cannot be
 * found is dropped in silence, exactly as a mark with no text node is.
 *
 * Order is load-bearing. `lost` names cells by their coordinates before any
 * splice; `columns` widen every row, which is what makes a removed row's cells
 * — which already carry a slot for each removed column — line up when they are
 * inserted last.
 */
function applyOverlay(tree: Root, overlay: TableOverlay): void {
  const table = elementStartingAt(tree, "table", overlay.table.start);
  if (table === null) return;
  const head = elementsOf(table, ["thead"])[0] ?? null;
  const body = elementsOf(table, ["tbody"])[0] ?? null;
  const sections = [head, body].filter((s): s is Element => s !== null);
  const rows = sections.flatMap((section) => elementsOf(section, ["tr"]));

  for (const cell of overlay.lost) {
    const row = rows[cell.row];
    if (row === undefined) continue;
    const target = elementsOf(row, ["th", "td"])[cell.col];
    if (target === undefined) continue;
    target.children.push(...partNodes(cell.parts));
  }

  const headRows = head === null ? 0 : elementsOf(head, ["tr"]).length;
  for (const column of [...overlay.columns].sort((a, b) => a.at - b.at)) {
    rows.forEach((row, index) => {
      row.children.splice(
        childIndexOf(row, column.at),
        0,
        deletedCell(index < headRows ? "th" : "td", column.cells[index] ?? [], [
          DEL_CELL_CLASS,
        ]),
      );
    });
  }

  let target = body;
  if (target === null && overlay.rows.length > 0) {
    target = {
      type: "element",
      tagName: "tbody",
      properties: {},
      children: [],
    };
    table.children.push(target);
  }
  if (target === null) return;
  // `row.at` counts the final order from the top of the table, `childIndexOf`
  // from the top of the `<tbody>`, and `headRows` is the difference. It used
  // to be a literal 1, which assumed a header exists and occupies exactly one
  // row of a `<thead>`; a frontmatter grid has neither, and every stand-in
  // row landed one position too high (T-240). An ordinary GFM table still has
  // `headRows === 1`, so its behaviour is unchanged byte for byte.
  for (const row of [...overlay.rows].sort((a, b) => a.at - b.at)) {
    target.children.splice(childIndexOf(target, row.at - headRows), 0, {
      type: "element",
      tagName: "tr",
      properties: { className: [DEL_ROW_CLASS] },
      // The row is coloured as a row; its cells wear no class of their own.
      children: row.cells.map((parts) => deletedCell("td", parts, [])),
    });
  }
}
function hasClass(element: Element, name: string): boolean {
  const classes = element.properties.className;
  return Array.isArray(classes) && classes.includes(name);
}

/** Offset and semantic identity together, never just the matching tag name. */
function matchesBlock(element: Element, ref: StructuralBlockRef): boolean {
  if (
    element.position?.start.offset !== ref.start ||
    element.position?.end.offset !== ref.end
  )
    return false;
  switch (ref.type) {
    case "list":
      return element.tagName === "ol" || element.tagName === "ul";
    case "listItem":
      return element.tagName === "li";
    case "heading":
      return /^h[1-6]$/.test(element.tagName);
    case "code":
      return element.tagName === "pre";
    case "frontmatter":
      return (
        element.tagName === "table" && hasClass(element, FRONTMATTER_CLASS)
      );
    case "tableCell":
      return element.tagName === "td" || element.tagName === "th";
    default:
      return (
        element.tagName ===
        (
          {
            paragraph: "p",
            table: "table",
            tableRow: "tr",
            blockquote: "blockquote",
            image: "img",
          } as Record<string, string>
        )[ref.type]
      );
  }
}

function locatedBlock(
  tree: Root | Element,
  ref: StructuralBlockRef,
): { node: Element; parent: Root | Element } | null {
  for (const child of tree.children) {
    if (child.type !== "element") continue;
    if (matchesBlock(child, ref)) return { node: child, parent: tree };
    const nested = locatedBlock(child, ref);
    if (nested !== null) return nested;
  }
  return null;
}

/** HTML content models matter: in particular, an ol may only receive li. */
function legalChild(parent: Root | Element, child: Element): boolean {
  const tag = child.tagName;
  if (parent.type === "root") {
    return !["li", "tr", "td", "th", "thead", "tbody", "tfoot"].includes(tag);
  }
  switch (parent.tagName) {
    case "ol":
    case "ul":
      return tag === "li";
    case "thead":
    case "tbody":
    case "tfoot":
      return tag === "tr";
    case "tr":
      return tag === "td" || tag === "th";
    case "table":
      return ["thead", "tbody", "tfoot"].includes(tag);
    case "p":
    case "a":
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return tag === "img";
    case "pre":
    case "code":
    case "img":
      return false;
    case "blockquote":
    case "li":
    case "td":
    case "th":
    case "div":
    case "section":
    case "details":
      return !["li", "tr", "td", "th", "thead", "tbody", "tfoot"].includes(tag);
    default:
      return false;
  }
}

/** Preserve independent ordinal values despite splicing old li into a new ol. */
function numberItem(item: Element, value: number, old = false): void {
  item.properties.value = String(value);
  // The explicit number is visible and selectable; the li's value carries
  // the accessible ordinal without announcing the same number twice.
  item.children.unshift({
    type: "element",
    tagName: "span",
    properties: {
      className: old
        ? ["spec-list-number", "spec-list-number-old"]
        : ["spec-list-number"],
      dataAnnotationUi: "",
      ariaHidden: "true",
    },
    children: [{ type: "text", value: `${value}. ` }],
  });
}

function numberList(
  list: Element,
  values?: ReadonlyMap<Element, number>,
  old = false,
): void {
  if (list.tagName !== "ol") return;
  addClass(list, "spec-numbered-ol");
  const start = Number(list.properties.start ?? 1);
  let ordinal = 0;
  for (const child of list.children) {
    if (child.type !== "element" || child.tagName !== "li") continue;
    const value = values?.get(child) ?? start + ordinal;
    if (
      !child.children.some(
        (node) => node.type === "element" && hasClass(node, "spec-list-number"),
      )
    )
      numberItem(child, value, old);
    ordinal++;
  }
}

/** Deleted subtrees lack locations; their own ordered lists still carry start. */
function numberClonedLists(node: Element): void {
  if (node.tagName === "ol") numberList(node, undefined, true);
  for (const child of node.children) {
    if (child.type === "element") numberClonedLists(child);
  }
}

function numberCurrentList(
  list: Element,
  ref: StructuralBlockRef,
  current?: SegmentIndex,
): void {
  const values = new Map<Element, number>();
  if (current !== undefined) {
    for (const block of current.blocks) {
      if (block.parent !== ref.index || block.listItemValue === null) continue;
      const child = list.children.find(
        (node) =>
          node.type === "element" &&
          node.tagName === "li" &&
          node.position?.start.offset === block.start &&
          node.position?.end.offset === block.end,
      );
      if (child?.type === "element") values.set(child, block.listItemValue);
    }
  }
  numberList(list, values);
}

type StructureSlot = { parent: Root | Element; at: number };

/** Last direct rendered child covered by an indexed block with no own element. */
function positionalTail(
  parent: Root | Element,
  ref: StructuralBlockRef,
): RootContent | null {
  let tail: RootContent | null = null;
  for (const child of parent.children as RootContent[]) {
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (
      start === undefined ||
      end === undefined ||
      start >= ref.end ||
      end <= ref.start
    )
      continue;
    tail = child;
  }
  return tail;
}

function pointInsideText(node: Text, cut: number) {
  const start = node.position?.start;
  if (start === undefined) return null;
  let line = start.line;
  let column = start.column;
  for (const char of node.value.slice(0, cut)) {
    if (char === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return { line, column, offset: (start.offset ?? 0) + cut };
}

/**
 * Find a source seam among a semantic parent's actual children. Tight list
 * paragraphs are text nodes here, and inline images may split one exact text
 * node; neither can be represented by an element-only predecessor.
 */
function slotAtRenderedOffset(
  parent: Root | Element,
  offset: number,
  oldNode: Element,
): StructureSlot | null {
  if (!legalChild(parent, oldNode)) return null;
  let seen = 0;
  for (let index = 0; index < parent.children.length; index++) {
    const child = parent.children[index];
    if (child === undefined) continue;
    const length = child.type === "text" ? child.value.length : 0;
    if (offset > seen + length) {
      seen += length;
      continue;
    }
    if (child.type === "text") {
      const cut = offset - seen;
      const left: Text = { type: "text", value: child.value.slice(0, cut) };
      const right: Text = { type: "text", value: child.value.slice(cut) };
      parent.children.splice(index, 1, left, right);
      return { parent, at: index + 1 };
    }
    if (child.type === "element") {
      const nested = slotAtRenderedOffset(child, offset - seen, oldNode);
      if (nested !== null) return nested;
    }
  }
  return offset === seen ? { parent, at: parent.children.length } : null;
}

function slotAtOffset(
  parent: Root | Element,
  offset: number,
  oldNode: Element,
): StructureSlot | null {
  if (!legalChild(parent, oldNode)) return null;
  const children = parent.children as RootContent[];
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (child === undefined) continue;
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (offset <= start) return { parent, at: index };
    if (offset >= end) continue;
    if (
      child.type === "text" &&
      child.position !== undefined &&
      end - start === child.value.length
    ) {
      const cut = offset - start;
      const point = pointInsideText(child, cut);
      if (point === null) return null;
      const left: Text = {
        ...child,
        value: child.value.slice(0, cut),
        position: { start: child.position.start, end: point },
      };
      const right: Text = {
        ...child,
        value: child.value.slice(cut),
        position: { start: point, end: child.position.end },
      };
      children.splice(index, 1, left, right);
      return { parent, at: index + 1 };
    }
    if (child.type === "element") {
      return slotAtOffset(child, offset, oldNode);
    }
    return null;
  }
  return { parent, at: children.length };
}

/** Resolve restricted details shells by retained children, not a root ordinal. */
function detailsSlot(
  tree: Root,
  record: StructuralDeletion,
  oldNode: Element,
  baseline: BaselineTree,
): StructureSlot | null {
  const oldDetails = baselineAncestor(baseline, record.old, "details");
  if (oldDetails === null) return null;
  const targets = new Set<Element>();
  let predecessor: { oldStart: number; node: Element } | null = null;
  for (const anchor of record.retained ?? []) {
    if (baselineAncestor(baseline, anchor.old, "details") !== oldDetails)
      continue;
    const located = locatedBlock(tree, anchor.current);
    if (
      located === null ||
      located.parent.type !== "element" ||
      located.parent.tagName !== "details"
    )
      continue;
    targets.add(located.parent);
    if (
      anchor.old.end <= record.old.start &&
      (predecessor === null || anchor.old.start > predecessor.oldStart)
    )
      predecessor = { oldStart: anchor.old.start, node: located.node };
  }
  if (targets.size !== 1) return null;
  const parent = targets.values().next().value;
  if (parent === undefined || !legalChild(parent, oldNode)) return null;
  if (predecessor !== null) {
    const index = parent.children.indexOf(predecessor.node);
    return index < 0 ? null : { parent, at: index + 1 };
  }
  const summary = parent.children.findIndex(
    (child) => child.type === "element" && child.tagName === "summary",
  );
  return { parent, at: summary + 1 };
}

/** For a table row the indexed table has an unindexed thead/tbody between. */
function insertionParent(
  tree: Root,
  record: StructuralDeletion,
  oldNode: Element,
  baseline: BaselineTree | undefined,
  current?: SegmentIndex,
): StructureSlot | null {
  if (current !== undefined) {
    for (const ref of [record.parent, record.after]) {
      if (ref === null) continue;
      const block = current.blocks[ref.index];
      if (
        block === undefined ||
        block.type !== ref.type ||
        block.start !== ref.start ||
        block.end !== ref.end
      )
        return null;
    }
    if (
      record.after !== null &&
      current.blocks[record.after.index]?.parent !==
        (record.parent?.index ?? null)
    )
      return null;
  }
  if (
    baseline !== undefined &&
    baselineAncestor(baseline, record.old, "details") !== null
  )
    return detailsSlot(tree, record, oldNode, baseline);
  const target =
    record.parent === null
      ? { node: tree as Root | Element }
      : locatedBlock(tree, record.parent);
  if (target === null) return null;
  let parent = target.node;
  if (record.inlineOffset !== undefined) {
    return slotAtRenderedOffset(parent, record.inlineOffset, oldNode);
  }
  if (record.after !== null) {
    const located = locatedBlock(tree, record.after);
    if (located === null) {
      const predecessor = positionalTail(parent, record.after);
      const at =
        predecessor === null
          ? -1
          : (parent.children as RootContent[]).indexOf(predecessor);
      return at < 0 || !legalChild(parent, oldNode)
        ? null
        : { parent, at: at + 1 };
    }
    if (
      record.parent !== null &&
      target.node.type === "element" &&
      target.node.tagName === "table" &&
      oldNode.tagName === "tr"
    ) {
      if (
        located.parent.type !== "element" ||
        !["thead", "tbody", "tfoot"].includes(located.parent.tagName) ||
        !target.node.children.includes(located.parent)
      )
        return null;
      parent = located.parent;
    } else if (located.parent !== parent) {
      return null;
    }
    const at = parent.children.indexOf(located.node);
    return at < 0 || !legalChild(parent, oldNode)
      ? null
      : { parent, at: at + 1 };
  }
  if (
    record.parent !== null &&
    target.node.type === "element" &&
    target.node.tagName === "table" &&
    oldNode.tagName === "tr"
  ) {
    if (parent.type !== "element") return null;
    const section = parent.children.find(
      (child) =>
        child.type === "element" &&
        (oldNode.children.some(
          (cell) => cell.type === "element" && cell.tagName === "th",
        )
          ? child.tagName === "thead"
          : child.tagName === "tbody"),
    );
    if (section?.type !== "element") return null;
    return slotAtOffset(section, record.fallback.at, oldNode);
  }
  return slotAtOffset(parent, record.fallback.at, oldNode);
}

/** A root seam is legal even when a proposed nested parent or slot is gone. */
function fallbackStructure(
  tree: Root,
  record: StructuralDeletion,
  previous: Map<number, Element>,
): void {
  const marker = blockDeletion({ ...record.fallback, block: true });
  const at = record.fallback.at;
  const last = previous.get(at);
  const lastIndex = last === undefined ? -1 : tree.children.indexOf(last);
  const nextIndex = tree.children.findIndex(
    (child) => (child.position?.start.offset ?? -1) >= at,
  );
  const index = lastIndex >= 0 ? lastIndex + 1 : nextIndex;
  if (index === -1) tree.children.push(marker);
  else tree.children.splice(index, 0, marker);
  previous.set(at, marker);
}

function applyStructures(tree: Root, options: Decorations): void {
  const { baselineTree, baselineIndex, currentIndex } = options;
  const consumed = new Set<number>();
  const planned = new Set(options.structures.map((record) => record.old.index));
  const lastAtSeam = new Map<string, Element>();
  const fallbackAtSeam = new Map<number, Element>();
  const records = [...options.structures].sort(
    (a, b) =>
      (a.parent?.index ?? -1) - (b.parent?.index ?? -1) ||
      (a.after?.index ?? -1) - (b.after?.index ?? -1) ||
      a.order - b.order ||
      a.old.start - b.old.start,
  );
  for (const record of records) {
    // A parent's semantic clone (or its fallback) already contains its children.
    let ancestor = baselineIndex?.blocks[record.old.index]?.parent ?? null;
    let covered = false;
    while (ancestor !== null && baselineIndex !== undefined) {
      if (planned.has(ancestor) || consumed.has(ancestor)) {
        covered = true;
        break;
      }
      ancestor = baselineIndex.blocks[ancestor]?.parent ?? null;
    }
    if (covered || consumed.has(record.old.index)) continue;
    consumed.add(record.old.index);
    const oldBlock = baselineIndex?.blocks[record.old.index];
    const oldNode =
      baselineTree !== undefined &&
      (oldBlock === undefined ||
        (oldBlock.start === record.old.start &&
          oldBlock.end === record.old.end &&
          oldBlock.type === record.old.type))
        ? extractBaselineNode(baselineTree, record.old)
        : null;
    if (oldNode === null) {
      fallbackStructure(tree, record, fallbackAtSeam);
      continue;
    }
    const slot = insertionParent(
      tree,
      record,
      oldNode,
      baselineTree,
      currentIndex,
    );
    if (slot === null) {
      fallbackStructure(tree, record, fallbackAtSeam);
      continue;
    }
    const seam = `${record.parent?.index ?? "root"}:${record.after?.index ?? "front"}:${record.old.type === "image" ? record.fallback.at : ""}`;
    const preceding = lastAtSeam.get(seam);
    const at =
      preceding === undefined
        ? slot.at
        : slot.parent.children.indexOf(preceding) + 1;
    if (
      at < 0 ||
      (preceding !== undefined && !slot.parent.children.includes(preceding))
    ) {
      fallbackStructure(tree, record, fallbackAtSeam);
      continue;
    }
    addClass(oldNode, "spec-del-structure");
    if (oldNode.tagName === "li") {
      if (
        slot.parent.type === "element" &&
        slot.parent.tagName === "ol" &&
        record.parent !== null
      )
        numberCurrentList(slot.parent, record.parent, currentIndex);
      const value = oldBlock?.listItemValue;
      if (value !== null && value !== undefined) {
        if (record.parent === null) {
          fallbackStructure(tree, record, fallbackAtSeam);
          continue;
        }
        if (slot.parent.type === "element" && slot.parent.tagName === "ul") {
          // This one old ordered item keeps its numeral without replacing
          // the current unordered list's marker semantics.
          addClass(oldNode, "spec-old-ordered-item");
        }
        numberItem(oldNode, value, true);
      } else if (
        slot.parent.type === "element" &&
        slot.parent.tagName === "ol"
      ) {
        addClass(oldNode, "spec-old-unordered-item");
      }
    }
    numberClonedLists(oldNode);
    slot.parent.children.splice(at, 0, oldNode);
    lastAtSeam.set(seam, oldNode);
  }
}

/**
 * Split one text node around the decorations that touch it. Returns null
 * when nothing applies, so untouched nodes keep their identity (T-60: a
 * rebuilt text node collapses any live selection sitting in it).
 */
function decorateText(
  node: Text,
  source: string,
  spans: RangeLookup<SpanDecoration>,
  deletions: RangeLookup<DeletionDecoration>,
  placed: Set<DeletionDecoration>,
  inCode: boolean,
): ElementContent[] | null {
  const from = node.position?.start.offset;
  const to = node.position?.end.offset;
  if (from === undefined || to === undefined) return null;

  const hits = hitsOf(spans, from, to);
  const cuts = deletions(from, to).filter((d) => !placed.has(d));
  if (hits.length === 0 && cuts.length === 0) return null;

  // An inline code span's text carries the span's position, backticks and
  // all. `SourceSegment.lead` puts its content dead centre, and offsets are
  // measured from there (T-695); a decoration that stopped on a backtick is
  // clamped onto the content's edge.
  const length = node.value.length;
  const pad = (to - from - length) / 2;
  const pieces: TextPiece[] = inCode
    ? [
        {
          at: 0,
          length,
          start: from + pad,
          end: to - pad,
          exact: Number.isInteger(pad),
          line: 0,
        },
      ]
    : piecesOfText(source, from, to, node.value);

  // Entities and escapes make the source span longer than the value, so
  // offsets inside the node mean nothing. Decorate it whole or not at all.
  if (pieces.every((piece) => !piece.exact)) {
    if (hits.length === 0) return null;
    return wrap(
      [{ type: "text", value: node.value }],
      kindsOf(hits),
      hits.find((h) => h.key !== undefined)?.key,
    );
  }

  const spanned = hits.map((hit) => ({
    hit,
    from: offsetInText(pieces, hit.start, "start"),
    to: offsetInText(pieces, hit.end, "end"),
  }));
  const cutAt = new Map(
    cuts.map((cut) => [cut, offsetInText(pieces, cut.at, "start")]),
  );
  const points = new Set<number>([0, length, ...cutAt.values()]);
  for (const span of spanned) points.add(span.from).add(span.to);
  const ordered = [...points].sort((a, b) => a - b);

  const out: ElementContent[] = [];
  // Marks alike and side by side are one: a run over a line break comes as a
  // range for each of its lines.
  let run: {
    from: number;
    to: number;
    kinds: SpanKind[];
    key: string | undefined;
  } | null = null;
  const flush = () => {
    if (run === null) return;
    const text: Text = {
      type: "text",
      value: node.value.slice(run.from, run.to),
    };
    out.push(
      ...(run.kinds.length === 0 ? [text] : wrap([text], run.kinds, run.key)),
    );
    run = null;
  };
  for (let i = 0; i < ordered.length; i++) {
    const at = ordered[i];
    if (at === undefined) continue;
    for (const cut of cuts) {
      if (cutAt.get(cut) !== at || placed.has(cut)) continue;
      flush();
      placed.add(cut);
      out.push(inlineDeletion(cut));
    }
    const next = ordered[i + 1];
    if (next === undefined || next <= at) continue;
    const covering = spanned
      .filter((span) => span.from <= at && span.to >= next)
      .map((span) => span.hit);
    const kinds = kindsOf(covering);
    const key = covering.find((h) => h.key !== undefined)?.key;
    if (run !== null && run.key === key && run.kinds.join() === kinds.join()) {
      run.to = next;
    } else {
      flush();
      run = { from: at, to: next, kinds, key };
    }
  }
  flush();
  return out;
}

/**
 * Decorate an element without entering it — the whole thing is marked, or
 * none of it is. Returns null when nothing applies, so untouched elements
 * keep their identity the way untouched text nodes do.
 *
 * Links take this route because their rendered contents are not their
 * source contents: `IssueLink` drops the children and renders the title it
 * fetched, so a mark painted inside is thrown away with them, and
 * `MarkdownLink` reads `node.children[0]` as a single text node to decide
 * whether a bare URL becomes a chip — a mark spliced in there quietly
 * downgrades the link (T-164). Marking part of a link would say little
 * anyway: it is one thing to click, and the anchor keeps the exact columns
 * regardless.
 */
function decorateAtomic(
  element: Element,
  spans: RangeLookup<SpanDecoration>,
  deletions: RangeLookup<DeletionDecoration>,
  placed: Set<DeletionDecoration>,
): ElementContent[] | null {
  const from = element.position?.start.offset;
  const to = element.position?.end.offset;
  if (from === undefined || to === undefined) return null;

  const hits = hitsOf(spans, from, to);
  // Strictly inside: a caret on either edge belongs to the neighbouring
  // text node, which claims it under the same closed interval as always.
  const cuts = deletions(from, to).filter(
    (d) => !placed.has(d) && d.at > from && d.at < to,
  );
  if (hits.length === 0 && cuts.length === 0) return null;

  const out: ElementContent[] = wrap(
    [element],
    kindsOf(hits),
    hits.find((h) => h.key !== undefined)?.key,
  );
  for (const cut of cuts) {
    placed.add(cut);
    out.push(inlineDeletion(cut));
  }
  return out;
}

/**
 * The whole-block class a `<pre>` wears when a mark reaches into it, or
 * null. pierre owns the inside of a code block (T-31), so a span crossing
 * one has no text node to land on and the block itself has to say it.
 * Insertions are already covered: a wholly-new fence gets INS_BLOCK_CLASS
 * from `blocks`, and word-level diffs only ever map onto prose.
 */
function markBlockClass(
  element: Element,
  spans: RangeLookup<SpanDecoration>,
): string | null {
  const from = element.position?.start.offset;
  const to = element.position?.end.offset;
  if (from === undefined || to === undefined) return null;
  const kinds = kindsOf(hitsOf(spans, from, to));
  // Outermost of NESTING wins, as it would if the two could nest here.
  if (kinds.includes("comment")) return COMMENT_BLOCK_CLASS;
  return kinds.includes("draft") ? DRAFT_BLOCK_CLASS : null;
}

/**
 * Rehype plugin painting source-offset decorations onto the rendered tree
 * (T-142). Text spans without a host are left alone, but structural removals
 * that cannot be restored as semantic nodes leave one source marker instead.
 *
 * Two kinds of element are decorated whole instead of entered — code
 * blocks, whose contents belong to pierre, and links, whose contents
 * belong to `IssueLink`. Both still carry an outer class or wrapper, which
 * is how a mark reaching into either still shows (T-164).
 *
 * A fence is walled off twice over, and opening either wall alone changes
 * nothing. Its text never enters `SegmentIndex.text` or `segments` (T-211),
 * so no decoration is ever computed for one; and `MarkdownPre` builds what it
 * hands pierre's CodeView out of the `<pre>`'s text children alone, so an
 * injected `<ins>` takes the code it wraps out of the display with it (T-31).
 * Which line of a fence moved is answered outside this plugin entirely, by
 * handing pierre both versions of the body (T-343).
 */
export function rehypeDecorations(options: Decorations = NO_DECORATIONS) {
  const spans = options.spans;
  const deletions = options.deletions;
  const blocks = options.blocks;
  const tables = options.tables;
  const images = options.images;
  // The second argument is the file the tree was read from, the markdown.
  return (tree: Root, file: { toString: () => string }) => {
    if (!hasDecorations(options)) return;
    const source = String(file);
    const spansAt = rangeLookup(
      spans,
      (span) => span.start,
      (span) => span.end,
    );
    const blocksAt = rangeLookup(
      blocks,
      (block) => block.start,
      (block) => block.end,
    );
    const inlineAt = rangeLookup(
      deletions.filter((d) => !d.block),
      (deletion) => deletion.at,
      (deletion) => deletion.at,
    );
    const placed = new Set<DeletionDecoration>();

    const visit = (
      parent: Root | Element,
      insideAdded: boolean,
      insideTable: boolean,
    ): void => {
      const next: ElementContent[] = [];
      let changed = false;
      for (const child of parent.children as ElementContent[]) {
        if (child.type === "element") {
          // The class goes on the outermost element of a wholly-new range
          // and nowhere below it, but the walk carries on regardless: an
          // annotation anchored inside still has its mark to paint.
          let added = insideAdded;
          if (!added && fullyInside(child, blocksAt)) {
            addClass(child, INS_BLOCK_CLASS);
            added = true;
          }
          if (child.tagName === "a") {
            const pieces = decorateAtomic(child, spansAt, inlineAt, placed);
            if (pieces === null) next.push(child);
            else {
              next.push(...pieces);
              changed = true;
            }
            continue;
          }
          if (child.tagName === "pre") {
            const wash = markBlockClass(child, spansAt);
            if (wash !== null) addClass(child, wash);
            next.push(child);
            continue;
          }
          // A swapped image is marked on the `<img>` itself, never through
          // `blocks` and `fullyInside` (T-223): those put the class on the
          // outermost element of the range, which is the `<p>` when the image
          // has a paragraph to itself and the `<img>` when it does not — and
          // the `<p>` would then wrap the old image's `<del>` in the green
          // that means "new". No wrapper element either: `markdown-view.tsx`
          // decides whether a paragraph turns into a `<div>` by asking
          // whether an `<img>` is a direct child of the `<p>`, and a flex
          // container in between would both break that test and produce a
          // `<div>` inside a `<p>`. In a table cell, side by side is two
          // `inline-block`s; elsewhere the `<img>` only carries the old
          // address, and the two are drawn in React (T-722), which knows what
          // the files are.
          // An author's pair (T-767) is a comparison already: a swap of
          // either of its images marks it changed and leaves its sides alone.
          if (child.tagName === "img" && isPairImage(child)) {
            const at = child.position?.start.offset;
            // Absent when the first image had no position: NaN, no match.
            const beforeAt = Number(child.properties.dataPairBeforeAt);
            const touched = images.some(
              (image) =>
                image.at.start === at ||
                (Number.isFinite(beforeAt) && image.at.start === beforeAt),
            );
            if (touched && !added) addClass(child, INS_BLOCK_CLASS);
            next.push(child);
            continue;
          }
          if (child.tagName === "img") {
            const swap = images.find(
              (image) => image.at.start === child.position?.start.offset,
            );
            if (swap === undefined) {
              next.push(child);
              continue;
            }
            if (!added) addClass(child, INS_BLOCK_CLASS);
            if (swap.old !== null && !insideTable) {
              addClass(child, IMG_COMPARE_CLASS);
              child.properties.dataSwapSrc = swap.old.url;
              child.properties.dataSwapAlt = swap.old.alt;
              child.properties.dataSwapPlace = placeOf(child, parent);
            } else if (swap.old !== null) {
              addClass(child, IMG_NEW_CLASS);
              next.push(swappedOutImage(swap.old));
              // Only now: `addClass` edits in place and leaves the node's
              // identity alone, but splicing a sibling in means `next` has to
              // replace `parent.children` or the new element is lost (T-60 is
              // why that distinction is worth keeping).
              changed = true;
            }
            next.push(child);
            continue;
          }
          visit(child, added, insideTable || child.tagName === "table");
          next.push(child);
          continue;
        }
        if (child.type !== "text") {
          next.push(child);
          continue;
        }
        const pieces = decorateText(
          child,
          source,
          spansAt,
          inlineAt,
          placed,
          parent.type === "element" && parent.tagName === "code",
        );
        if (pieces === null) next.push(child);
        else {
          next.push(...pieces);
          changed = true;
        }
      }
      if (changed) parent.children = next as typeof parent.children;
    };
    visit(tree, false, false);

    // Structural deletions have no host inside the text; they go between
    // the blocks, at the seam the removed content left behind. Placed back
    // to front so earlier splices don't move later insertion points.
    const structural = deletions
      .filter((d) => d.block)
      .sort((a, b) => b.at - a.at);
    for (const deletion of structural) {
      const index = (tree.children as RootContent[]).findIndex(
        (child) => (child.position?.start.offset ?? -1) >= deletion.at,
      );
      const marker = blockDeletion(deletion);
      if (index === -1) tree.children.push(marker);
      else tree.children.splice(index, 0, marker);
    }

    for (const overlay of tables) applyOverlay(tree, overlay);
    applyStructures(tree, options);
  };
}
