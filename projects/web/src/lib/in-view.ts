/** Where down a box to look: near its top, at its middle, near its foot. */
const HEIGHTS = [0.1, 0.5, 0.9];

/** A dialog, or the veil it lays over the page: gone before long, if not yet. */
function isDialogs(hit: Element): boolean {
  if (hit.closest("[role=dialog],[role=alertdialog]") !== null) return true;
  const { width, height } = hit.getBoundingClientRect();
  const { clientWidth, clientHeight } = hit.ownerDocument.documentElement;
  return (
    width >= clientWidth &&
    height >= clientHeight &&
    getComputedStyle(hit).position === "fixed"
  );
}

/**
 * Whether `el` can be seen: it is in the window, and under nothing pinned
 * over the page, a header, the title's mirror or the comment box. Any part of
 * it will do, or `whole` asks for its top and its foot as well.
 */
export function inView(el: Element, { whole = false } = {}): boolean {
  const box = el.getBoundingClientRect();
  // Nothing lays it out, in a test's document: there is nothing to be off of.
  if (box.width === 0 && box.height === 0) return true;
  const { ownerDocument: doc } = el;
  const top = Math.max(box.top, 0);
  const foot = Math.min(box.bottom, doc.documentElement.clientHeight);
  if (foot <= top || (whole && (top > box.top || foot < box.bottom))) {
    return false;
  }
  const x = box.left + box.width / 2;
  const seen = (at: number) => {
    // What holds it is hit where the pointer goes through it, as it does
    // through a disabled button, and all over the page while a menu is open.
    const own = (hit: Element) => el.contains(hit) || hit.contains(el);
    const [hit] = doc
      .elementsFromPoint(x, top + (foot - top) * at)
      .filter((one) => own(one) || !isDialogs(one));
    return hit !== undefined && own(hit);
  };
  return whole ? HEIGHTS.every(seen) : HEIGHTS.some(seen);
}
