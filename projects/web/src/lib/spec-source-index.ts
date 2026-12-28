import type { Nodes } from "mdast";
import type { LineRange } from "./spec-changes.ts";
import { parsedDocument } from "./spec-parse.ts";

/**
 * Blocks that hold phrasing content directly. Everything between two of
 * them renders as a break — two paragraphs, a heading and its body, two
 * table cells — so the flattened text puts a newline there and a word
 * never straddles the boundary. Emphasis, links and the like are NOT on
 * this list: `a **b** c` is one flow and reads as "a b c".
 *
 * A fence is a leaf too and owns a group of its own (T-211), as is an image
 * since T-223, but they hold no prose and so are handled apart from these:
 * their groups never reach the flattened text.
 */
const LEAF_BLOCKS = new Set(["paragraph", "heading", "tableCell"]);

/**
 * Structure the whole-block insertion evidence can name (T-158). `code` is
 * on the list, and since T-211 it is a leaf like any other: its whole source
 * — fences included — is the text it aligns by, so a fence being added or
 * removed is decided the same way a paragraph is, and a container holding
 * one can be judged new or gone in its entirety. `image` joined it on the
 * same terms in T-223.
 */
const SOURCE_BLOCKS = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "tableRow",
  "table",
  "listItem",
  "list",
  "blockquote",
  "code",
  "image",
  "frontmatter",
]);

/**
 * The node types `remarkFrontmatterTable` invents, mapped onto block types the
 * engine already has (T-240). A frontmatter block IS a two-column table as far
 * as everything downstream is concerned — rows pair by their key cell, a
 * removed row is spliced back where it stood — so its fields enter the block
 * table as `tableRow` and its cells as `tableCell`, and none of that machinery
 * has to learn a second vocabulary.
 *
 * `frontmatterBody` is deliberately absent: pushing no block for it is what
 * makes a field row's `parent` the frontmatter block itself, which is the
 * relationship `tableOf` reads to find the rows of a table.
 */
const FRONTMATTER_BLOCKS: Record<string, SourceBlockType> = {
  frontmatterField: "tableRow",
  frontmatterKey: "tableCell",
  frontmatterValue: "tableCell",
};

/** One run of prose, with both of its coordinate systems. */
export type SourceSegment = {
  /** The rendered text: entities decoded, markdown syntax already gone. */
  text: string;
  /** Offset of `text[0]` within `SegmentIndex.text`. */
  at: number;
  /** The markdown this came from, as absolute `[start, end)` offsets. */
  start: number;
  end: number;
  line: number;
  endLine: number;
  /**
   * The source reads character-for-character like `text` from `start + lead`
   * on, so an offset inside one maps to the other by addition. False for
   * escapes and entities — those segments are indivisible and get located
   * whole.
   */
  exact: boolean;
  /**
   * Source characters in front of `text[0]`: an inline code span's opening
   * backticks and the space padding stripped after them (T-695), zero for
   * plain text.
   */
  lead: number;
  /** Which leaf block this flows in; a different one means a break. */
  group: number;
};

export type SourceBlockType =
  | "paragraph"
  | "heading"
  | "tableCell"
  | "tableRow"
  | "table"
  | "listItem"
  | "list"
  | "blockquote"
  | "code"
  | "image"
  /**
   * A document's frontmatter (T-240). Being its own type is the whole of what
   * keeps it out of the prose word bag: `classOf` returns any type that is not
   * a prose leaf as its own class, so `title` / `status` / `owner` — key names,
   * which are syntax rather than vocabulary — can no longer compete with a
   * paragraph for a pairing. That was T-239's lesson, applied before it costs
   * anything rather than after.
   */
  | "frontmatter";

/**
 * An image node, keyed by the leaf group it owns (T-223). What mdast knows
 * about an image stops here: everything downstream takes the url and the
 * source range from this table rather than parsing `![alt](url)` a second
 * time, which a regex gets wrong the moment a title, an angle-bracketed url
 * or a parenthesis inside one turns up.
 */
