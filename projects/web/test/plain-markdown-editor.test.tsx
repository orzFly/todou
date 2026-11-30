import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import {
  PLAIN_TEXT_EDITOR_STORAGE_KEY,
  setPlainTextEditor,
} from "../src/lib/plain-text-editor.ts";

/**
 * The plain textarea itself is orz's `PlainMarkdownEditor`, tested there.
 * What is todou's is the setting and the wrapper that reads it.
 */

beforeEach(() => setPlainTextEditor(true));
afterEach(() => setPlainTextEditor(false));

function box(root: ParentNode): HTMLTextAreaElement {
  const found = root.querySelector<HTMLTextAreaElement>(
    'textarea[data-slot="markdown-editor"]',
  );
  if (found === null) throw new Error("no plain editor");
  return found;
}

describe("the browser setting (T-709)", () => {
  it("is kept in this browser's storage", () => {
    expect(localStorage.getItem(PLAIN_TEXT_EDITOR_STORAGE_KEY)).toBe("on");
    setPlainTextEditor(false);
    expect(localStorage.getItem(PLAIN_TEXT_EDITOR_STORAGE_KEY)).toBeNull();
  });

  it("mounts a textarea in place of CodeMirror", () => {
    const view = render(<MarkdownEditor initialValue="# hi" />);
    expect(box(view.container).value).toBe("# hi");
    expect(view.container.querySelector(".cm-editor")).toBeNull();
  });

  it("leaves an editor already open as it was when switched", () => {
    const view = render(<MarkdownEditor initialValue="draft" />);
    act(() => setPlainTextEditor(false));
    expect(box(view.container).value).toBe("draft");
    view.rerender(<MarkdownEditor initialValue="draft" />);
    expect(view.container.querySelector(".cm-editor")).toBeNull();
  });
});
