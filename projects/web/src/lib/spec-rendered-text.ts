import { SOURCE_LINE_ATTR } from "@orz/ui-markdown/lib/rehype-source-lines";

/** What the page puts in a block that the document does not have. */
const NOT_SOURCE = [
  "[data-annotation-ui]",
  ".spec-del",
  ".spec-del-block",
  ".spec-del-structure",
  ".spec-del-img",
  ".spec-list-number",
].join();

/**
 * Text nodes of a block as the *document* has them — the annotation UI and
 * the `<del>` runs the review view injects are not part of the source and
 * would shift every offset after them. `own` leaves out the text of a block
 * inside this one, as a list has in its items.
 */
export function sourceTextWalker(
  block: Element,
  { own = false }: { own?: boolean } = {},
): TreeWalker {
  const out = own ? `${NOT_SOURCE},[${SOURCE_LINE_ATTR}]` : NOT_SOURCE;
  return document.createTreeWalker(
    block,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode: (node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) {
          return NodeFilter.FILTER_ACCEPT;
        }
        return (node as Element).matches(out)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP;
      },
    },
  );
}

export function renderedTextOf(
  block: Element,
  { own = false }: { own?: boolean } = {},
): string {
  const walker = sourceTextWalker(block, { own });
  let text = "";
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    text += n.nodeValue ?? "";
  }
  return text;
}
