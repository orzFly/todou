import {
  CODE_CONTENT_START_ATTR,
  SOURCE_LINE_ATTR,
} from "@orz/ui-markdown/lib/rehype-source-lines";
import type { Nodes } from "mdast";
import { charMapOf } from "./char-map.ts";
import {
  codeLinesOf,
  isDiagram,
  isPlaceless,
  type SourceSpan,
  ticksOf,
} from "./quote-cut.ts";
import { parseSourceSpan, SOURCE_SPAN_ATTR } from "./rehype-source-span.ts";
import { parsedDocument } from "./spec-parse.ts";

type Point = { node: Node; offset: number };

/** The two ends of a selection, seen into shadow roots. */
export type SelectionEnds = { start: Point; end: Point };

/** Some letters of a text that are selected, or a picture that is. */
type Leaf = { node: Text | Element; from: number; to: number };

const PICTURES = "img, svg, canvas, video, iframe, object";
/** An icon, as of a button or a file, says nothing that is not said beside it. */
const ICONS = "[aria-hidden=true], [aria-hidden=true] *, button *";
/** The text of a code block, in rows or not; a patch's is the files' own. */
const PLAIN_CODE = "pre:not([data-diff]) > code";
/** What an element is drawn from, where one node is all there is in another. */
const DRAWN_FROM: Record<string, readonly string[]> = {
  a: ["link", "linkReference"],
  code: ["inlineCode"],
  del: ["delete"],
  em: ["emphasis"],
  img: ["image", "imageReference"],
  li: ["listItem", "footnoteDefinition"],
  p: ["paragraph"],
  strong: ["strong"],
};

const parentOf = (node: Node): Node | null =>
  node instanceof ShadowRoot ? node.host : node.parentNode;

/** Whether `node` is `container` or in it, shadow roots included. */
export function holds(container: Element, node: Node): boolean {
  for (let at: Node | null = node; at !== null; at = parentOf(at)) {
    if (at === container) return true;
  }
  return false;
}

function shadowRootsIn(scope: Element | ShadowRoot): ShadowRoot[] {
  const own = scope instanceof Element ? scope.shadowRoot : null;
  return [
    ...(own === null ? [] : [own, ...shadowRootsIn(own)]),
    ...[...scope.querySelectorAll("*")].flatMap(({ shadowRoot }) =>
      shadowRoot === null ? [] : [shadowRoot, ...shadowRootsIn(shadowRoot)],
    ),
  ];
}

/** What is selected, with an end in one of `shadowRoots` told as it is. */
function composedRange(
  selection: Selection,
  shadowRoots: ShadowRoot[],
): AbstractRange | undefined {
  if (typeof selection.getComposedRanges !== "function") return undefined;
  // Its first form, an older Safari's, takes the roots one by one.
  for (const args of [[{ shadowRoots }], shadowRoots]) {
    try {
      return Reflect.apply(selection.getComposedRanges, selection, args)[0];
    } catch {}
  }
  return undefined;
}

/**
 * What is selected on the page, as the reader sees it from `container`. A
 * range is no guide where a code block is about, whose lines are in a shadow
 * root: Chrome tells of one collapsed beside it, and WebKit of none.
 */
function selectionEnds(container: Element): SelectionEnds | null {
  const selection = window.getSelection();
  if (selection === null) return null;
  const range =
    composedRange(selection, shadowRootsIn(container)) ??
    (selection.rangeCount > 0 ? selection.getRangeAt(0) : null);
  if (range === null || range.collapsed) return null;
  return {
    start: { node: range.startContainer, offset: range.startOffset },
    end: { node: range.endContainer, offset: range.endOffset },
  };
}

/** Which side of `container` a point outside it is on. */
function sideOf(
  container: Element,
  { node, offset }: Point,
): "before" | "after" {
  let at = node;
  let place = offset;
  for (
    let root = at.getRootNode();
    root instanceof ShadowRoot && root !== container.getRootNode();
    root = at.getRootNode()
  ) {
    at = root.host;
    place = 0;
  }
  const own = document.createRange();
  own.selectNodeContents(container);
  return own.comparePoint(at, place) < 0 ? "before" : "after";
}

