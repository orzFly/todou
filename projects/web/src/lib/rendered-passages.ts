import {
  CODE_CONTENT_START_ATTR,
  parseSourceLoc,
  SOURCE_LINE_ATTR,
} from "@orz/ui-markdown/lib/rehype-source-lines";
import { formatAnchorRange } from "@todou/shared";
import { FOLD_CLASS, FOLDED_CLASS } from "./rehype-fold-unchanged.ts";
import type {
  PassageMatch,
  PassageQuery,
  PassageStop,
  PassageSurface,
  WordSpan,
} from "./spec-passages.ts";
import { renderedTextOf, sourceTextWalker } from "./spec-rendered-text.ts";
import {
  lineColAt,
  renderedOffsetOfSource,
  type SegmentIndex,
  segmentsInLines,
  sourceRangesOfText,
} from "./spec-source-index.ts";

type Anchor = {
  lineStart: number;
  lineEnd: number;
  colStart: number | null;
  colEnd: number | null;
};
type Point = [Node, number];
type Span = { start: Point; end: Point };

/** On a block a match is in, and the name its words are painted under. */
export const PASSAGE_CLASS = "spec-passage";
export const PASSAGE_HIGHLIGHT = "spec-passage";

/** Past this many the reader types more rather than walk them. */
const MOST_MATCHES = 500;

/** Old structure drawn back into the document has no line in it now. */
const OLD = ".spec-del-structure, .spec-del-img";

const labelOf = (anchor: Anchor) =>
  formatAnchorRange({
    line_start: anchor.lineStart,
    line_end: anchor.lineEnd,
    col_start: anchor.colStart,
    col_end: anchor.colEnd,
  });

const isFence = (el: Element) => el.hasAttribute(CODE_CONTENT_START_ATTR);

const visible = (el: Element) => el.checkVisibility?.() ?? true;

/** The text nodes of a block's own, with where each starts in them all. */
function ownText(el: Element): { nodes: Array<[Text, number]>; text: string } {
  const nodes: Array<[Text, number]> = [];
  let text = "";
  const walker = sourceTextWalker(el, { own: true });
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    nodes.push([n as Text, text.length]);
    text += n.nodeValue ?? "";
  }
  return { nodes, text };
}

/** The point `offset` into `nodes`: at an end, the end of the node before. */
function pointIn(
  nodes: Array<[Text, number]>,
  offset: number,
  edge: "start" | "end",
): Point | null {
  const at = nodes.findLast(([, start]) =>
    edge === "start" ? start <= offset : start < offset || start === 0,
  );
  return at === undefined ? null : [at[0], offset - at[1]];
}

/** Written Chinese has no spaces, so the words are the language's own. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function wordsOf(text: string): Array<{ start: number; end: number }> {
  return [...segmenter.segment(text)]
    .filter((part) => part.isWordLike)
    .map((part) => ({
      start: part.index,
      end: part.index + part.segment.length,
    }));
}

/** The ends of what a block shows, for one with no text the picture itself. */
function spanOf(el: HTMLElement): Span | null {
  const { nodes } = isFence(el) ? { nodes: [] } : ownText(el);
  const first = nodes.find(([node]) => node.data.trim() !== "")?.[0];
  const last = nodes.findLast(([node]) => node.data.trim() !== "")?.[0];
  if (first !== undefined && last !== undefined) {
    return { start: [first, 0], end: [last, last.data.trimEnd().length] };
  }
  const parent = el.parentNode;
  if (parent === null) return null;
  const at = [...parent.childNodes].indexOf(el);
  return { start: [parent, at], end: [parent, at + 1] };
}

/**
 * The document's blocks as the place goes over them: the innermost, so a
 * table is its rows and a list its items. An item that holds more than its
 * own words is its own lines alone, and what it holds comes after it.
 */
function stopsIn(root: HTMLElement): PassageStop[] {
  const stops: PassageStop[] = [];
  const all = root.querySelectorAll<HTMLElement>(
    `[${SOURCE_LINE_ATTR}], .${FOLD_CLASS}`,
  );
  for (const el of all) {
    if (!visible(el) || el.closest(OLD) !== null) continue;
    if (el.classList.contains(FOLD_CLASS)) {
      stops.push({ el, lines: null, open: () => el.click() });
      continue;
    }
    const lines = parseSourceLoc(el.getAttribute(SOURCE_LINE_ATTR));
    if (lines === null) continue;
    const inner = el.querySelector(`[${SOURCE_LINE_ATTR}]`);
    if (inner === null) {
      stops.push({ el, lines });
      continue;
    }
    if (ownText(el).text.trim() === "") continue;
    const next = parseSourceLoc(inner.getAttribute(SOURCE_LINE_ATTR));
    const end = next === null ? lines.end : next.start - 1;
    stops.push({
      el,
      lines: { start: lines.start, end: Math.max(lines.start, end) },
    });
  }
  return stops;
}