export type SourceImage = {
  url: string;
  alt: string;
  title: string | null;
  /** Absolute source offsets, half-open. */
  start: number;
  end: number;
};

/**
 * A code block's body as mdast decoded it, keyed by the leaf group it owns.
 *
 * Kept rather than re-derived, because the rule that looks like it would do —
 * take `source.slice(start, end)` and drop the first and last line — only
 * holds for a fence at the top level. Inside a list item every line carries
 * the item's indent, inside a blockquote every line carries `> `, and an
 * indented block has no marker lines to drop at all, so its body comes out
 * empty. `value` is what `MarkdownView` hands pierre for all of them, which
 * is what makes it the only string two versions of a block can be compared
 * by (T-343).
 */
export type SourceFence = {
  value: string;
  /** 1-based source line the block opens on — the `data-loc` start. */
  line: number;
};

/** One block of structure, for deciding what counts as "new whole" (T-158). */
export type SourceBlock = {
  type: SourceBlockType;
  /** Absolute source offsets, half-open. */
  start: number;
  end: number;
  /** 1-based inclusive source lines. */
  line: number;
  endLine: number;
  /** Index into `SegmentIndex.blocks`; null at the top level. */
  parent: number | null;
  /**
   * Zero-based position among the indexed blocks with the same `parent`.
   * Unlike source offsets this remains useful after a block is mapped to the
   * corresponding container in another version.
   */
  childIndex: number;
  /** Whether this block is an ordered list; null for every non-list block. */
  listOrdered: boolean | null;
  /** Parsed first visible number of an ordered list; null otherwise. */
  listStart: number | null;
  /**
   * Number a reader sees beside this item. Markdown only takes the first
   * marker's numeral into account, so later values are derived from that
   * parsed start and the item's direct-child position.
   */
  listItemValue: number | null;
  /** Leaf-block groups this subtree owns, inclusive; -1 when it owns none. */
  firstGroup: number;
  lastGroup: number;
  /**
   * The subtree holds raw HTML. Coverage then says nothing about the block
   * as a whole — content nothing ever aligned would be declared new on the
   * strength of the text around it. A fence used to count here too; since
   * T-211 it owns a leaf group and can speak for itself.
   */
  opaque: boolean;
};

export type SegmentIndex = {
  source: string;
  /** All prose in document order, leaf blocks separated by newlines. */
  text: string;
  segments: SourceSegment[];
  /** Absolute offset each 1-based source line starts at. */
  lineStarts: number[];
  /** Block structure in document order: a parent always precedes its children. */
  blocks: SourceBlock[];
  /** The leaf block each group came from, indexed by group number. */
  groupTypes: SourceBlockType[];
  /** Every image, by the leaf group it owns (T-223). */
  images: Map<number, SourceImage>;
  /** Every code block's body, by the leaf group it owns (T-343). */
  fences: Map<number, SourceFence>;
};

/** A part of a run of text that is found in the source in one way. */
export type TextPiece = {
  /** Where it starts in the run, and how much of the run it is. */
  at: number;
  length: number;
  /** The markdown it came from, as absolute `[start, end)` offsets. */
  start: number;
  end: number;
  /** As `SourceSegment.exact`. */
  exact: boolean;
  /** Which line of the run it is on, from zero. */
  line: number;
};

/** What opens a line inside a list item or a quotation, and is not drawn. */
const LINE_OPENING = /^[ \t>]*$/;

/**
 * A text node's value, cut where the source stops reading like it. Most of
 * them are one piece. One that wraps inside a list item or a quotation is not:
 * each later line opens with an indent or a `>` that the value leaves out, so
 * no one distance holds between the two, though a line at a time they are the
 * same (T-1171). A line that differs in itself, by an escape or an entity,
 * stays whole.
 */
