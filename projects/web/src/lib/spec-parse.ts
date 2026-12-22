import { parseMarkdown } from "@orz/ui-markdown/lib/markdown-processor";

type Tree = ReturnType<typeof parseMarkdown>;

/** Two, because a comparison asks about two versions in turn. */
const KEPT = 2;

const recent = new Map<string, WeakRef<Tree>>();

/**
 * `parseMarkdown` for the passes that only read the tree. Finding the changed
 * lines and indexing the segments both need the tree of the same document,
 * and parsing it is most of what either costs (T-1033). Held weakly: once
 * both have it, the tree of a large document is worth more as free memory.
 */
export function parsedDocument(source: string): Readonly<Tree> {
  const known = recent.get(source)?.deref();
  const tree = known ?? parseMarkdown(source);
  recent.delete(source);
  recent.set(source, new WeakRef(tree));
  for (const oldest of recent.keys()) {
    if (recent.size <= KEPT) break;
    recent.delete(oldest);
  }
  return tree;
}
