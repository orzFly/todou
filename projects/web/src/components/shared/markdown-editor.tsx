import {
  type MarkdownEditorProps,
  MarkdownEditor as OrzMarkdownEditor,
} from "@orz/ui-codemirror/components/markdown-editor";
import { memo, useRef, useState } from "react";
import { isPairedPicture } from "@/components/issue/attachment-markdown.tsx";
import { plainTextEditor } from "@/lib/plain-text-editor.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";

export type {
  EditorFileStaging,
  MarkdownEditorHandle,
  MarkdownEditorProps,
  StagingSurface,
} from "@orz/ui-codemirror/components/markdown-editor";

type Props = Omit<MarkdownEditorProps, "plain" | "imagePairOffers" | "isImage">;

/**
 * Drawn again only for a prop that changed. orz's editor writes to its view
 * each time it is drawn, and on iOS a write that lands between the input
 * method's change and the frame CodeMirror reads it in puts the old text back:
 * `tianqi` ended up as 天气n (T-1229).
 */
const SteadyEditor = memo(OrzMarkdownEditor);

/**
 * The host's callbacks under one identity each, calling whichever the host
 * passed last. One it does not pass stays out: Escape with nothing to cancel
 * is the page's.
 */
function useSteadyCallbacks(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const [steady] = useState(
    (): Required<
      Pick<
        Props,
        | "onChange"
        | "onSubmit"
        | "onCancel"
        | "onPaste"
        | "onDrop"
        | "onDragOver"
        | "onView"
      >
    > => ({
      onChange: (value) => latest.current.onChange?.(value),
      // Mod-Enter, which every box that has it sends on.
      onSubmit: (value) => {
        if (!wordUnfinished()) latest.current.onSubmit?.(value);
      },
      onCancel: () => latest.current.onCancel?.(),
      onPaste: (event) => latest.current.onPaste?.(event),
      onDrop: (event) => latest.current.onDrop?.(event),
      onDragOver: (event) => latest.current.onDragOver?.(event),
      onView: (view) => latest.current.onView?.(view),
    }),
  );
  return {
    onChange: props.onChange && steady.onChange,
    onSubmit: props.onSubmit && steady.onSubmit,
    onCancel: props.onCancel && steady.onCancel,
    onPaste: props.onPaste && steady.onPaste,
    onDrop: props.onDrop && steady.onDrop,
    onDragOver: props.onDragOver && steady.onDragOver,
    onView: props.onView && steady.onView,
  };
}

/**
 * Every markdown box in the app mounts this rather than orz's editor: the
 * plain-textarea setting (T-709) is per browser, so a host that forgot to
 * pass it would quietly ignore it.
 *
 * Read once, at mount, as orz reads `plain`: switching under an open draft
 * would drop it. `initialValue` is read then too, and a host that passes its
 * draft for one would have the box drawn again on every keystroke. Image pairs
 * are offered only for files staged here (T-767); an image pasted as a line of
 * Markdown stays as its author wrote it. An embed that is no picture is never
 * half of one (T-1038).
 */
export function MarkdownEditor(props: Props) {
  const [plain] = useState(plainTextEditor);
  const [initialValue] = useState(props.initialValue);
  const callbacks = useSteadyCallbacks(props);
  return (
    <SteadyEditor
      {...props}
      {...callbacks}
      initialValue={initialValue}
      plain={plain}
      imagePairOffers="staged"
      isImage={isPairedPicture}
    />
  );
}