export function piecesOfText(
  source: string,
  start: number,
  end: number,
  value: string,
): TextPiece[] {
  const whole: TextPiece = {
    at: 0,
    length: value.length,
    start,
    end,
    exact: end - start === value.length,
    line: 0,
  };
  if (whole.exact) return [whole];
  const drawn = value.split("\n");
  const written = source.slice(start, end).split("\n");
  // One line has nowhere to be cut, and an entity can draw a break that the
  // source has no line for.
  if (drawn.length === 1 || drawn.length !== written.length) return [whole];
  const pieces: TextPiece[] = [];
  let at = 0;
  let from = start;
  for (const [line, text] of drawn.entries()) {
    const raw = written[line] ?? "";
    const next = from + raw.length + 1;
    const breaks = line < drawn.length - 1 ? 1 : 0;
    // Markdown drops the spaces that end a line as well as those that open it.
    const stop = [raw.length, raw.trimEnd().length].find(
      (to) =>
        raw.slice(0, to).endsWith(text) &&
        (line === 0
          ? to === text.length
          : LINE_OPENING.test(raw.slice(0, to - text.length))),
    );
    const push = (
      length: number,
      exact: boolean,
      start: number,
      end: number,
    ) => {
      if (length > 0) pieces.push({ at, length, start, end, exact, line });
      at += length;
    };
    if (stop === undefined) {
      const opening = line === 0 ? 0 : (/^[ \t>]*/.exec(raw)?.[0].length ?? 0);
      push(text.length + breaks, false, from + opening, next - 1 + breaks);
    } else {
      const begin = from + stop - text.length;
      if (stop === raw.length) {
        push(text.length + breaks, true, begin, next - 1 + breaks);
      } else {
        push(text.length, true, begin, from + stop);
        push(breaks, false, from + stop, next);
      }
    }
    from = next;
  }
  return pieces;
}

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/**
 * Index a markdown source for the decoration engine (T-142): what prose it
 * contains, and where each run of it lives in the source. Both directions
 * are needed — source offsets in, to place a word-diff range on the page;
 * rendered offsets in, to turn a reader's selection into an anchor.
 *
 * Fenced and indented code is deliberately absent from the prose: those
 * blocks are handed to pierre's CodeView as plain text (T-31), and injecting
 * anything into them would corrupt the extraction. They keep block-level
 * treatment, and own a leaf group so the alignment can still place them.
 */
