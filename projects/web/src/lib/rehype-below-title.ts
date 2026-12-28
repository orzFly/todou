import type { MarkdownPlugin } from "@orz/ui-markdown";
import type { Element, Root } from "hast";

const HEADING = /^h([1-6])$/;

/**
 * Says every heading of a text one level lower than it is drawn, for a text
 * that stands under a page's own title: a card's `#` was a second `h1` beside
 * the card's (T-1165). By `aria-level` rather than orz's `headingLevel`, which
 * draws the headings of the lower levels too, a size smaller.
 */
export function rehypeBelowTitle() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        const level = HEADING.exec(child.tagName)?.[1];
        if (level !== undefined) {
          child.properties.ariaLevel = Math.min(6, Number(level) + 1);
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

export const BELOW_TITLE: MarkdownPlugin = {
  name: "below-title",
  rehypePlugins: [rehypeBelowTitle],
};