export function renderedPassages({
  root,
  index,
  anchorOf,
  stage,
}: {
  root: HTMLElement;
  index: SegmentIndex;
  /** The anchor a selection between two points makes. */
  anchorOf: (span: {
    start: { node: Node; offset: number };
    end: { node: Node; offset: number };
  }) => Anchor | null;
  stage: (anchor: Anchor) => void;
}): PassageSurface {
  const lastLine = index.source.replace(/\n$/, "").split("\n").length;

  const wordSpan = (stop: PassageStop, words: WordSpan): Span | null => {
    const { nodes, text } = ownText(stop.el);
    const all = wordsOf(text);
    const first = all[Math.min(words.from, words.to)];
    const last = all[Math.max(words.from, words.to)];
    if (first === undefined || last === undefined) return null;
    const start = pointIn(nodes, first.start, "start");
    const end = pointIn(nodes, last.end, "end");
    return start === null || end === null ? null : { start, end };
  };

  const range = (stops: PassageStop[], words: WordSpan | null): Span | null => {
    const held = stops.filter((stop) => stop.lines !== null);
    const first = held[0];
    const last = held.at(-1);
    if (first === undefined || last === undefined) return null;
    if (words !== null) return wordSpan(last, words);
    const from = spanOf(first.el);
    const to = spanOf(last.el);
    return from === null || to === null
      ? null
      : { start: from.start, end: to.end };
  };

  /** Where a source offset is drawn; null where the two do not read alike. */
  const pointOf = (offset: number, edge: "start" | "end"): Point | null => {
    const { line } = lineColAt(index, edge === "end" ? offset - 1 : offset);
    const el = [
      ...root.querySelectorAll<HTMLElement>(`[${SOURCE_LINE_ATTR}]`),
    ].findLast((block) => {
      const loc = parseSourceLoc(block.getAttribute(SOURCE_LINE_ATTR));
      return loc !== null && loc.start <= line && loc.end >= line;
    });
    const loc = parseSourceLoc(el?.getAttribute(SOURCE_LINE_ATTR) ?? null);
    if (el === undefined || loc === null || isFence(el)) return null;
    const segments = segmentsInLines(index, loc);
    if (renderedTextOf(el) !== segments.map((s) => s.text).join("")) {
      return null;
    }
    const rendered = renderedOffsetOfSource(segments, offset, edge);
    if (rendered === null) return null;
    const walker = sourceTextWalker(el);
    const nodes: Array<[Text, number]> = [];
    let seen = 0;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      nodes.push([n as Text, seen]);
      seen += n.nodeValue?.length ?? 0;
    }
    return pointIn(nodes, rendered, edge);
  };

  /** The stops `anchor` is in, with every fold and `<details>` over them open. */
  const reach = (anchor: Anchor): PassageStop[] => {
    const over = (el: Element) => {
      const loc = parseSourceLoc(el.getAttribute(SOURCE_LINE_ATTR));
      return (
        loc !== null &&
        loc.start <= anchor.lineEnd &&
        loc.end >= anchor.lineStart
      );
    };
    for (const el of root.querySelectorAll(`[${SOURCE_LINE_ATTR}]`)) {
      if (!over(el) || visible(el)) continue;
      for (let up = el.parentElement; up !== null; up = up.parentElement) {
        if (up instanceof HTMLDetailsElement) up.open = true;
        if (up === root) break;
      }
      let fold = el.closest(`.${FOLDED_CLASS}`)?.previousElementSibling;
      while (fold && !fold.classList.contains(FOLD_CLASS)) {
        fold = fold.previousElementSibling;
      }
      if (fold instanceof HTMLElement) fold.click();
    }
    return stopsIn(root).filter(
      ({ lines }) =>
        lines !== null &&
        lines.start <= anchor.lineEnd &&
        lines.end >= anchor.lineStart,
    );
  };

  const match = (
    anchor: Anchor,
    span: { start: number; end: number } | null,
  ): PassageMatch => ({
    label: labelOf(anchor),
    stage: () => stage(anchor),
    stop: () =>
      stopsIn(root).findLast(
        ({ lines }) =>
          lines !== null &&
          lines.start <= anchor.lineStart &&
          lines.end >= anchor.lineStart,
      ),
    show: () => {
      const drawn: Element[] = [];
      let frame = 0;
      const draw = () => {
        const stops = reach(anchor);
        const start = span === null ? null : pointOf(span.start, "start");
        const end = span === null ? null : pointOf(span.end, "end");
        if (start !== null && end !== null && typeof Highlight === "function") {
          const words = document.createRange();
          words.setStart(...start);
          words.setEnd(...end);
          CSS.highlights.set(PASSAGE_HIGHLIGHT, new Highlight(words));
        } else {
          for (const { el } of stops) {
            el.classList.add(PASSAGE_CLASS);
            drawn.push(el);
          }
        }
        stops[0]?.el.scrollIntoView({ block: "center", behavior: "instant" });
      };
      // A fold opened for this is drawn a frame later.
      reach(anchor);
      frame = requestAnimationFrame(draw);
      return () => {
        cancelAnimationFrame(frame);
        for (const el of drawn) el.classList.remove(PASSAGE_CLASS);
        if (typeof Highlight === "function") {
          CSS.highlights.delete(PASSAGE_HIGHLIGHT);
        }
      };
    },
  });

  const lines = (start: number, end: number): Anchor => ({
    lineStart: start,
    lineEnd: end,
    colStart: null,
    colEnd: null,
  });

  const find = (query: PassageQuery): PassageMatch[] => {
    if (query.kind === "lines") {
      if (query.start < 1 || query.start > lastLine) return [];
      return [match(lines(query.start, Math.min(query.end, lastLine)), null)];
    }
    const wanted = query.text.toLowerCase().replace(/\s+/g, " ");
    // One character for another, so that a place in one is a place in both.
    const plain = (text: string) => text.toLowerCase().replace(/\s/g, " ");
    const found: Array<{ line: number; col: number; match: PassageMatch }> = [];
    const text = plain(index.text);
    // A letter whose small form is longer would shift every place after it.
    const same = text.length === index.text.length;
    for (
      let at = same ? text.indexOf(wanted) : -1;
      at >= 0 && found.length < MOST_MATCHES;
      at = text.indexOf(wanted, at + wanted.length)
    ) {
      const ranges = sourceRangesOfText(index, at, at + wanted.length);
      const first = ranges[0];
      const last = ranges.at(-1);
      if (first === undefined || last === undefined) continue;
      const from = lineColAt(index, first.start);
      const to = lineColAt(index, last.end - 1);
      found.push({
        ...from,
        match: match(
          {
            lineStart: from.line,
            lineEnd: to.line,
            colStart: from.col,
            colEnd: to.col,
          },
          { start: first.start, end: last.end },
        ),
      });
    }
    // Code is not among the prose, and is commented on by the line.
    for (const fence of index.fences.values()) {
      // `\x60` is the backtick, which would lose the scan in
      // `no-cjk-in-product.test.ts`. An indented block has no line of them.
      const opens = /^[\s>]*(?:[-*+]\s+|\d+[.)]\s+)*(?:\x60{3,}|~{3,})/.test(
        index.source.split("\n")[fence.line - 1] ?? "",
      );
      for (const [i, row] of fence.value.split("\n").entries()) {
        if (!plain(row).includes(wanted)) continue;
        const line = fence.line + i + (opens ? 1 : 0);
        found.push({ line, col: 1, match: match(lines(line, line), null) });
      }
    }
    return found
      .sort((a, b) => a.line - b.line || a.col - b.col)
      .slice(0, MOST_MATCHES)
      .map((one) => one.match);
  };

  return {
    root,
    // The one file on its page.
    path: "",
    stops: () => stopsIn(root),
    range,
    wordCount: ({ el, lines }) =>
      lines === null || isFence(el) ? 0 : wordsOf(ownText(el).text).length,
    target: (stops, words) => {
      if (words !== null) {
        const span = range(stops, words);
        const anchor =
          span === null
            ? null
            : anchorOf({
                start: { node: span.start[0], offset: span.start[1] },
                end: { node: span.end[0], offset: span.end[1] },
              });
        return anchor === null
          ? null
          : { label: labelOf(anchor), stage: () => stage(anchor) };
      }
      const held = stops.flatMap((stop) => stop.lines ?? []);
      if (held.length === 0) return null;
      const anchor = lines(
        Math.min(...held.map((one) => one.start)),
        Math.max(...held.map((one) => one.end)),
      );
      return { label: labelOf(anchor), stage: () => stage(anchor) };
    },
    find,
  };
}