export function buildSegmentIndex(source: string): SegmentIndex {
  const segments: SourceSegment[] = [];
  const blocks: SourceBlock[] = [];
  const groupTypes: SourceBlockType[] = [];
  const images = new Map<number, SourceImage>();
  const fences = new Map<number, SourceFence>();
  let text = "";
  let groups = 0;
  let group = -1;
  let lastGroup: number | null = null;
  let parent: number | null = null;
  const childCounts = new Map<number | null, number>();

  const pushBlock = (node: Nodes, type: SourceBlockType): number | null => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return null;
    const childIndex = childCounts.get(parent) ?? 0;
    childCounts.set(parent, childIndex + 1);
    const list = node.type === "list" ? node : null;
    const parentBlock = parent === null ? undefined : blocks[parent];
    blocks.push({
      type,
      start,
      end,
      line: node.position?.start.line ?? 1,
      endLine: node.position?.end.line ?? 1,
      parent,
      childIndex,
      listOrdered: list?.ordered ?? null,
      listStart: list?.start ?? null,
      listItemValue:
        type === "listItem" && parentBlock?.listOrdered === true
          ? (parentBlock.listStart ?? 1) + childIndex
          : null,
      firstGroup: -1,
      lastGroup: -1,
      opaque: false,
    });
    return blocks.length - 1;
  };

  const markOpaque = (): void => {
    for (let i = parent; i !== null; ) {
      const block = blocks[i];
      if (block === undefined) return;
      block.opaque = true;
      i = block.parent;
    }
  };

  const visit = (node: Nodes): void => {
    if (node.type === "html") {
      markOpaque();
      return;
    }
    // A fence is a leaf that owns a group but contributes no prose: nothing
    // enters `text` or `segments`, so annotation anchoring and selection
    // mapping never see it, while the alignment gets a block it can pair,
    // insert or remove whole (T-211).
    if (node.type === "code") {
      const index = pushBlock(node, "code");
      if (index === null) return;
      const own = groups++;
      groupTypes[own] = "code";
      const block = blocks[index];
      if (block !== undefined) {
        block.firstGroup = own;
        block.lastGroup = own;
        fences.set(own, { value: node.value, line: block.line });
      }
      return;
    }
    // An image is a leaf on exactly the fence's terms (T-223). It holds no
    // prose either — url, alt and title are attributes, not children — so it
    // owns a group the alignment can pair, insert or remove whole while
    // nothing of it enters `text` or `segments`. Feeding `![](…)` to the
    // flattened text instead would paint word-level marks onto markdown
    // syntax, and would throw `sourceOffsetOfRendered` off by the whole
    // construct, since an `<img>` contributes no rendered text at all.
    // `imageReference` stays out: resolving it means reading the definition
    // table, which is a different job.
    if (node.type === "image") {
      const index = pushBlock(node, "image");
      const block = index === null ? undefined : blocks[index];
      if (block === undefined) return;
      const own = groups++;
      groupTypes[own] = "image";
      block.firstGroup = own;
      block.lastGroup = own;
      images.set(own, {
        url: node.url,
        alt: node.alt ?? "",
        title: node.title ?? null,
        start: block.start,
        end: block.end,
      });
      return;
    }
    if (node.type === "text" || node.type === "inlineCode") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      if (node.value === "") return;
      if (lastGroup !== null && lastGroup !== group) text += "\n";
      const line = node.position?.start.line ?? 1;
      if (node.type === "text") {
        for (const piece of piecesOfText(source, start, end, node.value)) {
          segments.push({
            text: node.value.slice(piece.at, piece.at + piece.length),
            at: text.length + piece.at,
            start: piece.start,
            end: piece.end,
            line: line + piece.line,
            endLine: line + piece.line,
            exact: piece.exact,
            lead: 0,
            group,
          });
        }
      } else {
        // A code span's padding is stripped symmetrically and its two backtick
        // runs are equal, so the content sits dead centre of the span — unless
        // it wraps inside a blockquote, whose `>` is source but not value; the
        // comparison catches that.
        const pad = (end - start - node.value.length) / 2;
        const exact = source.slice(start + pad, end - pad) === node.value;
        segments.push({
          text: node.value,
          at: text.length,
          start,
          end,
          line,
          endLine: node.position?.end.line ?? 1,
          exact,
          lead: exact ? pad : 0,
          group,
        });
      }
      text += node.value;
      lastGroup = group;
      return;
    }
    if (!("children" in node)) return;
    const outerGroup = group;
    const outerParent = parent;
    const type =
      FRONTMATTER_BLOCKS[node.type] ?? (node.type as SourceBlockType);
    const index = SOURCE_BLOCKS.has(type) ? pushBlock(node, type) : null;
    if (index !== null) parent = index;
    const firstGroup = groups;
    if (LEAF_BLOCKS.has(type)) {
      group = groups++;
      groupTypes[group] = type;
    }
    for (const child of node.children) visit(child);
    const block = index === null ? undefined : blocks[index];
    if (block !== undefined && groups > firstGroup) {
      block.firstGroup = firstGroup;
      block.lastGroup = groups - 1;
    }
    group = outerGroup;
    parent = outerParent;
  };

  visit(parsedDocument(source));
  return {
    source,
    text,
    segments,
    lineStarts: lineStartsOf(source),
    blocks,
    groupTypes,
    images,
    fences,
  };
}

