import {
  nextSnippetField,
  prevSnippetField,
  snippet,
  snippetKeymap,
} from "@codemirror/autocomplete";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { PROGRAMMATIC_USER_EVENT } from "@orz/ui-codemirror/components/code-editor";
import {
  HEREDOC_INTRO,
  scanBulkEntries,
  scanBulkStop,
} from "../metadata-bulk.ts";

/**
 * Bulk tab highlighting (design: "Bulk 档"): a deliberately tiny stream
 * grammar. A comment line greys out; the `ns` half of the left side gets
 * colour, the key another; values and heredoc bodies stay unstyled, because
 * values are opaque strings and colour there would imply syntax that does
 * not exist.
 *
 * The open heredoc is carried as its end mark rather than a flag: the
 * parser closes on a line spelled exactly like the mark, and a highlighter
 * that closed on any identifier-shaped line would disagree with it about
 * where a body ends.
 */
type BulkState = { heredocMark: string | null };

type EntryLineParts = {
  namespaceFrom: number;
  namespaceTo: number;
  /** Absent until an `=` arrives, since that is what delimits the key. */
  key: { from: number; to: number; valueFrom: number } | null;
};

/**
 * Where `ns`, `key` and the value sit in a line, or null when no namespace
 * is recognisable. The tokenizer resumes part-way through a line at a bare
 * offset, so the whole layout is recomputed on each call rather than
 * carried in the state.
 */
function entryLineParts(line: string): EntryLineParts | null {
  const equals = line.indexOf("=");
  const left = equals === -1 ? line : line.slice(0, equals);
  const slash = left.indexOf("/");
  const namespaceFrom = left.length - left.trimStart().length;
  if (slash <= namespaceFrom) return null;
  const parts = { namespaceFrom, namespaceTo: slash };
  if (equals === -1) return { ...parts, key: null };
  const keyTo = equals - (left.length - left.trimEnd().length);
  if (keyTo <= slash + 1) return { ...parts, key: null };
  return {
    ...parts,
    key: { from: slash + 1, to: keyTo, valueFrom: equals + 1 },
  };
}

const bulkLanguage = StreamLanguage.define<BulkState>({
  name: "metadata-bulk",
  startState: () => ({ heredocMark: null }),
  tokenTable: {
    MetadataNamespace: tags.namespace,
    MetadataKey: tags.labelName,
    MetadataComment: tags.comment,
  },
  token(stream, state) {
    if (state.heredocMark !== null) {
      // Column-exact, like the parser: an indented mark is body text.
      if (stream.sol() && stream.string === state.heredocMark) {
        state.heredocMark = null;
      }
      stream.skipToEnd();
      return null;
    }
    if (stream.sol() && stream.peek() === "#") {
      stream.skipToEnd();
      return "MetadataComment";
    }
    const parts = entryLineParts(stream.string);
    if (parts === null) {
      stream.skipToEnd();
      return null;
    }
    if (stream.pos < parts.namespaceFrom) {
      stream.pos = parts.namespaceFrom;
      return null;
    }
    if (stream.pos === parts.namespaceFrom) {
      stream.pos = parts.namespaceTo;
      return "MetadataNamespace";
    }
    const key = parts.key;
    if (key === null) {
      stream.skipToEnd();
      return null;
    }
    if (stream.pos < key.from) {
      stream.pos = key.from;
      return null;
    }
    if (stream.pos === key.from) {
      stream.pos = key.to;
      return "MetadataKey";
    }
    // The value, unstyled. The intro is measured from the `=` rather than
    // from `stream.pos`, which only ever rests on one of the boundaries
    // above and so always leaves the left side in front of it.
    const intro = HEREDOC_INTRO.exec(stream.string.slice(key.valueFrom).trim());
    if (intro !== null) state.heredocMark = intro[1] as string;
    stream.skipToEnd();
    return null;
  },
});

export const metadataBulkHighlighting = HighlightStyle.define([
  {
    tag: tags.comment,
    color: "var(--orz-muted-foreground)",
    fontStyle: "italic",
  },
  { tag: tags.namespace, color: "var(--orz-primary)", fontWeight: "600" },
  {
    tag: tags.labelName,
    fontFamily: "var(--orz-font-mono)",
    fontWeight: "600",
  },
]);

