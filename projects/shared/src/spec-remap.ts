import {
  DIFF_STEP_LIMIT,
  EditSearch,
  linesWithEnds,
  numbered,
  withoutPauses,
} from "./line-diff.ts";

/** Lines `from`–`to` of the old text, 1-based inclusive, `shift` lines further down in the new one. */
export type UnchangedRegion = { from: number; to: number; shift: number };

/** Steps between two pauses: a few milliseconds. */
const PAUSE_EVERY = 1_000_000;

/**
 * The regions `newBody` keeps of `oldBody`, in order; null when the two are
 * further apart than `DIFF_STEP_LIMIT` allows. Yields every few
 * milliseconds of work, so a server can answer other requests in between.
 */
export function* unchangedRegions(
  oldBody: string,
  newBody: string,
): Generator<void, UnchangedRegion[] | null> {
  if (oldBody === newBody) {
    return [{ from: 1, to: Number.POSITIVE_INFINITY, shift: 0 }];
  }
  const ids = new Map<string, number>();
  const oldLines = yield* numbered(linesWithEnds(oldBody), ids);
  const newLines = yield* numbered(linesWithEnds(newBody), ids);
  ids.clear();

  const search = new EditSearch(oldLines, newLines);
  while (!search.finish(search.steps + PAUSE_EVERY)) {
    if (search.steps >= DIFF_STEP_LIMIT) return null;
    yield;
  }

  const regions: UnchangedRegion[] = [];
  let oldPos = 0;
  let newPos = 0;
  for (const { count, added, removed } of search.parts()) {
    if (!added && !removed) {
      regions.push({
        from: oldPos + 1,
        to: oldPos + count,
        shift: newPos - oldPos,
      });
    }
    if (!added) oldPos += count;
    if (!removed) newPos += count;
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
  return rangeAmong(
    withoutPauses(unchangedRegions(oldBody, newBody)),
    start,
    end,
  );
}