/** Segments whose source span touches a 1-based inclusive line range. */
export function segmentsInLines(
  index: SegmentIndex,
  range: LineRange,
): SourceSegment[] {
  return index.segments.filter(
    (s) => s.line <= range.end && s.endLine >= range.start,
  );
}

export type SourceRange = { start: number; end: number };

/** Which segment is the first to end past `pos` in the flattened text. */
function firstSegmentPast(index: SegmentIndex, pos: number): number {
  let low = 0;
  let high = index.segments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const segment = index.segments[middle];
    if (segment !== undefined && segment.at + segment.text.length <= pos) {
      low = middle + 1;
    } else high = middle;
  }
  return low;
}

/**
 * Source offsets covered by `[from, to)` of the flattened text, clipped to
 * one range per segment. Clipping is the point: the markdown *between*
 * segments — `**`, `|`, the newline joining two cells — is never part of
 * the answer, so a highlight can't leak onto syntax or onto a neighbouring
 * table cell that didn't change.
 */
export function sourceRangesOfText(
  index: SegmentIndex,
  from: number,
  to: number,
): SourceRange[] {
  const ranges: SourceRange[] = [];
  for (let i = firstSegmentPast(index, from); i < index.segments.length; i++) {
    const segment = index.segments[i];
    if (segment === undefined) break;
    const segEnd = segment.at + segment.text.length;
    if (segment.at >= to) break;
    const localFrom = Math.max(from, segment.at) - segment.at;
    const localTo = Math.min(to, segEnd) - segment.at;
    if (localTo <= localFrom) continue;
    const range = segment.exact
      ? {
          start: segment.start + segment.lead + localFrom,
          end: segment.start + segment.lead + localTo,
        }
      : { start: segment.start, end: segment.end };
    const last = ranges.at(-1);
    if (last !== undefined && last.end >= range.start) {
      last.end = Math.max(last.end, range.end);
    } else {
      ranges.push(range);
    }
  }
  return ranges;
}

/** Flattened-text extent of each leaf group; holes where a group has no prose. */
function groupRangesOf(index: SegmentIndex): Array<SourceRange | undefined> {
  const ranges: Array<SourceRange | undefined> = [];
  for (const segment of index.segments) {
    const end = segment.at + segment.text.length;
    const existing = ranges[segment.group];
    if (existing === undefined) {
      ranges[segment.group] = { start: segment.at, end };
    } else existing.end = end;
  }
  return ranges;
}

/** One run of a table cell's content, in source order (T-229). */
export type CellPart =
  | { kind: "text"; text: string }
  | { kind: "image"; url: string; alt: string };

/**
 * An image as a string, shaped like an image leaf's own text — that leaf
 * carries `source.slice(start, end)` of `![alt](url)` — so the two read alike
 * wherever they meet. The title stays out on T-223's terms: a picture whose
 * title changed is the same picture.
 */
export function imageText(image: { url: string; alt: string }): string {
  return `![${image.alt}](${image.url})`;
}

/**
 * Everything a cell shows, as one string. The alignment weighs strings and
 * nothing else — a leaf's text, a row's pairing key — so a cell holding only
 * an image reads as empty and gets paired by position alone (T-230). For a
 * cell with no image in it this is exactly `TableCell.text`, which is what
 * keeps every image-free table aligning byte for byte the way it did.
 */
export function partsText(parts: CellPart[]): string {
  return parts
    .map((part) => (part.kind === "image" ? imageText(part) : part.text))
    .join("");
}

/**
 * The leaf groups of the images a table cell shows, in source order (T-229).
 * A cell's own group is its prose, and every group after it up to `lastGroup`
 * was handed out inside the cell — group numbers go out in document order, so
 * the walk comes out sorted. A GFM cell holds phrasing content only, so an
 * image nested in a link or in emphasis is inside that span too.
 */