/**
 * The Bulk editor's language support: stream highlighting plus the snippet
 * key bindings. The bindings ride on `snippetKeymap`, not the plain
 * `keymap`, because the snippet extension installs a `Prec.highest` keymap
 * of its own that would out-shout any ordinary `keymap.of` — tests rely on
 * exactly this: a Tab rebinding done on the wrong facet is silently
 * ignored, and a tab-through case then passes for the wrong reason.
 * This facet takes only its first value. orz's `completionWith` installs
 * its own snippet keys in a separate editor; do not combine both supports
 * in one EditorState without reconciling their bindings.
 */
export const metadataBulkSupport: Extension = [
  bulkLanguage,
  syntaxHighlighting(metadataBulkHighlighting),
  snippetKeymap.of([
    { key: "Tab", run: nextSnippetField },
    { key: "Shift-Tab", run: prevSnippetField },
  ]),
];

/** Insert `${ns}/${key} = ${value}` with `ns` already filled. */
function insertSnippetAt(view: EditorView, template: string, at: number): void {
  snippet(template)(
    {
      state: view.state,
      // Our own programmatic write: annotated so the metadata dialog's
      // provenance judge (docChanged ⇒ reader-edited, unless the
      // transaction is ours) does not count the inserted placeholder as a
      // reader keystroke. Typing inside the snippet fields still arrives
      // as "input" transactions and counts.
      dispatch: (d) =>
        view.dispatch({
          ...d,
          annotations: [Transaction.userEvent.of(PROGRAMMATIC_USER_EVENT)],
        }),
    },
    null,
    at,
    at,
  );
}

/**
 * Count the newlines immediately before `at`, then pad up to `want`. Only
 * the run of newlines ending at `at` counts — a longer run earlier in the
 * text is irrelevant, and a run already longer than `want` is not trimmed;
 * the separator only ever adds.
 *
 * The empty-document guard (`text.length === 0`) is DEFENSIVE: under the
 * line-start rule in `insertKeyInGroup`/`appendNewEntry` it is
 * unreachable — a zero-span heredoc-stop takes the template-with-trailing-
 * separator branch, not this one. Reverting it to the old `at === 0` form
 * turns no test red. It exists so the contract "an empty document needs no
 * separator" lives here and not in every caller.
 */
function separator(text: string, at: number, want: number): string {
  if (text.length === 0) return "";
  let have = 0;
  while (have < want && at - 1 - have >= 0 && text[at - 1 - have] === "\n") {
    have++;
  }
  return "\n".repeat(want - have);
}

/** True when `at` sits at the very start of a line that has content. */
function atLineStart(text: string, at: number): boolean {
  return at === 0 || text[at - 1] === "\n";
}

/**
 * The end of `namespace`'s group: the offset at the end of the last line
 * of the namespace's last complete entry, or null when the namespace has
 * no complete entry. Scanning stops at an unterminated heredoc, so this
 * never lands inside one — and the offset this returns is the end of the
 * *scanned* text when the scan stopped short of `doc.length`, never a
 * position inside the unparsed tail.
 */
function endOfGroup(view: EditorView, namespace: string): number | null {
  const text = view.state.doc.toString();
  const spans = scanBulkEntries(text);
  let endLine: number | null = null;
  for (const span of spans) {
    if (span.namespace === namespace) endLine = span.endLine;
  }
  if (endLine === null) return null;
  return view.state.doc.line(endLine).to;
}

/**
 * The offset just past the text the scanner could vouch for — `text.length`
 * when the scan covered the whole text, the end of the last vouched line
 * when it stopped at an unterminated heredoc. An insertion point is never
 * placed inside the tail the scanner cannot read.
 */
function scanEnd(view: EditorView): number {
  const text = view.state.doc.toString();
  const spans = scanBulkEntries(text);
  if (spans.length === 0) return scanEndWithoutSpans(view, text);
  const last = spans[spans.length - 1] as { endLine: number };
  return view.state.doc.line(last.endLine).to;
}

/**
 * No complete entry anywhere. The scan either walked the whole text
 * (empty, comments-only, invalid rows) and the end is `text.length`, or it
 * stopped at an unterminated heredoc intro line and the end is the
 * boundary *before* that line — the one position that is not inside the
 * body the scanner cannot read.
 */
function scanEndWithoutSpans(view: EditorView, text: string): number {
  if (text.length === 0) return 0;
  const stop = scanBulkStop(text);
  if (stop === null) return text.length;
  return view.state.doc.line(stop.line).from;
}