/** Whether a reader cannot select it, though a selection may run over it. */
function isUnselectable(leaf: Leaf, container: Element): boolean {
  for (let at = parentOf(leaf.node); at !== null; at = parentOf(at)) {
    if (!(at instanceof Element)) continue;
    const { userSelect, webkitUserSelect } = getComputedStyle(at);
    const own = userSelect || webkitUserSelect || "auto";
    if (own !== "auto") return own === "none";
    if (at === container) break;
  }
  return false;
}

/** `node`, and all that it is drawn in, slots included. */
function boxesOf(node: Node): Set<Node> {
  const boxes = new Set<Node>();
  const add = (from: Node) => {
    for (let at: Node | null = from; at !== null; at = parentOf(at)) {
      if (boxes.has(at)) return;
      boxes.add(at);
      if ("assignedSlot" in at && at.assignedSlot instanceof Element) {
        add(at.assignedSlot);
      }
    }
  };
  add(node);
  return boxes;
}

/** What of `container` is between the ends and is not blank, in order. */
function leavesIn(container: Element, { start, end }: SelectionEnds): Leaf[] {
  let inside = false;
  if (!holds(container, start.node)) {
    if (sideOf(container, start) === "after") return [];
    inside = true;
  }
  if (!holds(container, end.node) && sideOf(container, end) === "before") {
    return [];
  }
  const leaves: Leaf[] = [];
  const startBoxes = boxesOf(start.node);
  const endBoxes = boxesOf(end.node);
  let done = false;
  const visit = (node: Node) => {
    // A long document is not gone through for what is far down in it.
    if (!inside && !startBoxes.has(node)) {
      done = endBoxes.has(node);
      return;
    }
    if (node instanceof Text) {
      if (node === start.node) inside = true;
      const from = node === start.node ? start.offset : 0;
      const to = node === end.node ? end.offset : node.length;
      if (inside && node.data.slice(from, to).trim() !== "") {
        leaves.push({ node, from, to });
      }
      if (node === end.node) done = true;
      return;
    }
    if (node instanceof Element) {
      if (node.localName === "style" || node.localName === "script") return;
      if (node.matches(PICTURES)) {
        // Three clicks on a paragraph end before the first word of a diagram
        // under it, and that is in the diagram.
        const words = document.createRange();
        words.selectNodeContents(node);
        const hasStart = holds(node, start.node);
        const hasEnd = holds(node, end.node);
        if (hasStart) words.setStart(start.node, start.offset);
        if (hasEnd) words.setEnd(end.node, end.offset);
        const isCut = hasStart || hasEnd;
        if (hasStart) inside = true;
        if (
          inside &&
          !node.matches(ICONS) &&
          !(isCut && words.toString().trim() === "")
        ) {
          leaves.push({ node, from: 0, to: 0 });
        }
        if (hasEnd) done = true;
        return;
      }
    }
    const content = (node instanceof Element && node.shadowRoot) || node;
    if (content !== node) {
      if (node === start.node) inside = true;
      if (node === end.node && end.offset === 0) done = true;
    }
    const kids =
      content instanceof HTMLSlotElement
        ? content.assignedNodes({ flatten: true })
        : [...content.childNodes];
    for (let i = 0; i <= kids.length && !done; i++) {
      if (content === start.node && i === start.offset) inside = true;
      if (content === end.node && i === end.offset) done = true;
      const kid = kids[i];
      if (!done && kid !== undefined) visit(kid);
    }
    if (content !== node && node === end.node) done = true;
  };
  visit(container);
  return leaves;
}

/** Whether it is there to be read and picked. What a button says is no words. */
const isWords = (leaf: Leaf, scope: Element) =>
  leaf.node.parentElement?.closest("button") == null &&
  !isUnselectable(leaf, scope);

/** Whether the page draws it: a selection runs on over what is folded away. */
function isDrawn({ node }: Leaf): boolean {
  let box = node instanceof Element ? node : node.parentElement;
  // Of one with no box of its own the browser says that it is not seen.
  while (box !== null && getComputedStyle(box).display === "contents") {
    box = box.parentElement;
  }
  return box?.checkVisibility?.() ?? true;
}

/**
 * The ends drawn in to the first and the last thing that is picked between
 * them in `scope`, null where nothing is, whatever is in `aside` left out.
 * Three clicks end at the start of whatever is next, and a drag may, with no
 * letter of it picked (T-1315).
 */
