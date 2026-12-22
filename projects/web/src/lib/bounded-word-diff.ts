import { coalescedWordDiff, type WordDiffResult } from "@orz/ui-code/word-diff";
import { stepsBetween } from "@todou/shared";

/**
 * Steps one document may spend on comparing words, about a second of a
 * reader's page. The walk is quadratic in how much a paragraph changed, and a
 * paragraph can be as long as a push allows (T-1030). The heaviest real
 * revision when this was set took 57,000.
 */
export const WORD_STEP_LIMIT = 3_000_000;

/** How much faster `stepsBetween` takes a step than the word diff does. */
const MEASURING_IS_FASTER = 20;

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** The pieces `coalescedWordDiff` compares. */
const piecesOf = (text: string): string[] =>
  Array.from(segmenter.segment(text), ({ segment }) => segment);

/** All of it gone and all of it new, but for the words it still starts and ends with. */
function rewritten(olds: string[], news: string[]): WordDiffResult {
  const shorter = Math.min(olds.length, news.length);
  let head = 0;
  while (head < shorter && olds[head] === news[head]) head++;
  let tail = 0;
  while (tail < shorter - head && olds.at(-1 - tail) === news.at(-1 - tail)) {
    tail++;
  }
  const lengthOf = (pieces: string[]) => pieces.join("").length;
  const start = lengthOf(news.slice(0, head));
  const gone = lengthOf(olds.slice(head, olds.length - tail));
  const came = lengthOf(news.slice(head, news.length - tail));
  return {
    ins: came === 0 ? [] : [{ start, end: start + came }],
    del: gone === 0 ? [] : [{ at: start, from: start, to: start + gone }],
  };
}

/**
 * `coalescedWordDiff` for the paragraphs of one document, in order. One whose
 * comparison would go past what is left of `limit` is shown as rewritten
 * instead; those after it still get their words compared.
 */
export function boundedWordDiff(
  limit = WORD_STEP_LIMIT,
): (oldText: string, newText: string) => WordDiffResult {
  let left = limit;
  return (oldText, newText) => {
    if (oldText === newText) return { ins: [], del: [] };
    const olds = piecesOf(oldText);
    const news = piecesOf(newText);
    const steps = stepsBetween(olds, news, left);
    left -= steps ?? left / MEASURING_IS_FASTER;
    return steps === null
      ? rewritten(olds, news)
      : coalescedWordDiff(oldText, newText);
  };
}