/**
 * True when the scan's stopping boundary is the *start* of a line the
 * scanner could not read past — the intro line of an unterminated heredoc.
 * The end of a vouched line is never a line start, so this distinguishes
 * "before unread content" from "after vouched content".
 */
function scanStoppedAtLineStart(view: EditorView, at: number): boolean {
  const text = view.state.doc.toString();
  if (text.length === 0) return false;
  if (!atLineStart(text, at)) return false;
  const line = view.state.doc.lineAt(at);
  // `at` must open a non-empty line (the unread intro) and must not also
  // close the previous line — the latter is a vouched line end.
  return (
    line.text.length > 0 &&
    line.from === at &&
    (at === 0 || view.state.doc.line(line.number - 1).to !== at)
  );
}

// Snippet field placeholders, spelled so the linter does not mistake them
// for accidental interpolation inside a template literal.
const KEY_FIELD = `\${key}`;
const VALUE_FIELD = `\${value}`;
const ENTRY_FIELDS = `\${ns}/\${key} = \${value}`;

/**
 * Insert a new-entry snippet at the end of the given namespace's group. The
 * namespace is already written, so the first snippet field the cursor lands
 * on is the key.
 */
export function insertKeyInGroup(view: EditorView, namespace: string): void {
  const text = view.state.doc.toString();
  const found = endOfGroup(view, namespace);
  // A namespace with no complete entry is a new group: at the end of the
  // scanned text, blank-line separated — not glued to a neighbour's value.
  const at = found ?? scanEnd(view);
  const template = `${namespace}/${KEY_FIELD} = ${VALUE_FIELD}`;
  if (found === null && scanStoppedAtLineStart(view, at)) {
    // The scan stopped at the *start* of an unread line (unterminated
    // heredoc is the text's first complete-entry candidate): the new group
    // must sit before that line, so the separation goes after the entry.
    insertSnippetAt(view, `${template}\n\n`, at);
  } else {
    const sep = separator(text, at, found === null ? 2 : 1);
    insertSnippetAt(view, `${sep}${template}`, at);
  }
  view.focus();
}

/**
 * Append a new-entry snippet at the very end of the document, separated by a
 * blank line when anything is there; the first field is the namespace.
 */
export function appendNewEntry(view: EditorView): void {
  const text = view.state.doc.toString();
  const at = scanEnd(view);
  if (scanStoppedAtLineStart(view, at)) {
    // Scan stopped at the start of an unread line (unterminated heredoc):
    // separation goes after the entry, before that line.
    insertSnippetAt(view, `${ENTRY_FIELDS}\n\n`, at);
  } else {
    const sep = separator(text, at, 2);
    insertSnippetAt(view, `${sep}${ENTRY_FIELDS}`, at);
  }
  view.focus();
}

/**
 * Select the value of `namespace/key` and scroll it into view — where
 * Browse's pencil icon lands after switching to Bulk.
 *
 * For a heredoc entry the selection is the body alone, so that what the
 * reader sees selected is the value character for character and typing over
 * it replaces the value rather than the syntax around it. The extent comes
 * from the shared traversal: this offset decides which text a keystroke
 * destroys, and a second heredoc detection drifting from the parser would
 * destroy the wrong text.
 */
export function selectValueOf(
  view: EditorView,
  namespace: string,
  key: string,
): void {
  const text = view.state.doc.toString();
  const span = scanBulkEntries(text).find(
    (candidate) => candidate.namespace === namespace && candidate.key === key,
  );
  if (span === undefined) return;
  const selection =
    span.endLine > span.startLine
      ? {
          anchor: view.state.doc.line(span.startLine + 1).from,
          head: view.state.doc.line(span.endLine - 1).to,
        }
      : plainValueRange(view, span.startLine);
  view.dispatch({ selection, scrollIntoView: true });
  view.focus();
}

/**
 * The value's own offsets on a single-line entry. Read off the `=` and the
 * surrounding space the parser trims, rather than off the width of a
 * rendered `ns/key = ` prefix, which a hand-typed line need not match.
 */
function plainValueRange(
  view: EditorView,
  lineNumber: number,
): { anchor: number; head: number } {
  const line = view.state.doc.line(lineNumber);
  const afterEquals = line.text.indexOf("=") + 1;
  const rest = line.text.slice(afterEquals);
  return {
    anchor: line.from + afterEquals + (rest.length - rest.trimStart().length),
    head: line.to - (rest.length - rest.trimEnd().length),
  };
}
