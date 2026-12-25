import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Button } from "@orz/ui/components/button";
import { FieldError } from "@orz/ui/components/field";
import { InlineCode } from "@orz/ui/components/inline-code";
import {
  CodeEditor,
  type CodeEditorHandle,
} from "@orz/ui-codemirror/components/code-editor";
import type { IssueMetadataWriteEntry } from "@todou/shared";
import { type RefObject, useState } from "react";
import {
  conflictsOf,
  type MetadataConflict,
  type MetadataWriteVars,
  useWriteIssueMetadata,
} from "@/api/metadata.ts";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { codeSpans } from "@/lib/code-spans.ts";
import {
  diffMetadata,
  METADATA_ENTRIES_PER_WRITE,
  type ParseError,
  precheck,
} from "@/lib/metadata-diff.ts";

/** A parse error's message, with the code it quotes set as code. */
function ErrorMessage({ message }: { message: string }) {
  return codeSpans(message).map((part, at) =>
    part.code ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string
      <InlineCode key={at}>{part.text}</InlineCode>
    ) : (
      part.text
    ),
  );
}

/** What a 409 hands up to the shell: the refused write and the server's report. */
export type WriteConflict = {
  refused: IssueMetadataWriteEntry[];
  conflicts: MetadataConflict[];
};

/**
 * One editable tab of the metadata dialog (Bulk or JSON). The panel is
 * generic — the tab supplies how to turn text back into entries (`parse`)
 * and the editor's language — because both tabs share the whole save
 * pipeline: parse, precheck, diff against the snapshot, write.
 *
 * The draft and the snapshot no longer live here: the shell owns the edit
 * session (one document, two spellings) and hands down the text to open
 * with plus the snapshot the saves must be issued against. The panel only
 * holds the text between keystrokes, via the editor handle the shell gave
 * back.
 *
 * Errors split in two: a 409 goes to `onConflict` so the shell can pair the
 * refused entries with the server's report and offer the retry; everything
 * else (network, 500) renders right here, next to the Save the reader
 * pressed.
 */
export function MetadataEditorTab({
  slug,
  issueNumber,
  canWrite,
  readOnly,
  language,
  parse,
  helpText,
  placeholder,
  initialText,
  snapshot,
  editorRef,
  gate,
  onDirty,
  onDiscard,
  onView,
  onSaved,
  onConflict,
}: {
  slug: string;
  issueNumber: number;
  canWrite: boolean;
  readOnly: boolean;
  language: Extension;
  parse: (
    text: string,
  ) =>
    | { ok: true; entries: Map<string, string> }
    | { ok: false; errors: ParseError[] };
  helpText: string;
  placeholder?: string;
  /** The document as rendered for this tab — read once, at mount. */
  initialText: string;
  /** The session snapshot saves are issued against; owned by the shell. */
  snapshot: Map<string, string>;
  /** The shell reads the current text through this handle (gate, guard). */
  editorRef: RefObject<CodeEditorHandle | null>;
  /** The tab-switch gate's rejection, rendered above the panel's own errors. */
  gate: { message: string; errors: ParseError[] } | null;
  /** A keystroke landed; the shell clears a stale gate rejection. */
  onDirty: () => void;
  /** Drop the draft and reopen the session from the server's current values. */
  onDiscard: () => void;
  /** The mounted EditorView, once it exists; null after unmount. */
  onView?: (view: EditorView | null) => void;
  onSaved?: (written: IssueMetadataWriteEntry[]) => void;
  /** A 409 arrived: the shell renders the conflict notice from it. */
  onConflict?: (payload: WriteConflict) => void;
}) {
  const [errors, setErrors] = useState<ParseError[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const write = useWriteIssueMetadata();

  const doSave = () => {
    const current = editorRef.current?.getValue() ?? initialText;
    const parsed = parse(current);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    const limitErrors = precheck(parsed.entries);
    if (limitErrors.length > 0) {
      setErrors(limitErrors);
      return;
    }
    const diff = diffMetadata(snapshot, parsed.entries);
    if (diff.length > METADATA_ENTRIES_PER_WRITE) {
      setErrors([
        {
          line: 0,
          message: `this would write ${diff.length} entries — one write carries at most ${METADATA_ENTRIES_PER_WRITE}`,
        },
      ]);
      return;
    }
    setErrors([]);
    setSaveError(null);
    write.mutate(
      { slug, issueNumber, entries: diff } satisfies MetadataWriteVars,
      {
        onSuccess: () => {
          onSaved?.(diff);
        },
        onError: (error) => {
          // A 409 is fully explained by the shell's conflict notice, and
          // the retry is the shell's to run — reporting it here too would
          // duplicate the message and survive the retry, since the retry
          // goes through the shell's mutation, which cannot clear this
          // panel's error. Everything else (network, 500) shows here,
          // next to the Save the reader pressed.
          const conflicts = conflictsOf(error);
          if (conflicts !== null && onConflict !== undefined) {
            onConflict({ refused: diff, conflicts });
            return;
          }
          setSaveError((error as Error).message);
        },
      },
    );
  };

  return (
    <div
      className="todou-metadata-editor-tab"
      data-testid="metadata-editor-tab"
    >
      {gate !== null && (
        <div className="todou-metadata-editor-tab-errors">
          <FieldError>{gate.message}</FieldError>
          {gate.errors.map((error) => (
            <FieldError key={`${error.line}:${error.message}`}>
              {error.line > 0 ? `line ${error.line}: ` : ""}
              <ErrorMessage message={error.message} />
            </FieldError>
          ))}
        </div>
      )}
      {errors.length > 0 && (
        <div className="todou-metadata-editor-tab-errors">
          {errors.map((error) => (
            <FieldError key={`${error.line}:${error.message}`}>
              {error.line > 0 ? `line ${error.line}: ` : ""}
              <ErrorMessage message={error.message} />
            </FieldError>
          ))}
        </div>
      )}
      {saveError !== null && write.isError && (
        <ActionFailure
          message="Couldn't save the metadata."
          detail={saveError}
        />
      )}
      <CodeEditor
        ref={editorRef}
        initialValue={initialText}
        placeholder={placeholder}
        readOnly={readOnly}
        onView={onView}
        onChange={() => {
          onDirty();
        }}
        language={language}
        extensions={EMPTY_EXTENSIONS}
        className="todou-metadata-editor-tab-field max-h-[50vh]"
      />
      <div className="todou-metadata-editor-tab-foot flex items-center justify-between">
        <p className="todou-metadata-editor-tab-help">{helpText}</p>
        {canWrite && (
          <span className="todou-metadata-editor-tab-buttons flex">
            <Button size="sm" variant="outline" onClick={onDiscard}>
              Discard
            </Button>
            <Button size="sm" onClick={doSave} disabled={write.isPending}>
              Save
            </Button>
          </span>
        )}
      </div>
    </div>
  );
}

/** Stable identity, so CodeEditor's extensions effect does not churn per render. */
const EMPTY_EXTENSIONS: Extension[] = [];
