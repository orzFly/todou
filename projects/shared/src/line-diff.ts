/**
 * What two texts have in common, line by line. The parts are the ones jsdiff
 * finds, in its order: the same greedy walk (Myers, O(ND)) with the same
 * tie-breaks. It is written out here because the walk is quadratic in the
 * number of changed lines, and nothing keeps two versions of a document from
 * sharing none (T-617, T-1030). This one costs a few integers per step rather
 * than objects, stops at a limit, and can be paused on the way.
 */

/** A run of lines: on both sides, or only new (`added`), or only old (`removed`). */
export type DiffPart = { count: number; added: boolean; removed: boolean };

/**
 * Steps before two texts count as too far apart for the exact walk. Counted,
 * not timed, so the same pair always gets the same answer.
 *
 * No step looks at the same old line and new line twice, so two texts of
 * 5,400 lines each stay under it whatever they hold. Longer ones reach it
 * at about 7,700 changed lines, or sooner where most of their lines are
 * alike. It is half a second of work; without a limit, two files of the
 * largest size a push accepts are hours of it.
 */
export const DIFF_STEP_LIMIT = 30_000_000;

/** No path reaches this diagonal. Real ones start at -1. */
const NONE = -2;

/** Each item as a number, equal ones alike. Yields every few milliseconds of work. */
export function* numbered(
  items: readonly string[],
  ids: Map<string, number>,
): Generator<void, Int32Array> {
  const out = new Int32Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as string;
    let id = ids.get(item);
    if (id === undefined) {
      id = ids.size;
      ids.set(item, id);
    }
    out[i] = id;
    if (i % 50_000 === 49_999) yield;
  }
  return out;
}

