import type { EditorView } from "@codemirror/view";
import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { LoadFailure } from "@orz/ui/components/load-failure";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@orz/ui/components/tabs";
import { useKeepClear } from "@orz/ui/lib/toast-clearance";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import type { CodeEditorHandle } from "@orz/ui-codemirror/components/code-editor";
import { jsonSupport } from "@orz/ui-codemirror/extensions/json";
import { useQuery } from "@tanstack/react-query";
import type { IssueMetadataWriteEntry } from "@todou/shared";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  conflictsOf,
  groupMetadata,
  issueMetadataQuery,
  isWritten,
  type MetadataConflict,
  useWriteIssueMetadata,
} from "@/api/metadata.ts";
import { useCan } from "@/api/queries.ts";
import { MetadataBrowse } from "@/components/issue/metadata-browse.tsx";
import { MetadataEditorTab } from "@/components/issue/metadata-editor-tab.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import {
  appendNewEntry,
  insertKeyInGroup,
  metadataBulkSupport,
  selectValueOf,
} from "@/lib/editor/metadata-bulk-lang.ts";
import { detailText, toastFailure } from "@/lib/failure-toast.ts";
import { parseBulk, serializeBulk } from "@/lib/metadata-bulk.ts";
import {
  applyWrite,
  conflictLines,
  diffMetadata,
  docRows,
  type ParseError,
  readDocument,
} from "@/lib/metadata-diff.ts";
import { parseJsonDoc, serializeJsonDoc } from "@/lib/metadata-json.ts";

type TabName = "browse" | "bulk" | "json";

type EditSession = {
  /**
   * What the server holds: its values when the session opened, and what the
   * card's own writes have made of them since. Every if_match reads from here.
   */
  snapshot: Map<string, string>;
  /** The draft carried across tab switches; panels render their text from it. */
  doc: Map<string, string>;
  /**
   * Provenance for the whole session, not one panel: once the reader has
   * changed the document anywhere in the session, the gate may hold their
   * unparseable text and Browse may refuse the draft. Lives here because
   * panels remount on every switch — a per-panel flag would forget an
   * edit the moment the draft moved to the other tab.
   */
  edited: boolean;
};

/** A write the server refused, less the keys sent again since. */
type Refused = {
  entries: IssueMetadataWriteEntry[];
  /** What it holds instead, when that is why; null for any other failure. */
  conflicts: MetadataConflict[] | null;
  detail: string;
};

/** What is left to say of `refused` once `sent` is on its way. */
const without = (
  refused: Refused[],
  sent: IssueMetadataWriteEntry[],
): Refused[] =>
  refused
    .map(({ entries, conflicts, detail }) => ({
      entries: entries.filter((entry) => !isWritten(entry, sent)),
      conflicts: conflicts?.filter((c) => !isWritten(c, sent)) ?? null,
      detail,
    }))
    .filter(({ entries, conflicts }) => (conflicts ?? entries).length > 0);

/**
 * The session-bearing props both panel wrappers forward; the wrappers pin
 * only the tab's syntax.
 */
type PanelProps = ComponentProps<typeof MetadataEditorTab>;

const PARSERS = { bulk: parseBulk, json: parseJsonDoc } as const;

const BULK_HELP =
  "One ns/key = value per line · # comments · heredoc <<MARK for multiline";
const JSON_HELP = "Formatted JSON: one object per namespace, string values.";

/**
 * The whole metadata surface for one card: Browse to read, Bulk and JSON to
 * edit. The three panels are radix Tabs — the non-active panel is not
 * mounted. What changed from "a switch drops the draft": the edit session
 * (snapshot + one parsed document) lives here in the shell, so Bulk and
 * JSON are two spellings of one draft, and a switch re-renders the document
 * in the target tab's syntax instead of destroying it.
 */