export function cellImageGroups(
  index: SegmentIndex,
  cell: SourceBlock,
): number[] {
  if (cell.firstGroup < 0) return [];
  const groups: number[] = [];
  for (let g = cell.firstGroup + 1; g <= cell.lastGroup; g++) {
    if (index.images.has(g)) groups.push(g);
  }
  return groups;
}

/** One cell of a table, as the row × column alignment sees it (T-221). */
export type TableCell = {
  group: number;
  /** The cell's slice of `SegmentIndex.text`; "" when it holds no prose. */
  text: string;
  /** Offset of `text[0]` in that same flattened text; -1 when there is none. */
  at: number;
  /**
   * Everything the cell shows, images included (T-229). `text` is what the
   * alignment pairs by and what a word diff maps onto, so it stays exactly the
   * flattened prose it always was — an image contributes nothing to it. This
   * is the second view, and the only one a stand-in cell can be rebuilt from.
   */
  parts: CellPart[];
  block: SourceBlock;
};

/**
 * What one cell shows, in source order. Prose and images live in two separate
 * tables — the flattened text has no image in it at all — so the two are
 * merged by source offset here rather than by walking the tree a second time.
 */
function cellPartsOf(
  index: SegmentIndex,
  cell: SourceBlock,
  prose: SourceSegment[],
): CellPart[] {
  const runs: Array<[number, CellPart]> = prose.map((segment) => [
    segment.start,
    { kind: "text", text: segment.text },
  ]);
  for (const group of cellImageGroups(index, cell)) {
    const image = index.images.get(group);
    if (image === undefined) continue;
    runs.push([image.start, { kind: "image", url: image.url, alt: image.alt }]);
  }
  runs.sort((a, b) => a[0] - b[0]);
  const parts: CellPart[] = [];
  for (const [, part] of runs) {
    const last = parts.at(-1);
    // Two prose segments of one cell — an entity, an escape, inline code —
    // read as one run; only an image between them divides the cell's text.
    if (part.kind === "text" && last?.kind === "text") {
      last.text += part.text;
      continue;
    }
    parts.push(part);
  }
  // `text` arrives trimmed because remark eats the padding around a cell, but
  // not the space an image beside it left behind; trimming here is what keeps
  // an image-free cell's one part identical to its `text`.
  for (const part of parts) {
    if (part.kind === "text") part.text = part.text.trim();
  }
  return parts.filter((part) => part.kind !== "text" || part.text !== "");
}

const PROSE = new WeakMap<SegmentIndex, Map<number, SourceSegment[]>>();

/** Each leaf group's segments. Kept, because every table of a document asks. */
function proseOf(index: SegmentIndex): Map<number, SourceSegment[]> {
  const known = PROSE.get(index);
  if (known !== undefined) return known;
  const prose = new Map<number, SourceSegment[]>();
  for (const segment of index.segments) {
    const run = prose.get(segment.group);
    if (run === undefined) prose.set(segment.group, [segment]);
    else run.push(segment);
  }
  PROSE.set(index, prose);
  return prose;
}

/** One row, always as wide as the header: short rows are padded with null. */
export type TableRow = { block: SourceBlock; cells: Array<TableCell | null> };

export type TableMatrix = { block: SourceBlock; rows: TableRow[] };

/**
 * One table regrouped as a matrix; null when `blockIndex` names anything else.
 * The block table already holds the shape — a `table` owns `tableRow`s, each
 * owning `tableCell`s, all in document order — so this reads it rather than
 * parsing a second time (T-221).
 *
 * The header row sets the width, because that is the width the page has:
 * `mdast-util-to-hast` pads a short row with position-less `<td>`s and drops
 * whatever a long row carries past the header. A cell nothing renders can hold
 * no decoration, so it does not compete for a pairing either.
 */
