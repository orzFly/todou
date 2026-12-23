import type { Element, Root } from "hast";

/** As React hands it to the `div` override; hast spells it `dataFenceBaseline`. */
export const FENCE_BASELINE_ATTR = "data-fence-baseline";

/**
 * Wraps the `<pre>` of each code block edited in place in a `<div>` carrying
 * its baseline body. The document under review finds a fence's baseline by
 * the source line stamped on it; a document embedded in it has no stamps,
 * which would be taken for lines of the document around (T-1036).
 *
 * `baselines` is keyed by the line the fence opens on.
 */
export function rehypeFenceBaselines({
  baselines,
}: {
  baselines: ReadonlyMap<number, string>;
}) {
  const visit = (parent: Root | Element) => {
    parent.children.forEach((child, at) => {
      if (child.type !== "element") return;
      const line = child.position?.start.line;
      const baseline =
        child.tagName === "pre" && line !== undefined
          ? baselines.get(line)
          : undefined;
      if (baseline === undefined) {
        visit(child);
        return;
      }
      parent.children[at] = {
        type: "element",
        tagName: "div",
        properties: { dataFenceBaseline: baseline },
        children: [child],
      };
    });
  };
  return (tree: Root) => visit(tree);
}
