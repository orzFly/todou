import type { EditorView } from "@codemirror/view";
import {
  rekeyStagedTokens,
  stagedKeysIn,
  stagedTokenRanges,
} from "@orz/ui-codemirror/extensions/staged-tokens";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { StagedFiles } from "@/components/issue/staged-files.tsx";
import type { MarkdownEditorHandle } from "@/components/shared/markdown-editor.tsx";
import { draftsSay } from "@/lib/drafts.ts";
import {
  dropFile,
  dropUnnamedFiles,
  keepFile,
  keptFile,
} from "@/lib/kept-files.ts";

/**
 * A text without the placeholders of its staged files, or of those `lost`
 * names: one that names no file would upload nothing.
 */
export function withoutStagedTokens(
  text: string,
  lost: (key: string) => boolean = () => true,
): string {
  let out = text;
  for (const range of stagedTokenRanges(text, lost).reverse()) {
    // A token between two words takes one of its two spaces with it.
    const between = range.unitFrom < range.from && range.unitTo > range.to;
    out =
      out.slice(0, range.unitFrom) +
      (between ? " " : "") +
      out.slice(range.unitTo);
  }
  return out;
}

/** Once for each time the page is loaded. */
let tidied = false;

/**
 * Keeps the files a comment box places for as long as it places them, beside
 * the draft that names them (T-1231), and finds them again for a text put in
 * the box from an earlier visit.
 */
export function useKeptFiles(
  staging: StagedFiles,
  editor: RefObject<MarkdownEditorHandle | null>,
  view: RefObject<EditorView | null>,
): {
  /** Whether files are being looked for: until then the text is not whole. */
  finding: boolean;
  /** True while they are put in, which is no edit of the reader's. */
  placing: RefObject<boolean>;
  /** Puts in the files that the text names and the box has not got. */
  find: () => Promise<void>;
} {
  const mine = useRef(new Set<string>());
  const [finding, setFinding] = useState(false);
  const placing = useRef(false);
  const { staged } = staging;

  useEffect(() => {
    const placed = new Set(staged.map(({ key }) => key));
    for (const { key, file } of staged) {
      if (mine.current.has(key)) continue;
      mine.current.add(key);
      void keepFile(key, file);
    }
    for (const key of mine.current) {
      if (placed.has(key)) continue;
      mine.current.delete(key);
      void dropFile(key);
    }
  }, [staged]);

  useEffect(() => {
    if (tidied) return;
    tidied = true;
    void dropUnnamedFiles((key) => draftsSay(`(staged:${key})`));
  }, []);

  /** `file` where `text` has the placeholder of an earlier visit's `key`. */
  function place(handle: MarkdownEditorHandle, key: string, file: File) {
    const old = (one: string) => one === key;
    const [range] = stagedTokenRanges(handle.getValue(), old);
    if (range === undefined) return;
    const known = stagedKeysIn(handle.getValue(), staging.editor.knows);
    staging.stage([file], { at: { from: range.unitFrom, to: range.unitTo } });
    const text = handle.getValue();
    const added = stagedKeysIn(text, staging.editor.knows).find(
      (one) => !known.includes(one),
    );
    // Placed more than once, it is one file still.
    if (added !== undefined && stagedKeysIn(text, old).length > 0)
      handle.setValue(rekeyStagedTokens(text, new Map([[key, added]])));
  }

  async function find() {
    const keys = stagedKeysIn(
      editor.current?.getValue() ?? "",
      (key) => !staging.editor.knows(key),
    );
    if (keys.length === 0) return;
    setFinding(true);
    const files = new Map<string, File>();
    for (const key of keys) {
      const file = await keptFile(key);
      if (file !== null) files.set(key, file);
    }
    setFinding(false);
    const handle = editor.current;
    if (handle === null) return;
    placing.current = true;
    const text = handle.getValue();
    const whole = withoutStagedTokens(
      text,
      (key) => keys.includes(key) && !files.has(key),
    );
    if (whole !== text) handle.setValue(whole);
    for (const [key, file] of files) place(handle, key, file);
    placing.current = false;
    // Where the reader goes on writing, not after the last of the files.
    const end = view.current?.state.doc.length;
    if (end !== undefined)
      view.current?.dispatch({ selection: { anchor: end } });
  }

  return { finding, placing, find };
}