export function tableOf(
  index: SegmentIndex,
  blockIndex: number,
): TableMatrix | null {
  const table = index.blocks[blockIndex];
  // Frontmatter answers here too (T-240): its fields are `tableRow`s and its
  // cells `tableCell`s, so the matrix below reads it without a second path.
  if (
    table === undefined ||
    (table.type !== "table" && table.type !== "frontmatter")
  ) {
    return null;
  }
  const prose = proseOf(index);
  const rows: TableRow[] = [];
  const rowAt = new Map<number, TableRow>();
  // A parent always precedes its children, so every row is registered before
  // the cells that name it, and the first block of a parent before the table
  // is past its end.
  for (let i = blockIndex + 1; i < index.blocks.length; i++) {
    const block = index.blocks[i];
    if (block === undefined) continue;
    if (block.parent === null || block.parent < blockIndex) break;
    if (block.type === "tableRow" && block.parent === blockIndex) {
      const row: TableRow = { block, cells: [] };
      rowAt.set(i, row);
      rows.push(row);
      continue;
    }
    if (block.type !== "tableCell") continue;
    const run = prose.get(block.firstGroup) ?? [];
    const first = run[0];
    const last = run.at(-1);
    rowAt.get(block.parent)?.cells.push({
      group: block.firstGroup,
      text:
        first === undefined || last === undefined
          ? ""
          : index.text.slice(first.at, last.at + last.text.length),
      at: first?.at ?? -1,
      parts: cellPartsOf(index, block, run),
      block,
    });
  }
  const width = rows[0]?.cells.length ?? 0;
  for (const row of rows) {
    if (row.cells.length > width) row.cells.length = width;
    while (row.cells.length < width) row.cells.push(null);
  }
  return { block: table, rows };
}

/** Blocks with no qualifying ancestor, i.e. the outermost of each nest. */
function outermost(index: SegmentIndex, qualifies: boolean[]): SourceBlock[] {
  return index.blocks.filter((block, i) => {
    if (qualifies[i] !== true) return false;
    for (let p = block.parent; p !== null; ) {
      if (qualifies[p] === true) return false;
      p = index.blocks[p]?.parent ?? null;
    }
    return true;
  });
}

/**
 * Leaves that hold no prose and yet vote: they were aligned in their own
 * right, so they can say whether the block around them is new or gone —
 * T-211's fence, and T-223's image.
 */
const VOTING_EMPTY_LEAVES = new Set<SourceBlockType>(["code", "image"]);

/**
 * Outermost blocks every one of whose leaf groups is in `groups`. This is the
 * evidence the alignment carries (T-163): a group nothing on the old side
 * matched is new, and a block built only out of such groups was born whole.
 *
 * Groups holding no prose abstain rather than veto — an empty table cell says
 * nothing about whether its table is new. `VOTING_EMPTY_LEAVES` is the
 * exception: those hold no prose either, but each is a leaf that was aligned,
 * so it votes, and that is what lets a list item carrying a code block be
 * taken or given up in one piece (T-211), and a paragraph holding nothing but
 * an image be seen at all (T-223).
 */
export function blocksWhollyInGroups(
  index: SegmentIndex,
  groups: ReadonlySet<number>,
): SourceBlock[] {
  const groupRanges = groupRangesOf(index);
  const qualifies = index.blocks.map((block) => {
    if (block.opaque || block.firstGroup < 0) return false;
    let any = false;
    for (let g = block.firstGroup; g <= block.lastGroup; g++) {
      const type = index.groupTypes[g];
      if (
        (type === undefined || !VOTING_EMPTY_LEAVES.has(type)) &&
        groupRanges[g] === undefined
      ) {
        continue;
      }
      if (!groups.has(g)) return false;
      any = true;
    }
    return any;
  });
  return outermost(index, qualifies);
}

/**
 * The outermost block a leaf group sits in; null when no block owns it.
 * Blocks sharing a group are always nested and a parent always precedes its
 * children, so the first match in document order is the top of that nest.
 */