export function pickedIn(
  scope: Element,
  ends: SelectionEnds,
  aside: Element | null = null,
): SelectionEnds | null {
  const leaves = leavesIn(scope, ends);
  const isPicked = (leaf: Leaf) =>
    !aside?.contains(leaf.node) && isWords(leaf, scope) && isDrawn(leaf);
  const first = leaves.find(isPicked);
  const last = leaves.findLast(isPicked);
  return first === undefined || last === undefined
    ? null
    : {
        start: { node: first.node, offset: first.from },
        end: { node: last.node, offset: last.to },
      };
}

/**
 * Whether all the words of `scope` between the ends are of `container`, though
 * an end may be past it: three clicks end at the start of whatever is next, the
 * time of an action's row say (T-1314).
 */
export function isAllIn(
  container: Element,
  scope: Element,
  ends: SelectionEnds,
): boolean {
  if (holds(container, ends.start.node) && holds(container, ends.end.node))
    return true;
  return leavesIn(scope, ends).every(
    (leaf) => holds(container, leaf.node) || !isWords(leaf, scope),
  );
}

/**
 * Whether the reader has something of the page selected. What is typed in a
 * field is not of the page, and a mere caret in one is told as a range with
 * ends on either side of it.
 */
export function hasWordsSelected(): boolean {
  const ends = selectionEnds(document.body);
  return (
    ends !== null &&
    leavesIn(document.body, ends).some(
      ({ node }) =>
        node.parentElement?.closest("textarea, [contenteditable=true]") == null,
    )
  );
}

const bare = (text: string) => text.replace(/\s+/g, "");

/** The letters of a node, and where in the source each is; no spaces. */
type Letters = { text: string; from: number[]; to: number[] };

/** A child of a drawn element, and where in the source it is from, if known. */
type Part = {
  node: Text | Element;
  span: SourceSpan | null;
  /** For a text: which of the letters around it its own start at. */
  first?: number;
};

/** Finds where in `body` the things drawn from it in `container` are from. */
class Finder {
  private readonly container: Element;
  private readonly body: string;
  private readonly root: Nodes;
  /** By the offsets they are between, the outer of two first. */
  private readonly nodes = new Map<string, Nodes[]>();
  /** By the lines they are on, which is all that is said of them. */
  private readonly codes = new Map<string, Extract<Nodes, { type: "code" }>>();

  constructor(container: Element, body: string) {
    this.container = container;
    this.body = body;
    this.root = parsedDocument(body) as Nodes;
    const visit = (node: Nodes) => {
      const { start, end } = node.position ?? {};
      if (node !== this.root && start !== undefined && end !== undefined) {
        const key = `${start.offset}-${end.offset}`;
        this.nodes.set(key, [...(this.nodes.get(key) ?? []), node]);
        if (node.type === "code") {
          this.codes.set(`${start.line}-${end.line}`, node);
        }
      }
      if ("children" in node) for (const child of node.children) visit(child);
    };
    visit(this.root);
  }

  /** Where a leaf is from, or null for one that is not from the source. */
  spanOf(leaf: Leaf): SourceSpan | null {
    for (
      let el = parentOf(leaf.node);
      el !== null && el !== this.container;
      el = parentOf(el)
    ) {
      if (!(el instanceof Element)) continue;
      const code = this.codeOf(el);
      if (code !== null) return this.inCode(leaf, el, code);
      const span = this.stampOf(el);
      if (span !== null) return this.inElement(leaf, el, span);
    }
    // A tag that is drawn as it is written is in no element of its own.
    const parent = leaf.node.parentElement;
    return parent === null ? null : this.inElement(leaf, parent, null);
  }

  private stampOf(el: Element): SourceSpan | null {
    return parseSourceSpan(el.getAttribute(SOURCE_SPAN_ATTR));
  }

  private codeOf(el: Element) {
    return el.hasAttribute(CODE_CONTENT_START_ATTR)
      ? (this.codes.get(el.getAttribute(SOURCE_LINE_ATTR) ?? "") ?? null)
      : null;
  }

