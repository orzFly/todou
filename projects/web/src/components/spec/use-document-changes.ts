import { useMemo } from "react";
import type { PluggableList } from "unified";
import { type Decorations, NO_DECORATIONS } from "@/lib/rehype-decorations.ts";
import { buildBaselineTree } from "@/lib/spec-baseline-tree.ts";
import { changeDecorations, pairedFences } from "@/lib/spec-decorations.ts";
import {
  buildSegmentIndex,
  type SegmentIndex,
} from "@/lib/spec-source-index.ts";

export type DocumentChanges = {
  index: SegmentIndex;
  /** What changed since the baseline, marked on the newer text. */
  changes: Decorations;
  /** The baseline body of each fence edited in place, by its opening line. */
  fenceBaselines: Map<number, string> | undefined;
};

/**
 * One markdown document against its baseline, as the decoration pass takes
 * it. `remarkPlugins` are those the document is drawn with: a ref that is a
 * link in one and text in the other is a change nobody made.
 */
export function useDocumentChanges(
  body: string,
  baselineBody: string | undefined,
  remarkPlugins: PluggableList,
): DocumentChanges {
  const index = useMemo(() => buildSegmentIndex(body), [body]);
  const baselineIndex = useMemo(
    () => (baselineBody === undefined ? null : buildSegmentIndex(baselineBody)),
    [baselineBody],
  );
  const marked = useMemo(
    () =>
      baselineIndex === null
        ? NO_DECORATIONS
        : changeDecorations(baselineIndex, index),
    [baselineIndex, index],
  );
  const hasStructures = marked.structures.length > 0;
  const baselineTree = useMemo(
    () =>
      baselineBody === undefined || !hasStructures
        ? undefined
        : buildBaselineTree(baselineBody, { remarkPlugins }),
    [baselineBody, hasStructures, remarkPlugins],
  );
  const changes = useMemo(
    () => ({ ...marked, baselineTree }),
    [marked, baselineTree],
  );
  const fenceBaselines = useMemo(
    () =>
      baselineIndex === null ? undefined : pairedFences(baselineIndex, index),
    [baselineIndex, index],
  );
  return { index, changes, fenceBaselines };
}