export function outermostBlockOfGroup(
  index: SegmentIndex,
  group: number,
): SourceBlock | null {
  return (
    index.blocks.find(
      (block) =>
        block.firstGroup >= 0 &&
        block.firstGroup <= group &&
        block.lastGroup >= group,
    ) ?? null
  );
}

/** Source offset for a caret sitting at `pos` in the flattened text. */
export function sourceOffsetOfText(
  index: SegmentIndex,
  pos: number,
): number | null {
  // The first segment that `pos` is in or at the end of.
  const segment = index.segments[firstSegmentPast(index, pos - 1)];
  if (segment === undefined || pos < segment.at) return null;
  if (!segment.exact) {
    return pos === segment.at + segment.text.length
      ? segment.end
      : segment.start;
  }
  return segment.start + segment.lead + (pos - segment.at);
}

/**
 * Map an offset into a block's *rendered* text onto a source offset. The
 * DOM has no separator between leaf blocks — `textContent` of a table row
 * is just its cells run together — so this walks segment lengths rather
 * than reading `SegmentIndex.text`.
 *
 * A non-exact segment can't be entered: an offset inside one collapses to
 * whichever of its edges the caller is looking for.
 */
export function sourceOffsetOfRendered(
  segments: SourceSegment[],
  offset: number,
  edge: "start" | "end",
): number | null {
  let seen = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === undefined) continue;
    const next = seen + segment.text.length;
    // On a boundary the two sides disagree about who owns the offset: a
    // selection's start reaches forward into the next segment, its end
    // back into this one. The last segment owns its own far edge.
    const owns =
      offset < next ||
      (offset === next && (edge === "end" || i === segments.length - 1));
    if (owns) {
      if (!segment.exact) return edge === "start" ? segment.start : segment.end;
      return segment.start + segment.lead + (offset - seen);
    }
    seen = next;
  }
  return null;
}

/**
 * The inverse of `sourceOffsetOfRendered`: how far into a block's rendered
 * text a source offset is drawn. Null for one past the last of the segments.
 */
export function renderedOffsetOfSource(
  segments: SourceSegment[],
  offset: number,
  edge: "start" | "end",
): number | null {
  let seen = 0;
  for (const segment of segments) {
    if (offset < segment.end || (offset === segment.end && edge === "end")) {
      if (!segment.exact) {
        return edge === "start" ? seen : seen + segment.text.length;
      }
      const inside = offset - segment.start - segment.lead;
      return seen + Math.max(0, Math.min(segment.text.length, inside));
    }
    seen += segment.text.length;
  }
  return null;
}

/**
 * Where a source offset falls in the run `pieces` cut up. One inside a piece
 * that cannot be entered goes to whichever of its edges is asked for, and one
 * in what opens a line goes to where that line's text starts.
 */
export function offsetInText(
  pieces: TextPiece[],
  offset: number,
  edge: "start" | "end",
): number {
  for (const piece of pieces) {
    if (offset <= piece.start) return piece.at;
    if (offset > piece.end || (offset === piece.end && edge === "start")) {
      continue;
    }
    if (piece.exact) return piece.at + offset - piece.start;
    return edge === "start" ? piece.at : piece.at + piece.length;
  }
  const last = pieces.at(-1);
  return last === undefined ? 0 : last.at + last.length;
}

/** 1-based line and UTF-16 code-unit column of a source offset. */
export function lineColAt(
  index: SegmentIndex,
  offset: number,
): { line: number; col: number } {
  let low = 0;
  let high = index.lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((index.lineStarts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, col: offset - (index.lineStarts[low] ?? 0) + 1 };
}

/** Inverse of `lineColAt`; null when the position is off the end. */
export function offsetAt(
  index: SegmentIndex,
  line: number,
  col: number,
): number | null {
  const start = index.lineStarts[line - 1];
  if (start === undefined) return null;
  const nextLine = index.lineStarts[line];
  const end = nextLine === undefined ? index.source.length : nextLine - 1;
  const offset = start + col - 1;
  return offset > end ? null : offset;
}
