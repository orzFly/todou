import { isUnselectable, leavesIn, selectionEnds } from "./quote-selection.ts";

const runsInLine = (display: string) => /^(inline|contents|ruby)/.test(display);

/** Takes the elements that break a line, and nothing that is in no line. */
const BREAKS = (node: Node) => {
  const { display, position, float } = getComputedStyle(node as Element);
  const isApart =
    display === "none" ||
    // Laid out as one letter, whatever is in it.
    display.startsWith("inline-") ||
    position === "absolute" ||
    position === "fixed" ||
    (float !== "" && float !== "none");
  if (isApart) return NodeFilter.FILTER_REJECT;
  return node.nodeName === "BR" || !runsInLine(display)
    ? NodeFilter.FILTER_ACCEPT
    : NodeFilter.FILTER_SKIP;
};

/**
 * The paragraph of `container` that `node` is in, or the line up to a `br`.
 * Null where a line ends at a newline of the text, as in a mail or a log, of
 * which the browser knows more than its boxes do.
 */
function paragraphAround(node: Node, container: Element): Range | null {
  let block = node.parentElement ?? container;
  while (
    block !== container &&
    runsInLine(getComputedStyle(block).display) &&
    block.parentElement !== null
  ) {
    block = block.parentElement;
  }
  if (/pre|break-spaces/.test(getComputedStyle(block).whiteSpace)) return null;
  const paragraph = document.createRange();
  paragraph.selectNodeContents(block);
  const breaks = document.createTreeWalker(
    block,
    NodeFilter.SHOW_ELEMENT,
    BREAKS,
  );
  for (let at = breaks.nextNode(); at !== null; at = breaks.nextNode()) {
    const isBefore =
      at.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!isBefore) {
      paragraph.setEndBefore(at);
      break;
    }
    paragraph.setStartAfter(at);
  }
  return paragraph;
}

/**
 * Makes three clicks in `container` select the whole paragraph. Chromium and
 * WebKit end it at the first box that is out of the flow, as a file's download
 * and a person's initials are, though neither breaks the line; Chromium also
 * ends it at whatever is `user-select: none`, as the title of a card is
 * (T-1302). For orz to do in all that it draws: UI-786.
 *
 * A selection that has the whole paragraph is left as the browser made it, and
 * so is one that was dragged on into another.
 */
export function takeWholeParagraph(container: Element): void {
  const ends = selectionEnds(container);
  if (ends === null) return;
  const canBeTaken = (all: ReturnType<typeof leavesIn>) =>
    all.filter((leaf) => !isUnselectable(leaf, container));
  const taken = canBeTaken(leavesIn(container, ends));
  const inCode = (node: Node) => node.getRootNode() instanceof ShadowRoot;
  const first = taken[0]?.node;
  if (first === undefined || inCode(first)) return;

  const paragraph = paragraphAround(first, container);
  // WebKit takes the code under a paragraph too, which is not dragged over.
  if (
    paragraph === null ||
    taken.some(({ node }) => !inCode(node) && !paragraph.intersectsNode(node))
  ) {
    return;
  }
  const whole = canBeTaken(
    leavesIn(container, {
      start: { node: paragraph.startContainer, offset: paragraph.startOffset },
      end: { node: paragraph.endContainer, offset: paragraph.endOffset },
    }),
  );
  const has = new Set(taken.map(({ node }) => node));
  const [from, to] = [whole[0], whole.at(-1)];
  if (
    from === undefined ||
    to === undefined ||
    whole.every(({ node }) => has.has(node))
  ) {
    return;
  }

  const wanted = document.createRange();
  if (from.node instanceof Text) wanted.setStart(from.node, from.from);
  else wanted.setStartBefore(from.node);
  if (to.node instanceof Text) wanted.setEnd(to.node, to.to);
  else wanted.setEndAfter(to.node);
  // An action's sentence goes on from its author's name, which is no part of it.
  if (!container.contains(ends.start.node)) {
    wanted.setStart(ends.start.node, ends.start.offset);
  }
  getSelection()?.setBaseAndExtent(
    wanted.startContainer,
    wanted.startOffset,
    wanted.endContainer,
    wanted.endOffset,
  );
}