/** The result of `work`, with none of its pauses taken. */
export function withoutPauses<T>(work: Generator<void, T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** The lines of a text, each with its terminator. */
export function linesWithEnds(body: string): string[] {
  const lines: string[] = [];
  for (let at = 0; at < body.length; ) {
    const newline = body.indexOf("\n", at);
    const end = newline === -1 ? body.length : newline + 1;
    lines.push(body.slice(at, end));
    at = end;
  }
  return lines;
}

/**
 * The search for the shortest list of edits.
 *
 * A diagonal is `oldPos - newPos`. `reach` holds, for each one, how far down
 * the old text its best path got after `edits` edits. Which way each step
 * went is one bit in `added`, row after row, so the steps can be followed
 * back from the end without keeping the paths themselves.
 */
export class EditSearch {
  steps = 0;
  /** The number of edits it took, once known. */
  found: number | null = null;
  private readonly oldLines: Int32Array;
  private readonly newLines: Int32Array;
  private readonly reach: Int32Array;
  /** Where diagonal 0 is in `reach`, with one spare diagonal at each end. */
  private readonly zero: number;
  private added = new Uint32Array(1024);
  private bits = 0;
  private readonly rowStart: number[] = [0];
  private readonly rowLowest: number[] = [0];
  // Beyond a diagonal that ran into either end of the texts, no path is
  // worth following: it could only move away from the corner.
  private lowest: number;
  private highest: number;

  constructor(oldLines: Int32Array, newLines: Int32Array) {
    this.oldLines = oldLines;
    this.newLines = newLines;
    this.zero = newLines.length + 1;
    this.reach = new Int32Array(oldLines.length + newLines.length + 3).fill(
      NONE,
    );
    const length = Math.min(oldLines.length, newLines.length);
    let same = 0;
    while (same < length && oldLines[same] === newLines[same]) same++;
    this.reach[this.zero] = same - 1;
    this.lowest = same === newLines.length ? 1 : -newLines.length;
    this.highest = same === oldLines.length ? -1 : oldLines.length;
    if (this.lowest === 1 && this.highest === -1) this.found = 0;
  }

  /** Whether the two were found to be within `limit` steps of each other. */
  finish(limit: number): boolean {
    while (this.found === null && this.steps < limit) this.addEdit();
    return this.found !== null;
  }

  /** Tries one more edit on every diagonal. */
  addEdit(): void {
    const { oldLines, newLines, reach, zero } = this;
    const oldLen = oldLines.length;
    const newLen = newLines.length;
    const edits = this.rowStart.length;
    const first = Math.max(this.lowest, -edits);
    let highest = Math.min(this.highest, edits);
    let bit = this.bits;
    this.rowStart.push(bit);
    this.rowLowest.push(first);
    const needed = (bit + (highest - first) / 2 + 1) / 32 + 1;
    if (needed > this.added.length) {
      const longer = new Uint32Array(Math.ceil(needed) * 2);
      longer.set(this.added);
      this.added = longer;
    }
    const added = this.added;
    let matched = 0;
    for (let d = first; d <= highest; d += 2, bit++) {
      const afterRemoval = reach[zero + d - 1] as number;
      const afterAddition = reach[zero + d + 1] as number;
      reach[zero + d - 1] = NONE;
      const canRemove = afterRemoval !== NONE && afterRemoval + 1 < oldLen;
      const canAdd =
        afterAddition !== NONE &&
        afterAddition >= d &&
        afterAddition - d < newLen;
      let oldPos: number;
      if (canAdd && (!canRemove || afterRemoval < afterAddition)) {
        oldPos = afterAddition;
        added[bit >>> 5] = (added[bit >>> 5] as number) | (1 << (bit & 31));
      } else if (canRemove) {
        oldPos = afterRemoval + 1;
      } else {
        reach[zero + d] = NONE;
        continue;
      }
      const from = oldPos;
      let newPos = oldPos - d;
      while (
        oldPos + 1 < oldLen &&
        newPos + 1 < newLen &&
        oldLines[oldPos + 1] === newLines[newPos + 1]
      ) {
        oldPos++;
        newPos++;
      }
      matched += oldPos - from;
      reach[zero + d] = oldPos;
      if (oldPos + 1 >= oldLen) {
        if (newPos + 1 >= newLen) {
          this.found = edits;
          break;
        }
        highest = d - 1;
        this.highest = highest;
      } else if (newPos + 1 >= newLen) {
        this.lowest = d + 1;
      }
    }
    this.steps += matched + bit - this.bits;
    this.bits = bit;
  }

  /** For each edit, first to last: 1 where it adds a line, 0 where it removes one. */
  private edits(): Uint8Array {
    const count = this.found ?? 0;
    const out = new Uint8Array(count);
    let d = this.oldLines.length - this.newLines.length;
    for (let edit = count; edit > 0; edit--) {
      const bit =
        (this.rowStart[edit] as number) +
        (d - (this.rowLowest[edit] as number)) / 2;
      const add = ((this.added[bit >>> 5] as number) >>> (bit & 31)) & 1;
      out[edit - 1] = add;
      d += add === 1 ? 1 : -1;
    }
    return out;
  }

  /** The way it found, as parts. */
  parts(): DiffPart[] {
    const { oldLines, newLines } = this;
    const edits = this.edits();
    const parts: DiffPart[] = [];
    let oldPos = 0;
    let newPos = 0;
    for (let edit = 0; edit <= edits.length; edit++) {
      const from = oldPos;
      while (
        oldPos < oldLines.length &&
        newPos < newLines.length &&
        oldLines[oldPos] === newLines[newPos]
      ) {
        oldPos++;
        newPos++;
      }
      put(parts, oldPos - from, false, false);
      if (edit === edits.length) break;
      const adds = edits[edit] === 1;
      if (adds) newPos++;
      else oldPos++;
      put(parts, 1, adds, !adds);
    }
    return parts;
  }
}

function put(
  parts: DiffPart[],
  count: number,
  added: boolean,
  removed: boolean,
): void {
  if (count === 0) return;
  const last = parts.at(-1);
  if (last?.added === added && last.removed === removed) last.count += count;
  else parts.push({ count, added, removed });
}

/** The positions of `lines` whose line the other text has too. */
function sharedWith(other: Int32Array, lines: Int32Array, ids: number) {
  const has = new Uint8Array(ids);
  for (const id of other) has[id] = 1;
  const kept: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (has[lines[i] as number] === 1) kept.push(i);
  }
  return kept;
}

