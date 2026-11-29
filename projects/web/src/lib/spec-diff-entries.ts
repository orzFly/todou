import {
  type FileNode,
  type FileStatus,
  fileTreeNodes,
} from "@orz/ui/lib/file-tree";
import { detectRenames, type SpecFile } from "@todou/shared";

export type SpecDiffEntry = {
  /** The path in the viewed version; the baseline's for a removed file. */
  path: string;
  kind: "added" | "removed" | "changed" | "renamed" | "unchanged";
  /** The baseline path a renamed file moved from. */
  from?: string;
  oldBody: string;
  newBody: string;
};

/**
 * `paths` in the order the file tree lists them: folders first, then names in
 * natural order, at every level. The source stack and the cross-file ↑↓ take
 * it too, so going down the page is going down the rail.
 */
export function inTreeOrder(paths: readonly string[]): string[] {
  const order: string[] = [];
  const walk = (nodes: readonly FileNode[]) => {
    for (const node of nodes) {
      if (node.directory) walk(node.children ?? []);
      else order.push(node.path);
    }
  };
  walk(fileTreeNodes(paths));
  return order;
}

/**
 * Every file of either version, classified, in the file tree's order. The
 * source stack draws the whole set rather than the differing subset, so a
 * file neither version touched is a collapsed placeholder instead of an
 * absence (T-203) — and presence, not body text, is what separates a class
 * from a class, which is how an empty file's addition stops reading as
 * "these versions are identical".
 */
export function diffEntries(
  before: SpecFile[],
  after: SpecFile[],
): SpecDiffEntry[] {
  const from = new Map(before.map((f) => [f.path, f.body]));
  const to = new Map(after.map((f) => [f.path, f.body]));
  const renames = detectRenames(from, to);
  const renamedFrom = new Map(renames.map((r) => [r.to, r.from]));
  const renamedAway = new Set(renames.map((r) => r.from));
  return inTreeOrder(
    [...new Set([...from.keys(), ...to.keys()])].filter(
      (path) => !renamedAway.has(path),
    ),
  ).map((path): SpecDiffEntry => {
    const source = renamedFrom.get(path) ?? path;
    const oldBody = from.get(source);
    const newBody = to.get(path);
    if (oldBody === undefined) {
      return { path, kind: "added", oldBody: "", newBody: newBody ?? "" };
    }
    if (newBody === undefined) {
      return { path, kind: "removed", oldBody, newBody: "" };
    }
    if (source !== path) {
      return { path, kind: "renamed", from: source, oldBody, newBody };
    }
    return {
      path,
      kind: oldBody === newBody ? "unchanged" : "changed",
      oldBody,
      newBody,
    };
  });
}

/** What the stack draws as a difference, and what ↑↓ therefore steps over. */
export function isDifference(entry: SpecDiffEntry): boolean {
  return entry.kind !== "unchanged";
}

const STATUS: Record<SpecDiffEntry["kind"], FileStatus | null> = {
  added: "added",
  changed: "modified",
  removed: "deleted",
  renamed: "renamed",
  unchanged: null,
};

/** The file tree's marks for a comparison, by path; an untouched file has none. */
export function fileTreeStatus(
  entries: readonly SpecDiffEntry[],
): Record<string, FileStatus> {
  const status: Record<string, FileStatus> = {};
  for (const entry of entries) {
    const mark = STATUS[entry.kind] ?? null;
    if (mark !== null) status[entry.path] = mark;
  }
  return status;
}
