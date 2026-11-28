/**
 * The utility classes that clip a box's overflow vertically. `overflow-x-*`
 * other than `clip` counts too: a non-`visible` value on one axis turns a
 * `visible` other axis into `auto`.
 */
const CLIPS =
  /(^|\s)(truncate|line-clamp-\d+|overflow-(hidden|clip|auto|scroll)|overflow-x-(hidden|auto|scroll)|overflow-y-(hidden|clip|auto|scroll))(\s|$)/;

/**
 * The class lists of every box between `inner` and `outer` (exclusive) that
 * clips vertically. A user chip's agent badge hangs 4px below the avatar,
 * outside every box the chip draws, so any of these cuts it (T-765).
 * happy-dom applies no stylesheet, which is why this reads classes rather
 * than computed styles.
 */
export function clippingAncestors(inner: Element, outer: Element): string[] {
  const found: string[] = [];
  for (
    let el = inner.parentElement;
    el !== null && el !== outer;
    el = el.parentElement
  ) {
    if (CLIPS.test(el.getAttribute("class") ?? "")) {
      found.push(el.getAttribute("class") ?? "");
    }
  }
  return found;
}