  private inElement(
    leaf: Leaf,
    el: Element,
    span: SourceSpan | null,
  ): SourceSpan | null {
    const node = span === null ? this.root : this.nodeOf(el, span);
    // An address the project's settings made a link of: no part of it is one.
    if (node === null && el.localName === "a") return span;
    if (span !== null && node !== null && isPlaceless(node)) return span;
    const letters =
      node === null
        ? this.lettersAsWritten(span as SourceSpan)
        : this.lettersOf(node);
    const parts = this.partsOf(el);
    let at = 0;
    for (const part of parts) {
      if (part.span !== null) {
        const { to } = part.span;
        const past = letters.from.findIndex((from) => from >= to);
        at = Math.max(at, past === -1 ? letters.from.length : past);
      } else if (part.node instanceof Text) {
        const text = bare(part.node.data);
        const first = text === "" ? -1 : letters.text.indexOf(text, at);
        if (first === -1) continue;
        at = first + text.length;
        part.first = first;
        part.span = {
          from: letters.from[first] ?? 0,
          to: letters.to[at - 1] ?? 0,
        };
      }
    }
    const own = parts.findIndex(({ node }) => holdsLeaf(node, leaf.node));
    const part = parts[own];
    if (part === undefined) return span;
    if (part.first !== undefined && part.node instanceof Text) {
      const before = bare(part.node.data.slice(0, leaf.from)).length;
      const length = bare(part.node.data.slice(leaf.from, leaf.to)).length;
      const first = part.first + before;
      return {
        from: letters.from[first] ?? 0,
        to: letters.to[first + length - 1] ?? 0,
      };
    }
    if (part.span !== null) return part.span;
    if (part.node instanceof Text || node === null) return span;
    return this.between(parts, own, node) ?? span;
  }

  /**
   * Where a thing that does not say so is from, a reference or a file drawn as
   * what it names: it stands between two that do, in the source as well.
   */
  private between(
    parts: readonly Part[],
    own: number,
    node: Nodes,
  ): SourceSpan | null {
    let first = own;
    let last = own;
    const isPlaced = (at: number) => (parts[at]?.span ?? null) !== null;
    while (first > 0 && !isPlaced(first - 1)) first--;
    while (last < parts.length - 1 && !isPlaced(last + 1)) last++;
    const inside = "children" in node ? node.children.flatMap(phrasesOf) : [];
    const from =
      parts[first - 1]?.span?.to ?? inside[0]?.position?.start.offset;
    const to =
      parts[last + 1]?.span?.from ?? inside.at(-1)?.position?.end.offset;
    if (from === undefined || to === undefined) return null;
    const drawn = parts
      .slice(first, last + 1)
      .filter(({ node }) => node instanceof Element);
    const written = inside.flatMap(({ type, position }) => {
      const start = position?.start.offset ?? -1;
      const end = position?.end.offset ?? -1;
      // A tag is words as well, drawn as it is written.
      return type === "text" || type === "html" || start < from || end > to
        ? []
        : [{ from: start, to: end }];
    });
    const which = drawn.indexOf(parts[own] as Part);
    return drawn.length === written.length
      ? (written[which] ?? null)
      : { from, to };
  }

  private nodeOf(el: Element, { from, to }: SourceSpan): Nodes | null {
    const [outer, ...inner] = this.nodes.get(`${from}-${to}`) ?? [];
    if (outer === undefined) return null;
    const types = DRAWN_FROM[el.localName] ?? [];
    return [outer, ...inner].find(({ type }) => types.includes(type)) ?? outer;
  }

  private partsOf(el: Element): Part[] {
    return [...el.childNodes].flatMap((node): Part[] => {
      if (node instanceof Text) return [{ node, span: null }];
      if (!(node instanceof Element)) return [];
      // Around the line of a task, and the source has no such thing.
      if (node.localName === "label") return this.partsOf(node);
      if (node.localName === "br" || node.localName === "input") return [];
      const code = this.codeOf(node)?.position;
      const span =
        code === undefined
          ? this.stampOf(node)
          : { from: code.start.offset ?? 0, to: code.end.offset ?? 0 };
      return [{ node, span }];
    });
  }

  private lettersOf(node: Nodes): Letters {
    const all: Letters = { text: "", from: [], to: [] };
    const phrases = "children" in node ? node.children.flatMap(phrasesOf) : [];
    for (const phrase of node.type === "inlineCode" ? [node] : phrases) {
      if (!("value" in phrase) || phrase.type === "code") continue;
      const isCode = phrase.type === "inlineCode";
      // A code span in a sentence is an element of its own.
      if (isCode && phrase !== node) continue;
      const start = phrase.position?.start.offset ?? 0;
      const end = phrase.position?.end.offset ?? 0;
      const marks = isCode ? ticksOf(this.body, phrase).length : 0;
      const map = charMapOf(
        this.body,
        start + marks,
        end - marks,
        phrase.value,
        { code: isCode },
      );
      for (let i = 0; i < phrase.value.length; i++) {
        const letter = phrase.value[i] ?? "";
        if (/\s/.test(letter)) continue;
        all.text += letter;
        all.from.push(map?.from[i] ?? start);
        all.to.push(map?.to[i] ?? end);
      }
    }
    return all;
  }

