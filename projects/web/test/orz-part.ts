import { type PartName, type PartState, readPart } from "@orz/ui/names";
import { readPart as readContentPart, sel } from "@orz/ui-content/names";

/**
 * How orz draws `el` as its part `part`: the variant, size, intent and so on
 * it was given. Throws unless `el` is that part, so that a case expecting a
 * look to be absent cannot pass on an element that never had one.
 */
export function partOf<P extends PartName>(
  el: Element | null | undefined,
  part: P,
): PartState<P> {
  const state = el ? readPart(el, part) : null;
  if (state === null) {
    throw new Error(`not orz's ${part}: ${el?.outerHTML.slice(0, 200)}`);
  }
  return state;
}

export type Side = "before" | "after";

/** The picture on one side of a comparison drawn side by side. */
export function compareImage(
  root: ParentNode,
  side: Side,
): HTMLImageElement | null {
  return root.querySelector(`${sel(`orz-compare-cell--side-${side}`)} img`);
}

/** Whether a Markdown image is drawn as one that a click opens in the viewer. */
export const opensInViewer = (image: Element | null): boolean =>
  image !== null &&
  readContentPart(image, "attachment-viewer-linked-image") !== null;
