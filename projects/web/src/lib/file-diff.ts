import {
  type FileContents,
  type FileDiffMetadata,
  processFile,
} from "@pierre/diffs";
import { alignLines, linesWithEnds } from "@todou/shared";
import { formatPatch, type StructuredPatchHunk } from "diff";

/** Unchanged lines around a change; jsdiff's own default, and so pierre's. */
const CONTEXT = 4;

function hunksOf(oldBody: string, newBody: string): StructuredPatchHunk[] {
  const oldLines = linesWithEnds(oldBody);
  const newLines = linesWithEnds(newBody);
  const hunks: StructuredPatchHunk[] = [];
  let hunk: StructuredPatchHunk | null = null;
  let oldPos = 0;
  let newPos = 0;
  const write = (sign: " " | "+" | "-", from: number, count: number) => {
    const lines = sign === "+" ? newLines : oldLines;
    for (const line of lines.slice(from, from + count)) {
      if (line.endsWith("\n")) hunk?.lines.push(sign + line.slice(0, -1));
      else hunk?.lines.push(sign + line, "\\ No newline at end of file");
    }
    if (hunk === null) return;
    if (sign !== "+") hunk.oldLines += count;
    if (sign !== "-") hunk.newLines += count;
  };
  const parts = alignLines(oldBody, newBody);
  parts.forEach(({ count, added, removed }, at) => {
    if (added || removed) {
      if (hunk === null) {
        const lead = Math.min(CONTEXT, parts[at - 1]?.count ?? 0);
        hunk = {
          oldStart: oldPos - lead + 1,
          oldLines: 0,
          newStart: newPos - lead + 1,
          newLines: 0,
          lines: [],
        };
        hunks.push(hunk);
        write(" ", oldPos - lead, lead);
      }
      write(added ? "+" : "-", added ? newPos : oldPos, count);
    } else if (count <= CONTEXT * 2 && at < parts.length - 1) {
      write(" ", oldPos, count);
    } else {
      write(" ", oldPos, Math.min(CONTEXT, count));
      hunk = null;
    }
    if (!added) oldPos += count;
    if (!removed) newPos += count;
  });
  return hunks;
}

/**
 * What `MultiFileDiff` makes of two files, for `FileDiff` to draw. pierre
 * lines the two up with jsdiff, which on a rewritten document holds the page
 * for seconds and has no limit (T-1030); everything after that step is its
 * own.
 */
export function fileDiffOf(
  oldFile: FileContents,
  newFile: FileContents,
): FileDiffMetadata {
  const patch = formatPatch({
    oldFileName: oldFile.name,
    newFileName: newFile.name,
    oldHeader: undefined,
    newHeader: undefined,
    hunks: hunksOf(oldFile.contents, newFile.contents),
  });
  const diff = processFile(patch, { oldFile, newFile });
  if (diff === undefined) throw new Error("the two files are the same");
  return diff;
}
