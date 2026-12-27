import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { MarkdownEditorHandle } from "@/components/shared/markdown-editor.tsx";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";

/**
 * Closing an edit that changed something asks first: Escape, Cancel and the
 * pencil all close, and only Cancel looks like it discards. "Changed" is also
 * what the leave guard is told, so the editor is `ownerManagedDirty`: the text
 * differs, beyond whitespace at its ends, from what the editor opened with or
 * last had saved. A staged file has its placeholder in the text.
 */
export function useDiscardGuard({
  editor,
  original,
  close,
  closeSaved,
}: {
  editor: RefObject<MarkdownEditorHandle | null>;
  /** The text the editor opens with. */
  original: string;
  /** Discards the edit and closes the editor. */
  close: () => void;
  /** Closes the editor over a text that is saved. */
  closeSaved: () => void;
}): {
  requestClose: () => void;
  /**
   * A save of `text`, as the editor held it, has landed: closes the editor, or
   * leaves it open on what was typed since, which is now the change.
   */
  saved: (text: string) => void;
  dialog: ReactNode;
} {
  const [asking, setAsking] = useState(false);
  // Held from the editor's opening: `original` moves when somebody else edits
  // the same text, and a saved one has links where the editor still has the
  // placeholders of its files.
  const base = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (editor.current === null) base.current = null;
    else base.current ??= original;
  });

  function changed(): boolean {
    if (editor.current === null || base.current === null) return false;
    return editor.current.getValue().trim() !== base.current.trim();
  }
  useDirtySource(changed);

  const answered = useAnsweredSave(
    () => editor.current?.getValue().trimEnd() ?? null,
    () => {
      setAsking(false);
      closeSaved();
    },
  );

  function saved(text: string) {
    const closed = answered(text.trimEnd());
    if (!closed && editor.current !== null) base.current = text;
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
  return { requestClose, saved, dialog };
}
