import type { Element, ElementContent } from "hast";

/**
 * True when this img node is a swapped image the spec view turns into an
 * image comparison (T-722), which is block content. Answers from the tree
 * alone: it decides between `<p>` and `<div>`, and an element type that
 * flipped when data arrived would unmount and rebuild the whole paragraph,
 * taking a live selection with it (T-60).
 */
export function isSwapImgNode(child: Element | ElementContent): boolean {
  return (
    child.type === "element" &&
    child.tagName === "img" &&
    typeof child.properties.dataSwapSrc === "string"
  );
}
