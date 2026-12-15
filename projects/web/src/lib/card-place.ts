import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import { shouldFollowBottom } from "@/api/timeline.ts";

/**
 * Where the reader stood in a card, kept on the history entry so that
 * returning to the entry puts them back there (T-1005).
 */
export type CardPlace = {
  /** The card that wrote it, `<slug>/<number>`. */
  card: string;
  /** The end of the timeline was on screen. */
  end: boolean;
  /**
   * The first unit of the timeline showing in the strip no overlay covers.
   * None while the timeline is still below the screen.
   */
  unit?: string;
  /** How far that unit's top stood below the strip's top, negative above it. */
  offset?: number;
  /** `window.scrollY`. */
  y: number;
};

const CARD = /^[a-z0-9][a-z0-9-]{0,63}\/[1-9]\d*$/;
const UNIT = /^(comment|event|group|hidden)-\d+$/;

/**
 * A place read back from a history entry, or null for anything that is not
 * one. The entry may have been written by an older version, or edited by
 * hand, and the unit ends up in a selector.
 */
export function parseCardPlace(raw: unknown): CardPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { card, end, unit, offset, y } = raw as Record<string, unknown>;
  if (typeof card !== "string" || !CARD.test(card)) return null;
  if (typeof end !== "boolean") return null;
  if (typeof y !== "number" || !Number.isFinite(y) || y < 0) return null;
  if (unit === undefined && offset === undefined) return { card, end, y };
  if (typeof unit !== "string" || !UNIT.test(unit)) return null;
  if (typeof offset !== "number" || !Number.isFinite(offset)) return null;
  return { card, end, unit, offset, y };
}

/**
 * Where the reader stands in `list` right now.
 *
 * Only units carrying `data-unit` are candidates: a placeholder, a fold or a
 * comment still being sent may not be there when the reader comes back, or
 * may by then stand for something else.
 */
export function sampleCardPlace(list: HTMLElement, card: string): CardPlace {
  const usable = usableViewport();
  const end = shouldFollowBottom(
    list.getBoundingClientRect().bottom,
    window.innerHeight,
  );
  const y = Math.round(window.scrollY);
  for (const child of list.children) {
    const unit = child.getAttribute("data-unit");
    if (unit === null) continue;
    const box = child.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= usable.top) continue;
    // Every later unit sits lower still.
    if (box.top >= usable.top + usable.height) break;
    return { card, end, unit, offset: Math.round(box.top - usable.top), y };
  }
  return { card, end, y };
}

/** Scroll the window so the reader stands at `place` in `list` again. */
export function placeCard(list: HTMLElement, place: CardPlace): void {
  if (place.end) {
    // `@orz/ui`'s `landAtBottom` does the same, but does not export the step.
    const root = document.documentElement;
    window.scrollTo(0, Math.max(0, root.scrollHeight - root.clientHeight));
    return;
  }
  const unit =
    place.unit === undefined
      ? null
      : list.querySelector(`:scope > [data-unit="${place.unit}"]`);
  const box = unit?.getBoundingClientRect();
  if (box !== undefined && box.height > 0 && place.offset !== undefined) {
    const delta = box.top - (usableViewport().top + place.offset);
    // Less than a scroll step only shakes the page (T-690).
    if (Math.abs(delta) >= 1) window.scrollBy(0, delta);
    return;
  }
  window.scrollTo(0, place.y);
}