/**
 * The same for two texts of any size. A line only one side has can be matched
 * with nothing, so the walk goes over the others alone, and what it finds is
 * no longer than the exact answer; only where several are equally short may
 * it pick another one. Two that are still too far apart — thousands of lines
 * in a new order — keep what they start and end with, and the rest counts as
 * rewritten.
 */
function alignShared(
  oldLines: Int32Array,
  newLines: Int32Array,
  ids: number,
): DiffPart[] {
  const oldKept = sharedWith(newLines, oldLines, ids);
  const newKept = sharedWith(oldLines, newLines, ids);
  const search = new EditSearch(
    Int32Array.from(oldKept, (at) => oldLines[at] as number),
    Int32Array.from(newKept, (at) => newLines[at] as number),
  );
  const parts: DiffPart[] = [];
  let oldPos = 0;
  let newPos = 0;
  const keep = (oldAt: number, newAt: number, count: number) => {
    put(parts, oldAt - oldPos, false, true);
    put(parts, newAt - newPos, true, false);
    put(parts, count, false, false);
    oldPos = oldAt + count;
    newPos = newAt + count;
  };
  if (search.finish(DIFF_STEP_LIMIT)) {
    let oldAt = 0;
    let newAt = 0;
    for (const { count, added, removed } of search.parts()) {
      if (!added && !removed) {
        for (let i = 0; i < count; i++) {
          keep(oldKept[oldAt + i] as number, newKept[newAt + i] as number, 1);
        }
      }
      if (!added) oldAt += count;
      if (!removed) newAt += count;
    }
  } else {
    const oldLen = oldLines.length;
    const newLen = newLines.length;
    const length = Math.min(oldLen, newLen);
    let head = 0;
    while (head < length && oldLines[head] === newLines[head]) head++;
    let tail = 0;
    while (
      tail < length - head &&
      oldLines[oldLen - 1 - tail] === newLines[newLen - 1 - tail]
    ) {
      tail++;
    }
    keep(0, 0, head);
    keep(oldLen - tail, newLen - tail, tail);
  }
  keep(oldLines.length, newLines.length, 0);
  return parts;
}

/** jsdiff's `diffArrays`, without the values; see `alignShared` for texts too far apart. */
export function alignItems(
  olds: readonly string[],
  news: readonly string[],
): DiffPart[] {
  const ids = new Map<string, number>();
  const oldIds = withoutPauses(numbered(olds, ids));
  const newIds = withoutPauses(numbered(news, ids));
  const search = new EditSearch(oldIds, newIds);
  return search.finish(DIFF_STEP_LIMIT)
    ? search.parts()
    : alignShared(oldIds, newIds, ids.size);
}

/** jsdiff's `diffLines`, likewise. */
export function alignLines(oldBody: string, newBody: string): DiffPart[] {
  return alignItems(linesWithEnds(oldBody), linesWithEnds(newBody));
}

/**
 * How many lines went and came. Every shortest answer has the same two
 * numbers, so this one is free to skip the lines only one side has, which is
 * nearly all the work where a document was rewritten.
 */
export function countChangedLines(
  oldBody: string,
  newBody: string,
): { added: number; removed: number } {
  const ids = new Map<string, number>();
  const oldIds = withoutPauses(numbered(linesWithEnds(oldBody), ids));
  const newIds = withoutPauses(numbered(linesWithEnds(newBody), ids));
  let unchanged = 0;
  for (const part of alignShared(oldIds, newIds, ids.size)) {
    if (!part.added && !part.removed) unchanged += part.count;
  }
  return {
    added: newIds.length - unchanged,
    removed: oldIds.length - unchanged,
  };
}

/** Steps jsdiff would take over the two lists, or null past `limit`. */
export function stepsBetween(
  olds: readonly string[],
  news: readonly string[],
  limit: number,
): number | null {
  const ids = new Map<string, number>();
  const search = new EditSearch(
    withoutPauses(numbered(olds, ids)),
    withoutPauses(numbered(news, ids)),
  );
  return search.finish(limit) ? search.steps : null;
}
