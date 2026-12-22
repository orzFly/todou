/**
 * Carrying a line range of one spec version over to another. The regions two
 * versions share are the ones jsdiff's `diffLines` finds, edit for edit: the
 * same greedy walk (Myers, O(ND)) with the same tie-breaks. It is written out
 * here because the walk is quadratic in the number of changed lines, and a
 * reader can be handed two versions that share none (T-617): this one costs
 * a few integers per step rather than objects, stops at a limit, and pauses
 * on the way so a server can answer other requests in between.
 */

/** Lines `from`–`to` of the old text, 1-based inclusive, `shift` lines further down in the new one. */
export type UnchangedRegion = { from: number; to: number; shift: number };

/**
 * Steps before two versions count as too far apart to align. Counted, not
 * timed, so the same pair always gets the same answer.
 *
 * No step looks at the same old line and new line twice, so two texts of
 * 5,400 lines each stay under it whatever they hold. Longer ones reach it
 * at about 7,700 changed lines, or sooner where most of their lines are
 * alike. It is half a second of work; without a limit, two files of the
 * largest size a push accepts are hours of it.
 */
export const REMAP_STEP_LIMIT = 30_000_000;

/** Steps between two pauses: a few milliseconds. */
const PAUSE_EVERY = 1_000_000;

/** No path reaches this diagonal. Real ones start at -1. */
const NONE = -2;

/** Each line as a number, equal lines alike, the terminator part of the line. */
function* linesOf(
  body: string,
  ids: Map<string, number>,
): Generator<void, Int32Array> {
  let lines = new Int32Array(1024);
  let count = 0;
  for (let at = 0; at < body.length; ) {
    const newline = body.indexOf("\n", at);
    const end = newline === -1 ? body.length : newline + 1;
    const line = body.slice(at, end);
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    if (count === lines.length) {
      const longer = new Int32Array(count * 2);
      longer.set(lines);
      lines = longer;
    }
    lines[count++] = id;
    at = end;
    if (count % 50_000 === 0) yield;
  }
  return lines.subarray(0, count);
}

/**
 * The search for the shortest list of edits, stopped and resumed at will.
 *
 * A diagonal is `oldPos - newPos`. `reach` holds, for each one, how far down
 * the old text its best path got after `edits` edits. Which way each step
 * went is one bit in `added`, row after row, so the steps can be followed
 * back from the end without keeping the paths themselves.
 */
class EditSearch {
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
  edits(): Uint8Array {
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
}

/**
 * The regions `newBody` keeps of `oldBody`, in order; null when the two are
 * further apart than `REMAP_STEP_LIMIT` allows. Yields every few
 * milliseconds of work.
 */
export function* unchangedRegions(
  oldBody: string,
  newBody: string,
): Generator<void, UnchangedRegion[] | null> {
  if (oldBody === newBody) {
    return [{ from: 1, to: Number.POSITIVE_INFINITY, shift: 0 }];
  }
  const ids = new Map<string, number>();
  const oldLines = yield* linesOf(oldBody, ids);
  const newLines = yield* linesOf(newBody, ids);
  ids.clear();

  const search = new EditSearch(oldLines, newLines);
  let pauseAt = PAUSE_EVERY;
  while (search.found === null) {
    search.addEdit();
    if (search.steps >= pauseAt) {
      if (search.steps >= REMAP_STEP_LIMIT) return null;
      pauseAt = search.steps + PAUSE_EVERY;
      yield;
    }
  }

  const edits = search.edits();
  const regions: UnchangedRegion[] = [];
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
    if (oldPos > from) {
      regions.push({ from: from + 1, to: oldPos, shift: newPos - oldPos });
    }
    if (edits[edit] === 1) newPos++;
    else oldPos++;
  }
  return regions;
}

export type RemappedRange = {
  outdated: boolean;
  start: number | null;
  end: number | null;
};

const OUTDATED: RemappedRange = { outdated: true, start: null, end: null };

/**
 * Where a 1-based inclusive line range stands in the new text. The range
 * survives only when it sits wholly inside one unchanged region: anything
 * else — deletion overlap, insertion or deletion splitting it — means the
 * anchored text no longer reads the same, i.e. outdated (GitHub semantics).
 */
export function rangeAmong(
  regions: readonly UnchangedRegion[] | null,
  start: number,
  end: number,
): RemappedRange {
  if (regions === null) return OUTDATED;
  let low = 0;
  let high = regions.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((regions[middle] as UnchangedRegion).to < start) low = middle + 1;
    else high = middle;
  }
  const region = regions[low];
  if (region === undefined || start < region.from || end > region.to) {
    return OUTDATED;
  }
  return {
    outdated: false,
    start: start + region.shift,
    end: end + region.shift,
  };
}

/** `rangeAmong` for one range, worked out in one go. */
export function remapLineRange(
  oldBody: string,
  newBody: string,
  start: number,
  end: number,
): RemappedRange {
  const work = unchangedRegions(oldBody, newBody);
  let step = work.next();
  while (!step.done) step = work.next();
  return rangeAmong(step.value, start, end);
}