  /** The letters of what is drawn as it is written, past the tag around it. */
  private lettersAsWritten({ from, to }: SourceSpan): Letters {
    const all: Letters = { text: "", from: [], to: [] };
    const open = this.body.indexOf(">", from) + 1;
    for (let at = open > from && open <= to ? open : from; at < to; at++) {
      const letter = this.body[at] ?? "";
      if (/\s/.test(letter)) continue;
      all.text += letter;
      all.from.push(at);
      all.to.push(at + 1);
    }
    return all;
  }

  /**
   * Where in a code block a leaf is from, by the line it is drawn on. One that
   * is on none (a line's number, the frame's title) is not from the source,
   * unless there are no lines: the block is a diagram, or a patch, whose rows
   * number the lines of the files it changes.
   */
  private inCode(
    leaf: Leaf,
    fence: Element,
    code: Extract<Nodes, { type: "code" }>,
  ): SourceSpan | null {
    const whole = {
      from: code.position?.start.offset ?? 0,
      to: code.position?.end.offset ?? 0,
    };
    const starts = codeLinesOf(this.body, code);
    const hasLines = [fence, ...shadowRootsIn(fence)].some(
      (scope) => scope.querySelector(PLAIN_CODE) !== null,
    );
    if (starts === null || isDiagram(code) || !hasLines) return whole;
    const lines = code.value.split("\n");
    const at = (line: number, column: number) =>
      (starts[line] ?? whole.to) + Math.min(column, lines[line]?.length ?? 0);
    const own = leaf.node.parentElement;
    const row = own?.closest("[data-line]") ?? null;
    if (row !== null) {
      const line = Number(row.getAttribute("data-line")) - 1;
      const before = textBefore(row, leaf.node);
      return {
        from: at(line, before + leaf.from),
        to: at(line, before + leaf.to),
      };
    }
    // A block far down the page has no rows yet, only its text.
    const plain = own?.closest(PLAIN_CODE) ?? null;
    if (plain === null || plain.querySelector("[data-line]") !== null) {
      return null;
    }
    const before = textBefore(plain, leaf.node);
    const place = (offset: number) => {
      const passed = code.value.slice(0, offset).split("\n");
      return at(passed.length - 1, passed.at(-1)?.length ?? 0);
    };
    return { from: place(before + leaf.from), to: place(before + leaf.to) };
  }
}

/** What a block says itself: a tight item says what its paragraph does. */
function phrasesOf(node: Nodes): Nodes[] {
  return node.type === "paragraph" ? node.children : [node];
}

const holdsLeaf = (node: Text | Element, leaf: Text | Element) =>
  node === leaf || (node instanceof Element && holds(node, leaf));

function textBefore(scope: Element, node: Node): number {
  const before = document.createRange();
  before.setStart(scope, 0);
  before.setEndBefore(node);
  return before.toString().length;
}

/**
 * Which part of `body`, drawn in `container`, is between the ends; null where
 * none of it is. A selection that runs on past the container is taken as far
 * as it is in it.
 */
export function spanBetween(
  container: Element,
  body: string,
  ends: SelectionEnds,
): SourceSpan | null {
  const leaves = leavesIn(container, ends);
  if (leaves.length === 0) return null;
  const finder = new Finder(container, body);
  const firstOf = (from: readonly Leaf[]) => {
    for (const leaf of from) {
      // Three clicks on a paragraph end past the title of a frame under it.
      if (isUnselectable(leaf, container)) continue;
      const span = finder.spanOf(leaf);
      if (span !== null) return span;
    }
    return null;
  };
  const start = firstOf(leaves);
  const end = firstOf(leaves.reverse());
  if (start === null || end === null) return null;
  return {
    from: Math.min(start.from, end.from),
    to: Math.max(start.to, end.to),
  };
}

/** `spanBetween` for what is selected on the page now. */
export function selectedSpan(
  container: Element,
  body: string,
): SourceSpan | null {
  const ends = selectionEnds(container);
  return ends === null ? null : spanBetween(container, body, ends);
}
