/**
 * One navigation decision's inputs. Both ↑↓ and the counter read the same
 * `Stops`, so the number on screen is always the one the arrow will land on.
 */
export type Stops = {
  /** Page coordinates, ascending. */
  positions: number[];
  /** The line a candidate at rest aligns with, in the same coordinates. */
  pivot: number;
  tolerance?: number;
};

/**
 * How far off the pivot a candidate may sit and still count as the one the
 * reader is on. `scrollIntoView` lands a pixel or two off, and a candidate
 * that fails to exclude itself from both directions is one ↑↓ keeps
 * re-finding — the jam T-61 was opened about.
 */
const DEFAULT_TOLERANCE = 8;

/** Which candidate `direction` lands on, or -1 when there is none that way. */
export function stepIndex(
  { positions, pivot, tolerance = DEFAULT_TOLERANCE }: Stops,
  direction: 1 | -1,
): number {
  return direction === 1
    ? positions.findIndex((p) => p > pivot + tolerance)
    : positions.findLastIndex((p) => p < pivot - tolerance);
}

/**
 * Which candidate the reader is on, 1-based; 0 above all of them.
 *
 * Identical to `stepIndex(stops, 1)` by construction, which is what keeps the
 * counter and the arrows from describing the same screen differently: one ↓
 * always adds one, one ↑ always subtracts one.
 */
export function currentIndex(stops: Stops): number {
  const next = stepIndex(stops, 1);
  return next === -1 ? stops.positions.length : next;
}

/**
 * `Stops` on a page that ends. The stops near the end come to rest past the
 * furthest the page scrolls, so scrolling cannot tell them apart: at the
 * bottom every one of them is still "ahead", and ↓ used to land on the first
 * of them for good while the counter stayed short of the total.
 */
export type Walk = Stops & {
  /** The furthest the page scrolls, in the same coordinates. */
  max: number;
  /** The stop the reader stepped onto at the bottom, 0-based, or null. */
  walked: number | null;
};

/**
 * What a step that scrolls nothing announces, on the target the page hands
 * the counter and the rail: they otherwise re-measure on scroll alone.
 */
export const CHANGE_STEPPED = "stepped";

/** Where a step lands, and what it leaves the reader on. */
export type WalkStep = {
  index: number;
  /** False for a stop reached at the bottom, where there is nowhere to go. */
  scroll: boolean;
  /** The stop to remember at the bottom, or null when position says it. */
  walked: number | null;
};

function atBottom({ pivot, max, tolerance = DEFAULT_TOLERANCE }: Walk) {
  return pivot >= max - tolerance;
}

function beyondReach(walk: Walk, index: number): boolean {
  const position = walk.positions[index];
  return (
    position !== undefined &&
    position > walk.max + (walk.tolerance ?? DEFAULT_TOLERANCE)
  );
}

/**
 * Where `direction` takes the reader, or null when nothing is that way.
 *
 * Off the bottom this is `stepIndex`. At the bottom the stops that scrolling
 * cannot reach are taken one at a time, in order, by count rather than by
 * position, and ↑ retraces them until a stop the page can scroll to again.
 */
export function walkStep(walk: Walk, direction: 1 | -1): WalkStep | null {
  const remembered =
    walk.walked !== null && atBottom(walk) ? walk.walked : null;
  if (remembered === null) {
    const index = stepIndex(walk, direction);
    if (index === -1) return null;
    return {
      index,
      scroll: !(atBottom(walk) && beyondReach(walk, index)),
      walked: beyondReach(walk, index) ? index : null,
    };
  }
  const index = remembered + direction;
  if (index < 0 || index >= walk.positions.length) return null;
  const unreachable = beyondReach(walk, index);
  return {
    index,
    scroll: !unreachable,
    walked: unreachable ? index : null,
  };
}

/** The counter beside ↑↓, 1-based: position, until the reader walks the bottom. */
export function walkCount(walk: Walk): number {
  if (walk.walked !== null && atBottom(walk)) return walk.walked + 1;
  return currentIndex(walk);
}

const TYPING_TAGS = ["INPUT", "TEXTAREA", "SELECT"];

/** Radix runs its own first-letter typeahead over these same keys. */
const OVERLAY_SELECTOR = '[role="menu"],[role="dialog"],[role="listbox"]';

/**
 * Whether this keystroke is a navigation. A modifier belongs to the browser,
 * and an IME emits plain letters while composing pinyin — without this the
 * page would jump under a reader who is only typing.
 */
export function acceptsShortcut(event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const target = event.target as HTMLElement | null;
  if (target === null) return true;
  if (target.isContentEditable) return false;
  if (TYPING_TAGS.includes(target.tagName)) return false;
  // The target is not always an element — window and document both dispatch
  // here, and neither sits inside an overlay.
  if (typeof target.closest !== "function") return true;
  return target.closest(OVERLAY_SELECTOR) === null;
}
