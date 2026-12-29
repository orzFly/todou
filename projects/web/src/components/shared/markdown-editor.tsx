import {
  type MarkdownEditorProps,
  MarkdownEditor as OrzMarkdownEditor,
} from "@orz/ui-codemirror/components/markdown-editor";
import { useState } from "react";
import { isPairedPicture } from "@/components/issue/attachment-markdown.tsx";
import { plainTextEditor } from "@/lib/plain-text-editor.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";

export type {
  EditorFileStaging,
  MarkdownEditorHandle,
  MarkdownEditorProps,
  StagingSurface,
} from "@orz/ui-codemirror/components/markdown-editor";

/**
 * Every markdown box in the app mounts this rather than orz's editor: the
 * plain-textarea setting (T-709) is per browser, so a host that forgot to
 * pass it would quietly ignore it.
 *
 * Read once, at mount, as orz reads `plain`: switching under an open draft
 * would drop it. Mod-Enter, which every box that has it sends on, waits for the
 * word being composed (T-1234). Image pairs are offered only for files staged
 * here (T-767); an image pasted as a line of Markdown stays as its author wrote
 * it. An embed that is no picture is never half of one (T-1038).
 */
export function MarkdownEditor({
  onSubmit,
  ...props
}: Omit<MarkdownEditorProps, "plain" | "imagePairOffers" | "isImage">) {
  const [plain] = useState(plainTextEditor);
  return (
    <OrzMarkdownEditor
      {...props}
      onSubmit={
        onSubmit &&
        ((value) => {
          if (!wordUnfinished()) onSubmit(value);
        })
      }
      plain={plain}
      imagePairOffers="staged"
      isImage={isPairedPicture}
    />
  );
}
