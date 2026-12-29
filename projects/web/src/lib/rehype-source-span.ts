import type { Element, Root } from "hast";
import type { SourceSpan } from "./quote-cut.ts";

/** Where in the source an element was written, for what is selected in it. */
export const SOURCE_SPAN_ATTR = "data-source-span";

/** `data-source-span="from-to"`, or null for none. */
export function parseSourceSpan(
  value: string | null | undefined,
): SourceSpan | null {
  const [, from, to] = /^(\d+)-(\d+)$/.exec(value ?? "") ?? [];
  return from === undefined || Number(from) > Number(to)
    ? null
    : { from: Number(from), to: Number(to) };
}

/**
 * Says on every element where in the source it was written. `data-loc` has the
 * lines, and of blocks alone; a word in a bold one or a link is told by this.
 */
export function rehypeSourceSpan() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        const from = child.position?.start.offset;
        const to = child.position?.end.offset;
        if (from !== undefined && to !== undefined) {
          child.properties[SOURCE_SPAN_ATTR] = `${from}-${to}`;
        }
        visit(child);
      }
    };
    visit(tree);
  };
}