export function MetadataDialog({
  slug,
  issueNumber,
  readOnly = false,
  open,
  onOpenChange,
  restoreFocusTo,
}: {
  slug: string;
  issueNumber: number;
  /** Browse only, whatever the reader's role: a trashed card's. */
  readOnly?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocusTo?: () => HTMLElement | null;
}) {
  const metadata = useQuery(issueMetadataQuery(slug, issueNumber));
  const canWrite = useCan(slug, "metadata.write") && !readOnly;
  const write = useWriteIssueMetadata();
  const restore = useWriteIssueMetadata({
    // An Undo writes back the one key it deleted.
    onError: (error, { entries: [{ namespace, key }] }) =>
      toastFailure(`Couldn't restore ${namespace}/${key}`, error),
  });
  const entries = metadata.data?.entries ?? [];
  const groups = groupMetadata(entries);
  const [tab, setTab] = useState<TabName>("browse");
  // All of it: each tab has buttons of its own, at its end or among its rows,
  // and none of them stands in a `DialogFooter`, which the toasts know of.
  const [dialog, setDialog] = useState<HTMLElement | null>(null);
  useKeepClear(dialog);
  /** One draft, two spellings: open on leaving Browse, closed on returning. */
  const [session, setSession] = useState<EditSession | null>(null);
  /** Bumped on Discard so the panel remounts and re-reads its initial text. */
  const [sessionSeq, setSessionSeq] = useState(0);
  /** The writes not yet answered, in the order they were made. */
  const [underWay, setUnderWay] = useState<IssueMetadataWriteEntry[][]>([]);
  const [refused, setRefused] = useState<Refused[]>([]);
  /** The tab-switch gate's rejection; cleared by an edit, a switch, or a save. */
  const [gate, setGate] = useState<{
    message: string;
    errors: ParseError[];
  } | null>(null);
  const bulkView = useRef<EditorView | null>(null);
  const pendingJump = useRef<((view: EditorView) => void) | null>(null);
  const editorRef = useRef<CodeEditorHandle | null>(null);
  // useDirtySource's effect deps are empty — its closure froze at the first
  // render — so the session and the active tab are read through refs kept
  // in step on every render.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // The guard must follow the session, not the panel: once the draft rides
  // a tab switch, the target editor's own baseline IS the draft, and a
  // panel-local check would call that unsaved work clean.
  useDirtySource(() => {
    const s = sessionRef.current;
    const t = tabRef.current;
    if (s === null || t === "browse") return false;
    // Same provenance judge as the gate: editor-internal rewrites (mount
    // normalization) are not unsaved work, so the flag rides the session
    // and ORs in the current panel's userChanged().
    const edited = s.edited || (editorRef.current?.userChanged() ?? false);
    if (!edited) return false;
    const read = readDocument(editorRef.current?.getValue() ?? "", PARSERS[t]);
    return !read.ok || diffMetadata(s.snapshot, read.doc).length > 0;
  });

  // An answer outlives the dialog it was asked from, and the card's page.
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  const onServer = new Map(
    entries.map((e) => [`${e.namespace}/${e.key}`, e.value]),
  );
  /** What the server will hold once every write under way has landed. */
  const expected = underWay.reduce(applyWrite, onServer);

  const reset = () => {
    setRefused([]);
    setGate(null);
    setSession(null);
    setTab("browse");
  };

  /**
   * Every write leaves here — panel saves, Browse deletes, the 409 retry —
   * and is answered for itself: several can be under way at once, and the
   * tab or the dialog they were made in can be gone by then.
   */
  const send = (
    sent: IssueMetadataWriteEntry[],
    announce: () => void = () =>
      toast.success(
        `Saved ${sent.length} ${sent.length === 1 ? "entry" : "entries"}`,
      ),
  ) => {
    setRefused((all) => without(all, sent));
    setUnderWay((all) => [...all, sent]);
    const answered = () => setUnderWay((all) => all.filter((w) => w !== sent));
    write.mutateAsync({ slug, issueNumber, entries: sent }).then(
      () => {
        answered();
        // The next save has to expect the values this one just put there.
        setSession((s) =>
          s === null ? s : { ...s, snapshot: applyWrite(s.snapshot, sent) },
        );
        setGate(null);
        announce();
      },
      (error) => {
        answered();
        if (!shown.current) {
          toastFailure("Couldn't save the metadata", error);
          return;
        }
        setRefused((all) => [
          ...without(all, sent),
          {
            entries: sent,
            conflicts: conflictsOf(error),
            detail: detailText(error),
          },
        ]);
      },
    );
  };

  /** Re-send what was refused, expecting what the server says is there now. */
  const writeOver = () => {
    for (const { entries: again, conflicts } of refused) {
      if (conflicts === null) continue;
      send(
        again.map((entry) => {
          const now = conflicts.find((c) => isWritten(c, [entry]));
          return now === undefined
            ? entry
            : { ...entry, if_match: now.current };
        }),
      );
    }
  };

  /** The delete of one key; none for a key whose delete is under way. */
  const removalOf = (namespace: string, key: string) => {
    const value = expected.get(`${namespace}/${key}`);
    return value === undefined
      ? []
      : [{ namespace, key, value: null, if_match: value }];
  };

  /** Run a bulk-delete of every key in one namespace, after Browse's confirm. */
  const deleteNamespace = (namespace: string) => {
    const removals = entries
      .filter((entry) => entry.namespace === namespace)
      .flatMap((entry) => removalOf(namespace, entry.key));
    if (removals.length > 0) send(removals);
  };

  const deleteKey = (namespace: string, key: string) => {
    const [removal] = removalOf(namespace, key);
    if (removal === undefined) return;
    send([removal], () =>
      toast(`${namespace}/${key} deleted`, {
        action: {
          label: "Undo",
          onClick: () =>
            restore.mutate({
              slug,
              issueNumber,
              // Expects the key still gone: a value someone wrote since
              // is theirs, and Undo must not write over it.
              entries: [
                { namespace, key, value: removal.if_match, if_match: null },
              ],
            }),
        },
      }),
    );
  };

  /**
   * A keystroke after a gate rejection means the reader is acting on it;
   * the ref keeps this from re-rendering on every keystroke when no gate
   * stands.
   */
  const gateRef = useRef(gate);
  gateRef.current = gate;
  const clearGate = () => {
    if (gateRef.current !== null) setGate(null);
  };
  /**
   * The tab-switch gate. The gate holds a reader who changed the text into
   * something that cannot parse, and holds a dirty document away from
   * Browse; a document the reader never touched is always allowed to
   * leave — refusing to render it is not worth trapping someone in a tab
   * they cannot leave.
   *
   * "Changed" is provenance, not byte-equality against what the shell
   * rendered: CodeMirror rewrites its own text (line-ending normalization
   * at mount) and each tab spells the document differently, so a
   * screen-vs-rendered comparison flags work the reader never did. The
   * judge lives on the session: at every gate evaluation the current
   * panel's userChanged() is OR-ed in, so an edit stays remembered across
   * any number of switches — a per-panel flag would forget the draft the
   * moment it moved tabs.
   */
  const onValueChange = (value: string) => {
    const next = value as TabName;
    if (session !== null && tab !== "browse") {
      const read = readDocument(
        editorRef.current?.getValue() ?? "",
        PARSERS[tab],
      );
      const edited =
        session.edited || (editorRef.current?.userChanged() ?? false);
      if (!read.ok && edited) {
        // The reader changed the text into a state that cannot parse: hold
        // them here with the reasons. Unedited unparseable text — e.g. a
        // server-stored value that renders as an unterminated heredoc —
        // gets no such gate: the escape below keeps the switch alive,
        // exactly as a pre-gate switch behaved.
        setGate({
          message: "Cannot switch tabs while the document has errors.",
          errors: read.errors,
        });
        return;
      }
      if (read.ok) {
        if (next === "browse") {
          // The Browse lock is also conditional on provenance: a document
          // the reader never edited cannot hold unsaved work, even when an
          // editor-internal rewrite (CRLF normalization) makes the parsed
          // doc differ from the literal snapshot — without this, Discard
          // could not rescue it either.
          if (edited && diffMetadata(session.snapshot, read.doc).length > 0) {
            setGate({
              message:
                "Browse cannot show unsaved edits — save or discard them first.",
              errors: [],
            });
            return;
          }
          setSession(null);
        } else {
          setSession({ ...session, doc: read.doc, edited });
        }
      } else if (!edited) {
        // Unparseable but untouched: the switch is a re-render escape. The
        // draft is the snapshot — there is nothing else to carry — and the
        // session stays open in case the reader comes back to edit.
        setSession({ ...session, doc: session.snapshot });
      }
    } else if (next !== "browse") {
      openSession();
    }
    setGate(null);
    setRefused([]);
    setTab(next);
  };

  /**
   * The text shows a write under way as done, and the snapshot follows once
   * it is: should it be refused, the text still differs, and Save sends it.
   */
  const openSession = () =>
    setSession({ snapshot: onServer, doc: expected, edited: false });

  /** Drop the draft and reopen the session from what the server has now. */
  const onDiscard = () => {
    openSession();
    setSessionSeq((n) => n + 1);
    setGate(null);
    setRefused([]);
  };

  /** A document is saved whole, and answers for whatever failed before it. */
  const onSave = (diff: IssueMetadataWriteEntry[]) => {
    setRefused([]);
    send(diff);
  };

  const jumpToBulk = (jump: (view: EditorView) => void) => {
    setRefused([]);
    openSession();
    setTab("bulk");
    pendingJump.current = jump;
    // A view may already be live (the tab was open before this click);
    // the deferred flush below runs the jump against whatever view
    // survives this render.
    schedulePendingJumpFlush();
  };

  /**
   * Run the pending jump against the view that is mounted *after* React
   * has finished mounting and discarding views (StrictMode double-mount,
   * Suspense fallbacks, fast refresh). Two invariants make this safe:
   *
   * - `bulkView.current` is always the newest view — `onView(null)` on a
   *   destroyed instance clears it, and every mount overwrites it.
   * - an animation frame fires only after React's synchronous effect
   *   phase, so by flush time the surviving view owns `bulkView.current`.
   *
   * The jump runs against `bulkView.current`, never against the instance
   * a particular mount happened to hold, so a discarded view cannot take
   * the jump with it.
   */
  const flushPendingJump = () => {
    const view = bulkView.current;
    const jump = pendingJump.current;
    if (view === null || jump === null) return;
    pendingJump.current = null;
    jump(view);
  };

  const schedulePendingJumpFlush = () => {
    requestAnimationFrame(flushPendingJump);
  };

  const onBulkView = (view: EditorView | null) => {
    bulkView.current = view;
    if (view !== null && pendingJump.current !== null) {
      schedulePendingJumpFlush();
    }
  };

  const nsCount = groups.length;
  const keyCount = entries.length;
  // A failed read establishes nothing: the counts are numbers the query
  // never produced, and the empty-card sentence is a claim it never made.
  // Same query as the sidebar, so one Retry turns both faces back over.
  const failed = metadata.isError && entries.length === 0;
  // Worded against the entries as they are read now, which is where the name
  // of whoever made the other write comes from.
  const conflictNotice = refused.flatMap((write) =>
    write.conflicts === null
      ? []
      : conflictLines(write.entries, write.conflicts, entries),
  );
  const failures = new Set(
    refused.filter((w) => w.conflicts === null).map((w) => w.detail),
  );
  const failure = [...failures].map((detail) => (
    <ActionFailure
      key={detail}
      message="Couldn't save the metadata."
      detail={detail}
    />
  ));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent
        ref={setDialog}
        className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const trigger = restoreFocusTo?.() ?? null;
          // Null once the surface that opened this is itself gone. Radix then
          // preventDefaults and focuses a DialogTrigger these plain buttons
          // never had, leaving focus on body — with nothing left on screen to
          // hand it to, there is no landing to prefer over that (T-430).
          if (trigger === null) return;
          event.preventDefault();
          // Now, not a frame later: the page is hidden from a screen reader
          // until the dialog has gone, and orz shows it again at what takes
          // the focus in here (UI-685).
          // Bare focus can scroll the trigger into view via html scroll-padding (T-388).
          trigger.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>Metadata</DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-between">
          <Tabs value={tab} onValueChange={onValueChange} className="w-full">
            <div className="todou-metadata-dialog-head flex items-center justify-between">
              <TabsList>
                <TabsTrigger value="browse">Browse</TabsTrigger>
                <TabsTrigger value="bulk">Bulk</TabsTrigger>
                <TabsTrigger value="json">JSON</TabsTrigger>
              </TabsList>
              {failed ? null : (
                <span
                  className="todou-metadata-dialog-count"
                  data-testid="metadata-counts"
                >
                  {nsCount} {nsCount === 1 ? "namespace" : "namespaces"} ·{" "}
                  {keyCount} {keyCount === 1 ? "key" : "keys"}
                </span>
              )}
            </div>

            {conflictNotice.length > 0 && (
              <div
                className="todou-metadata-diff mt-2"
                data-testid="metadata-conflict"
              >
                <p>Someone changed these while you were editing:</p>
                <ul className="todou-metadata-diff-lines">
                  {conflictNotice.map((line) => (
                    <li key={`${line.namespace}/${line.key}`}>
                      {line.namespace}/{line.key} {line.text}
                      {line.by !== null && ` (by ${line.by})`}
                    </li>
                  ))}
                </ul>
                {/* Never retried automatically: whether the edit still means
                    what it meant is the reader's call, and only they can
                    make it. */}
                <Button size="sm" variant="outline" onClick={writeOver}>
                  Write over the new value
                </Button>
              </div>
            )}

            <TabsContent value="browse" className="mt-3">
              <MetadataBrowse
                groups={groups}
                canWrite={canWrite}
                failure={
                  failed ? (
                    <LoadFailure
                      message="Couldn't load metadata."
                      detail={metadata.error.message}
                      onRetry={() => metadata.refetch()}
                      retrying={metadata.isFetching}
                    />
                  ) : undefined
                }
                onAddKey={(namespace) =>
                  jumpToBulk((view) => insertKeyInGroup(view, namespace))
                }
                onDeleteNamespace={deleteNamespace}
                onEditValue={(namespace, key) =>
                  jumpToBulk((view) => selectValueOf(view, namespace, key))
                }
                onDeleteKey={deleteKey}
                onAdd={() => jumpToBulk(appendNewEntry)}
              />
            </TabsContent>

            {session !== null && (
              <>
                <TabsContent value="bulk" className="mt-3">
                  <BulkPanel
                    canWrite={canWrite}
                    writing={underWay.length > 0}
                    failure={failure}
                    key={`bulk-${sessionSeq}`}
                    initialText={serializeBulk(docRows(session.doc))}
                    snapshot={session.snapshot}
                    editorRef={editorRef}
                    gate={gate}
                    onDirty={clearGate}
                    onDiscard={onDiscard}
                    onView={onBulkView}
                    onSave={onSave}
                  />
                </TabsContent>

                <TabsContent value="json" className="mt-3">
                  <JsonPanel
                    canWrite={canWrite}
                    writing={underWay.length > 0}
                    failure={failure}
                    key={`json-${sessionSeq}`}
                    initialText={serializeJsonDoc(docRows(session.doc))}
                    snapshot={session.snapshot}
                    editorRef={editorRef}
                    onDirty={clearGate}
                    gate={gate}
                    onDiscard={onDiscard}
                    onSave={onSave}
                  />
                </TabsContent>
              </>
            )}
          </Tabs>
        </div>

        {tab === "browse" && failure}
      </DialogContent>
    </Dialog>
  );
}

/** The wrappers pin the tab's syntax and derive readOnly from canWrite. */

function BulkPanel(
  props: Omit<
    PanelProps,
    "language" | "parse" | "helpText" | "placeholder" | "readOnly"
  >,
) {
  return (
    <MetadataEditorTab
      {...props}
      readOnly={!props.canWrite}
      language={metadataBulkSupport}
      parse={parseBulk}
      helpText={BULK_HELP}
      placeholder="namespace/key = value"
    />
  );
}

function JsonPanel(
  props: Omit<
    PanelProps,
    "language" | "parse" | "helpText" | "placeholder" | "readOnly"
  >,
) {
  return (
    <MetadataEditorTab
      {...props}
      readOnly={!props.canWrite}
      language={jsonSupport}
      parse={parseJsonDoc}
      helpText={JSON_HELP}
      placeholder={'{"namespace": {"key": "value"}}'}
    />
  );
}
