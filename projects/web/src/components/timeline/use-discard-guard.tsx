import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { type ReactNode, type RefObject, useState } from "react";
import type { MarkdownEditorHandle } from "@/components/shared/markdown-editor.tsx";

/**
 * Closing an edit that changed something asks first: Escape, Cancel and the
 * pencil all close, and only Cancel looks like it discards. "Changed" is the
 * leave guard's test — the text differs from what it opened with, beyond
 * whitespace at its ends, or a file is staged.
 */
export function useDiscardGuard({
  editor,
  original,
  staged,
  close,
}: {
  editor: RefObject<MarkdownEditorHandle | null>;
  /** The text the editor opened with. */
  original: string;
  /** How many files are staged in it. */
  staged: number;
  /** Discards the edit and closes the editor. */
  close: () => void;
}): { requestClose: () => void; dialog: ReactNode } {
  const [asking, setAsking] = useState(false);

  function changed(): boolean {
    const text = editor.current?.getValue() ?? original;
    return text.trim() !== original.trim() || staged > 0;
  }

  function requestClose() {
    if (!changed()) {
      close();
      return;
    }
    // The dialog hands focus back to what held it when it opened: the
    // editor, rather than the Cancel button or the pencil that was pressed.
    editor.current?.focus();
    setAsking(true);
  }

  const dialog = (
    <ConfirmDialog
      open={asking}
      onOpenChange={setAsking}
      title="Discard changes?"
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      destructive
      onConfirm={() => {
        setAsking(false);
        close();
      }}
    />
  );
  return { requestClose, dialog };
}
