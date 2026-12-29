import type { EditorView } from "@codemirror/view";
import { summarizeCommands } from "@orz/query";
import { Button } from "@orz/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import {
  SplitButton,
  SplitButtonAction,
  SplitButtonMenu,
} from "@orz/ui/components/split-button";
import { useKeepClear } from "@orz/ui/lib/toast-clearance";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { EditorShortcutsHelp } from "@orz/ui-codemirror/components/editor-shortcuts-help";
import { revealBrokenCommands } from "@orz/ui-codemirror/extensions/slash-commands";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  CommandInput,
  CommandSubmitResult,
  CommentKind,
  Macro,
  Me,
  MemberRole,
  TimelineComment,
  TimelineItem,
  Watcher,
} from "@todou/shared";
import {
  COMMENT_HIDE_MAX_IDS,
  can,
  MACRO_NAME_MAX,
  TodouError,
} from "@todou/shared";
import { clsx } from "clsx";
import { MessageSquarePlusIcon, SendIcon, ZapIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { issueQuery } from "@/api/issues.ts";
import { macrosQuery, projectMacrosQuery } from "@/api/macros.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  statusesQuery,
} from "@/api/queries.ts";
import { useRefSpelling } from "@/api/references.ts";
import { specQuery, viewerApprovedCurrentRound } from "@/api/spec.ts";
import { allCommentsQuery, newestComment } from "@/api/timeline.ts";
import {
  StagedFileTray,
  StagedFileUploadButton,
  useStagedFiles,
} from "@/components/issue/staged-files.tsx";
import { MacroDialog } from "@/components/macros/macro-dialog.tsx";
import { MacroMenuItems } from "@/components/macros/macro-menu-items.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import {
  type BrokenCommand,
  CommandErrors,
  useCommandVerdict,
} from "@/components/shared/command-errors.tsx";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { WatcherStack } from "@/components/shared/watcher-stack.tsx";
import {
  ComposerWatchersLine,
  openerLabel,
} from "@/components/timeline/composer-watchers.tsx";
import { useQuoteSink } from "@/components/timeline/quote-reply.tsx";
import { UnsentRow } from "@/components/timeline/unsent-row.tsx";
import { commentDraftKey, readDraft, unsentCommentKey } from "@/lib/drafts.ts";
import { mentionCompletionSource } from "@/lib/editor/mention-completion.ts";
import {
  editorCompletion,
  refCompletionSource,
} from "@/lib/editor/ref-completion.ts";
import {
  commandCompletion,
  commandMarks,
} from "@/lib/editor/slash-commands.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { keepsFiles } from "@/lib/kept-files.ts";
import { plainTextEditor } from "@/lib/plain-text-editor.ts";
import { plural } from "@/lib/plural.ts";
import { blockquote } from "@/lib/quote-markdown.ts";
import {
  buildCommandRegistry,
  type CommandSet,
  carriesRefused,
  type DraftCommand,
  type HideAllDraft,
  hidePreview,
  hideSelectionFor,
  nothingToHide,
  parseDraft,
  type SpecCommandState,
  unknownCommandLines,
} from "@/lib/slash-commands.ts";
import { useSpecReviewDrafts } from "@/lib/spec-drafts.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";
import {
  dropUnsent,
  isLoose,
  keepUnsent,
  landUnsent,
  type Refusal,
  refuseUnsent,
  restoreUnsent,
  type Sent,
  sendUnsent,
  settleUnsent,
  takeReturned,
  type UnsentCard,
  type UnsentComment,
  unsentCard,
  unsentOn,
  useUnsent,
} from "@/lib/unsent-comments.ts";
import { useKeptDraft } from "@/lib/use-kept-draft.ts";
import { useKeptFiles, withoutStagedTokens } from "@/lib/use-kept-files.ts";
import { refusalWords, useRefusedSave } from "@/lib/use-refused-save.tsx";

export type PendingComment = { key: number; comment: TimelineComment };

/**
 * The card a submission was aimed at, decided when the reader pressed the
 * button. Both the request and the settle-time invalidation read it from the
 * mutation's variables: `Mutation.execute` hands them to `fn` unchanged, so
 * they survive the option swap a route-param change performs on a mutation
 * that is still pending.
 */
export type Target = {
  slug: string;
  issueNumber: number;
  /** What its unsent comments are kept under. */
  issueId?: number;
};

/** How far back to look for a comment that may have got through. */
const LANDED_LIMIT = 50;

/** A body without the links the server made of its references as it saved it. */
const bare = (body: string) =>
  body.replace(/\[([^\]\n]*)\]\(\/[^)\s]*\)/g, "$1").trim();

/**
 * Whether the card has a comment that no answer came back for. Where it cannot
 * be asked, no: a comment sent twice can be deleted, and one lost cannot.
 */
async function onCard(
  { slug, issueNumber }: Target,
  meId: number,
  { body, kind, after }: Sent,
): Promise<boolean> {
  if (after === null) return false;
  try {
    const { items } = await api.getTimeline(slug, issueNumber, {
      types: "comment",
      last: true,
      limit: LANDED_LIMIT,
    });
    return items.some(
      (item) =>
        item.type === "comment" &&
        item.id > after &&
        item.author.id === meId &&
        item.kind === kind &&
        bare(item.body) === bare(body),
    );
  } catch {
    return false;
  }
}

/**
 * Optimistic composer: the draft appears immediately as a "sending…" item;
 * on success the timeline refetches forward and the pending item drops out.
 * One that did not get there goes back to the box (`Composer`).
 */
export function useCommentComposer(
  slug: string,
  issueNumber: number,
  me: Me,
  issueId?: number,
) {
  // Submissions so far, each one a landing on the end of the timeline (T-917).
  // A count rather than the pending list: the slash-command path adds nothing
  // to that list.
  const [sent, setSent] = useState(0);
  const queryClient = useQueryClient();

  // Read by the card, so nothing of card 7's is ever on card 8 (T-317): this
  // hook is the page's, above the keyed `Composer`, and keeps running across
  // the jump.
  const card = unsentCard(slug, issueNumber, issueId);
  const { sending, unsure } = useUnsent(card);
  const pending = useMemo(
    () =>
      sending.map(
        ({ row, sent }): PendingComment => ({
          key: row,
          comment: {
            type: "comment",
            id: -row,
            author: me,
            body: sent.body,
            kind: sent.kind,
            component: null,
            created_at: sent.at,
            edited_at: null,
            resolved_at: null,
            hidden_at: null,
            agent_context: null,
          },
        }),
      ),
    [sending, me],
  );

  const here = useRef<UnsentCard | null>(null);
  useEffect(() => {
    here.current = card;
    return () => {
      here.current = null;
    };
  }, [card]);

  // Closing the page cuts a request short. Leaving it for another of the app's
  // does not, and takes nothing the browser keeps.
  useDirtySource(
    () => sending.length > 0 || isLoose(card),
    () => !isLoose(card),
  );

  useEffect(() => {
    if (unsure === "") return;
    const target = { slug, issueNumber };
    settleUnsent(card, (sent) => onCard(target, me.id, sent));
  }, [unsure, card, slug, issueNumber, me.id]);

  const landed = async (vars: Target & { card: UnsentCard; id: string }) => {
    await queryClient.invalidateQueries({
      queryKey: ["timeline", vars.slug, vars.issueNumber],
    });
    landUnsent(vars.card, vars.id);
  };
  const mutation = useMutation({
    mutationFn: ({
      slug,
      issueNumber,
      sent,
    }: Target & { card: UnsentCard; id: string; sent: Sent }) =>
      sent.kind === "action"
        ? api.createAction(slug, issueNumber, sent.body)
        : api.createComment(slug, issueNumber, sent.body),
    onSuccess: (_created, vars) => landed(vars),
    onError: async (error, vars) => {
      // No answer is not a no: the line can go down with the comment through.
      // Nor does this get to the end on a page that is going away, and the
      // next one finds out.
      const answered = error instanceof TodouError && error.status < 500;
      if (!answered && (await onCard(vars, me.id, vars.sent))) {
        await landed(vars);
        return;
      }
      const message = `Couldn't send the ${vars.sent.kind}` as const;
      const detail = refusalWords(error);
      refuseUnsent(vars.card, vars.id, { message, detail });
      if (here.current !== vars.card) toastFailure(message, detail);
    },
  });

  function send(body: string, target: Target, kind: CommentKind = "comment") {
    // Not this hook's card, which an upload can outlive.
    const card = unsentCard(target.slug, target.issueNumber, target.issueId);
    const sent = {
      body,
      kind,
      at: new Date().toISOString(),
      after: newestComment(queryClient, target.slug, target.issueNumber),
    };
    const text = kind === "action" ? `/me ${body}` : body;
    const id = sendUnsent(card, text, sent);
    setSent((n) => n + 1);
    mutation.mutate({ ...target, card, id, sent });
  }

  /**
   * The slash-command path (T-161). No optimistic item: the submission also
   * changes fields, and a card that showed a comment while its `/close` was
   * still in flight would be showing a state the server may yet refuse. It
   * rejects on failure so the composer can keep the draft.
   */
  const commands = useMutation({
    mutationFn: (
      vars: Target & {
        body: string;
        commands: CommandInput[];
        kind: CommentKind;
      },
    ) =>
      api.submitCommands(vars.slug, vars.issueNumber, {
        body: vars.body,
        commands: vars.commands,
        // Left off for a plain comment, so the request is the one a server
        // predating T-575 already takes.
        ...(vars.kind === "action" ? { kind: vars.kind } : {}),
      }),
    onSuccess: async (_result, vars) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["timeline", vars.slug, vars.issueNumber],
        }),
        queryClient.invalidateQueries({
          queryKey: ["issue", vars.slug, vars.issueNumber],
        }),
        queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] }),
      ]);
    },
  });

  return {
    pending,
    sent,
    send,
    sendWithCommands: (
      body: string,
      input: CommandInput[],
      target: Target,
      kind: CommentKind = "comment",
    ) => {
      setSent((n) => n + 1);
      return commands.mutateAsync({ ...target, body, commands: input, kind });
    },
  };
}

/**
 * What the submit button says: which kind of submission a press makes — a
 * comment, a `/me` action, or only the commands — so a draft that is nothing
 * but commands never looks like it will post a comment, and a blocked one
 * never advertises an action it cannot perform. What the commands do is the
 * line above the button (`commandSummary`), not part of this label: the
 * button neither wraps nor shrinks, and a label that grew with the commands
 * widened the page on a phone (T-880).
 */
export function submitLabel(state: {
  uploading: boolean;
  running: boolean;
  /** Recognized command lines whose target does not exist. */
  broken: number;
  /** Command lines that will run. */
  commands: number;
  /** Whether a comment will be created alongside the commands. */
  withComment: boolean;
  /** Whether that comment is a `/me` action (T-575). */
  action?: boolean;
}): string {
  if (state.uploading) return "Uploading…";
  if (state.running) return "Running…";
  if (state.broken > 0) {
    return `Fix ${state.broken === 1 ? "the command" : `${state.broken} commands`}`;
  }
  if (state.action) return "Post action";
  if (state.commands > 0 && !state.withComment) {
    return state.commands === 1
      ? "Run the command"
      : `Run ${state.commands} commands`;
  }
  return "Comment";
}

/**
 * The line above the submit button, or null when the draft has no commands
 * to describe. Every summary starts with its verb (`move to Done`, `close`),
 * so capitalising the first letter only ever touches that verb.
 */
export function commandSummary(summaries: string[]): string | null {
  if (summaries.length === 0) return null;
  const text = summarizeCommands(summaries);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The registry behind the `/` panel, from the three lists it names and, on
 * a card with a spec, what `/approve` and `/request-changes` judge it by
 * (T-1002). `role` is the reader's, handed in by the page that has it: a read
 * of it here would suspend a box that draws without one.
 */
export function useCommandRegistry(
  slug: string,
  surface: "comment" | "new-issue",
  role: MemberRole | null,
  issueNumber?: number,
): CommandSet | null {
  const statuses = useQuery(statusesQuery(slug));
  const labels = useQuery(labelsQuery(slug));
  const members = useQuery(membersQuery(slug));
  const me = useQuery(meQuery);
  const card = surface === "comment" ? issueNumber : undefined;
  // Read from the cache the card page fills, never fetched from here: the
  // page has the card, and its spec when it has one, already.
  const issue = useQuery({
    ...issueQuery(slug, card ?? 0),
    enabled: false,
  });
  const hasSpec = card !== undefined && issue.data?.spec_version != null;
  const info = useQuery({
    ...specQuery(slug, card ?? 0),
    enabled: hasSpec,
  });
  const staged = useSpecReviewDrafts(slug, card ?? 0).drafts.length;
  const spec = useMemo((): SpecCommandState | null => {
    const issueVersion = issue.data?.spec_version;
    if (!hasSpec || issueVersion == null) return null;
    const read = info.data ?? undefined;
    const version = read?.current_version ?? issueVersion;
    const pushedBy = read?.versions.find((v) => v.number === version)?.author
      .id;
    return {
      version,
      withdrawn:
        (read?.review_status ?? issue.data?.spec_review_status) === "withdrawn",
      pushedByMe: me.data !== undefined && pushedBy === me.data.id,
      approvedThisRound: viewerApprovedCurrentRound(read, me.data?.id, version),
      staged,
    };
  }, [hasSpec, issue.data, info.data, me.data, staged]);
  return useMemo(() => {
    if (statuses.data === undefined) return null;
    return buildCommandRegistry({
      statuses: statuses.data,
      labels: labels.data ?? [],
      members: members.data ?? [],
      me: me.data,
      surface,
      role,
      spec,
    });
  }, [statuses.data, labels.data, members.data, me.data, surface, role, spec]);
}

/**
 * A macro's text after the draft (T-1002), with a blank line between, topped
 * up rather than added blindly, as a quote is: without it the macro's first
 * line would read as the end of the draft's last paragraph.
 */
export function joinMacro(draft: string, body: string): string {
  if (draft.trim() === "") return body;
  const trailing = (/\n*$/.exec(draft)?.[0] ?? "").length;
  return `${draft}${"\n".repeat(Math.max(0, 2 - trailing))}${body}`;
}

/** The first line of a draft that has words in it, as a macro's name. */
function draftName(draft: string): string {
  const line = draft.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.trim().slice(0, MACRO_NAME_MAX);
}

/**
 * Stands in a menu's content to say whether the menu is open: the content is
 * mounted only while it is. `SplitButtonMenu` keeps its menu's state to
 * itself, and the box needs it (see `expanded`).
 */
function OpenSignal({ onChange }: { onChange: (open: boolean) => void }) {
  useEffect(() => {
    onChange(true);
    return () => onChange(false);
  }, [onChange]);
  return null;
}

/** The first `/hide-all` line of a draft; the preview describes that one. */
function firstHideAll(commands: DraftCommand[]): HideAllDraft | undefined {
  return commands.find(
    (command): command is HideAllDraft => command.type === "hide_all",
  );
}

/**
 * Draft commands → what actually goes on the wire: each `/hide-all` becomes
 * the id list it resolved to, and one whose selection came back empty is
 * dropped rather than sent as a request to hide nothing.
 */
export function resolveDraftCommands(
  commands: DraftCommand[],
  items: TimelineItem[],
): CommandInput[] {
  const resolved: CommandInput[] = [];
  for (const command of commands) {
    if (command.type !== "hide_all") {
      resolved.push(command);
      continue;
    }
    const { pick } = hideSelectionFor(items, command);
    for (let at = 0; at < pick.length; at += COMMENT_HIDE_MAX_IDS) {
      resolved.push({
        type: "comments_hide",
        hidden: command.hidden,
        comment_ids: pick.slice(at, at + COMMENT_HIDE_MAX_IDS),
      });
    }
  }
  return resolved;
}

/** What the toast says about the half `unhide` will not give back. */
export function settledToast(result: CommandSubmitResult): string | null {
  const settled = result.hide?.settled ?? null;
  if (settled === null) return null;
  const parts = [
    settled.declined_questions.length === 0
      ? null
      : `declined ${plural(settled.declined_questions.length, "unanswered question")}`,
    settled.resolved_annotations.length === 0
      ? null
      : `resolved ${plural(settled.resolved_annotations.length, "annotation")}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : `Hiding also ${parts.join(" and ")}.`;
}

/** What a press of the submit sends: the box as typed, or a macro after it. */
type SubmitSource = { from: "editor" } | { from: "macro"; macro: Macro };

const ACTION_WITH_FILES =
  "/me cannot carry files — post them in a comment of their own";

/** The folded phone composer's button, which opens the box (T-532). */
const OPENER = "[data-composer-opener]";

/**
 * The folded box's ⚡ (T-1002). Its menu sends a macro without the box
 * unfolding first; unfolding would take the ⚡ away from under its own menu.
 */
const MACROS = "[data-composer-macros]";

/**
 * The watchers line and the list it opens (T-540). Reading who is watching
 * is not starting a comment: unfolding the box under the list would move the
 * list's own anchor while it opens (T-586).
 */
const WATCHERS = "[data-composer-watchers]";

const NO_WATCHERS: readonly Watcher[] = [];

/** A draft with words in it. */
const written = (text: string) => (text.trim() === "" ? null : text);

/**
 * The comment box's draft for one card, kept across a reload (T-800): read
 * once as the box mounts, dropped once the box is empty, which sending makes
 * it.
 *
 * A comment that was sent and did not get there is `held` while the box has
 * it (T-1231): it is then kept under its own key, with why it did not, and the
 * box's one place on the card is left to whatever another tab has in it. With
 * nothing else half written, the box opens on the first of them.
 */
function useCommentDraft(
  issueId: number | undefined,
  card: UnsentCard,
  editor: RefObject<MarkdownEditorHandle | null>,
) {
  const [start] = useState(() => {
    // Its files are looked for once the box is there.
    const whole = (text: string) =>
      keepsFiles() ? text : withoutStagedTokens(text);
    const draft =
      issueId === undefined
        ? null
        : written(whole(readDraft<string>(commentDraftKey(issueId)) ?? ""));
    const held = draft === null ? (unsentOn(card).waiting[0] ?? null) : null;
    return { held, text: draft ?? whole(held?.text ?? "") };
  });
  const [draft, setText] = useState(start.text);
  const [held, setHeld] = useState<UnsentComment | null>(start.held);
  // Until the reader changes something, which answers it.
  const [said, setSaid] = useState(true);

  const key =
    issueId === undefined
      ? null
      : held === null
        ? commentDraftKey(issueId)
        : unsentCommentKey(issueId, held.id);
  const keep = (text: string) =>
    held === null || written(text) === null
      ? written(text)
      : { text, refused: held.refused };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `keep` is these two.
  const value = useMemo(() => keep(draft), [draft, held]);
  const { drop } = useKeptDraft(key, value, () =>
    keep(editor.current?.getValue() ?? draft),
  );

  /** What the box holds, if anything, is its own again: a draft of the card's. */
  function release() {
    if (held === null) return;
    drop();
    dropUnsent(card, held.id);
    setHeld(null);
  }

  return {
    initial: start.text,
    draft,
    setDraft: (text: string) => {
      setText(text);
      if (written(text) === null) release();
    },
    drop,
    release,
    held,
    /** Why what the box holds is not on the card, until it is changed. */
    refused: said ? held?.refused : undefined,
    answer: () => {
      setSaid(false);
      setHeld((was) =>
        was?.refused == null || was.refused.detail === null
          ? was
          : { ...was, refused: { ...was.refused, detail: null } },
      );
    },
    /** The box has just been given `entry`. */
    hold: (entry: UnsentComment) => {
      setHeld(entry);
      setSaid(true);
    },
    /** What the box still has was refused before it left. */
    refuse: (refused: Refusal) => {
      const text = editor.current?.getValue() ?? "";
      if (written(text) === null) return;
      drop();
      if (held !== null) dropUnsent(card, held.id);
      setHeld(keepUnsent(card, text, refused));
      setSaid(true);
    },
  };
}

/**
 * Whether the reader is working in `root` (T-532). Focus arriving anywhere in
 * it engages; leaving disengages only once focus has gone somewhere outside.
 *
 * Four ways focus goes missing without the reader having left:
 * - Safari never focuses a clicked button, so pressing the attach button
 *   blurs the editor to nowhere. A press that started inside holds on. On
 *   iOS the finger is up by then: a tap's mouse events all follow its
 *   pointerup, and the blur comes between its mousedown and mouseup (T-1220).
 * - Switching tab or app blurs the editor too, and hands focus straight back
 *   on return.
 * - Chromium blurs a focused element on its way out of the DOM, as when
 *   Escape closes a popover inside the box. Whatever the popover hands focus
 *   back to has to still be there to take it.
 * - After that Safari click, or a removal nothing hands focus back from,
 *   nothing inside holds focus, so a later press outside will not produce a
 *   blur. The press itself has to disengage.
 *
 * A press outside while focus is still inside is left to the blur that
 * follows: a touch that starts a scroll moves no focus, and the box with the
 * keyboard up must not fold under the reader's caret.
 *
 * Leaving folds only once the press that left has had its click (T-717).
 * Folding moves everything below the box, and that click is aimed where the
 * press landed: a mouse's goes to what holds both ends of the press, and a
 * tap's is hit-tested again after its mousedown has moved focus. A control
 * under the box that acts on click would lose it either way.
 */
function useEngaged(root: RefObject<HTMLElement | null>): boolean {
  const [engaged, setEngaged] = useState(false);

  useEffect(() => {
    const host = root.current;
    if (host === null) return;
    const within = (node: unknown) =>
      node instanceof Node && host.contains(node);
    let pressing = false;
    let held = false;
    let waiting: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // A mouse's pointerup-to-click and a tap's mousedown-to-click each run in
    // one task, so a timeout set from inside either fires after the click.
    const settle = (fold: () => void) => {
      clearTimeout(timer);
      timer = setTimeout(fold, 0);
    };
    const leave = (fold: () => void) => {
      if (held) waiting = fold;
      else settle(fold);
    };

    const down = (event: PointerEvent) => {
      held = true;
      pressing = within(event.target);
      if (!pressing && !within(document.activeElement)) {
        leave(() => setEngaged(false));
      }
    };
    const up = () => {
      held = false;
      pressing = false;
      if (waiting !== null) settle(waiting);
      waiting = null;
    };
    const mouseDown = (event: MouseEvent) => {
      pressing = within(event.target);
    };
    const mouseUp = () => {
      pressing = false;
    };
    const focusIn = (event: FocusEvent) => {
      // The opener is focused by the very press that opens it, and unfolding
      // then would pull it out from under that press before its click
      // arrives. Its click focuses the editor instead. The watchers list
      // leaves a folded box folded and an open one open.
      if (
        event.target instanceof Element &&
        event.target.closest(`${OPENER}, ${WATCHERS}, ${MACROS}`)
      ) {
        return;
      }
      waiting = null;
      clearTimeout(timer);
      setEngaged(true);
    };
    const focusOut = (event: FocusEvent) => {
      if (within(event.relatedTarget)) return;
      if (pressing || !document.hasFocus()) return;
      const left = event.target;
      // A removal blurs mid-commit; by the time this runs the node is gone.
      leave(() => {
        if (left instanceof Node && !left.isConnected) return;
        setEngaged(false);
      });
    };

    const controller = new AbortController();
    const listen = { capture: true, passive: true, signal: controller.signal };
    document.addEventListener("pointerdown", down, listen);
    document.addEventListener("pointerup", up, listen);
    document.addEventListener("pointercancel", up, listen);
    document.addEventListener("mousedown", mouseDown, listen);
    document.addEventListener("mouseup", mouseUp, listen);
    host.addEventListener("focusin", focusIn, { signal: controller.signal });
    host.addEventListener("focusout", focusOut, { signal: controller.signal });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [root]);

  return engaged;
}

export function Composer({
  slug,
  issueNumber,
  issueId,
  viewerRole,
  onSend,
  onSendWithCommands,
  openerHidden = false,
  watchers = NO_WATCHERS,
}: {
  slug: string;
  issueNumber: number;
  /** The card's id, which its draft is kept under; no id, no draft. */
  issueId?: number;
  /** The reader's here, which decides the commands the box runs (T-1092). */
  viewerRole: MemberRole | null;
  onSend: (body: string, target: Target, kind?: CommentKind) => void;
  onSendWithCommands: (
    body: string,
    commands: CommandInput[],
    target: Target,
    kind?: CommentKind,
  ) => Promise<unknown>;
  /**
   * The floating button stands aside: the page is scrolled to where the dock
   * sits in flow, which on a phone is where the folded box is, as ordinary
   * content (T-538, T-585); or an unanswered question is on screen, where
   * the button would cover the options the reader is reaching for (T-800).
   */
  openerHidden?: boolean;
  /** This card's card-level watchers (T-540). */
  watchers?: readonly Watcher[];
}) {
  const editor = useRef<MarkdownEditorHandle>(null);
  const view = useRef<EditorView | null>(null);
  const [uploading, setUploading] = useState(false);
  const [running, setRunning] = useState(false);
  const card = unsentCard(slug, issueNumber, issueId);
  const saved = useCommentDraft(issueId, card, editor);
  const { draft } = saved;
  // Set by a press of the submit button on an empty box; any typing clears it.
  const [emptyPressed, setEmptyPressed] = useState(false);
  const setDraft = (text: string) => {
    saved.setDraft(text);
    setEmptyPressed(false);
  };
  const composing = useRef(false);
  const afterComposing = useRef<(() => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const engaged = useEngaged(root);
  // The dock is an overlay of the page's, which the toasts keep off as it is.
  // This one is over the page with the dock out of sight.
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  useKeepClear(opener);
  const staging = useStagedFiles();
  const files = useKeptFiles(staging, editor, view);
  // Commands on their way: the box holds their only copy until they land. The
  // text of a box at rest is kept, and files not sent yet ask for themselves.
  useDirtySource(() => uploading || running);
  const queryClient = useQueryClient();
  const registry = useCommandRegistry(slug, "comment", viewerRole, issueNumber);
  const spelling = useRefSpelling(slug);
  // Read when the box mounts, as the editor reads it: the keys this button
  // lists are CodeMirror's, which the plain textarea has none of.
  const [plain] = useState(plainTextEditor);
  const me = useQuery(meQuery);

  // What was sent from this card and is not on it. The box has one of them at
  // the most; the others stand above it.
  const { waiting } = useUnsent(card);
  const rows = waiting.filter(({ id }) => id !== saved.held?.id);

  /** Into the box, over what is written in it. */
  function putBack(entry: UnsentComment) {
    const handle = editor.current;
    if (handle === null) return;
    const now = handle.getValue();
    if (now.trim() === "") {
      if (now !== "") handle.setValue("");
      handle.append(entry.text);
      saved.hold(entry);
    } else {
      const lead = `${entry.text}\n\n`;
      if (view.current === null) handle.setValue(`${lead}${now}`);
      else
        view.current.dispatch({
          changes: { from: 0, insert: lead },
          selection: { anchor: entry.text.length },
          scrollIntoView: true,
        });
      dropUnsent(card, entry.id);
    }
    void files.find();
  }

  // One that has just come back goes where it was written, unless the reader
  // has begun on something else there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it reads is read as one comes back.
  useEffect(() => {
    for (const entry of waiting) {
      if (!takeReturned(entry.id)) continue;
      const empty = editor.current?.getValue().trim() === "";
      if (empty && !composing.current) putBack(entry);
    }
  }, [waiting]);

  // The files of what the box opened with. The editor has its text by now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens.
  useEffect(() => {
    void files.find();
  }, []);

  // Sent or thrown away in another tab, where this box has it as it was.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `staging` and `saved` are asked as it happens.
  useEffect(() => {
    if (saved.held === null || issueId === undefined) return;
    const key = unsentCommentKey(issueId, saved.held.id);
    const gone = (event: StorageEvent) => {
      if (event.key !== key || event.newValue !== null) return;
      const was = JSON.parse(event.oldValue ?? "null")?.value?.text;
      if (was !== editor.current?.getValue()) return;
      editor.current?.setValue("");
      staging.clear();
    };
    window.addEventListener("storage", gone);
    return () => window.removeEventListener("storage", gone);
  }, [saved.held, issueId]);

  useQuoteSink((markdown) => {
    const handle = editor.current;
    if (handle === null) return;
    const current = handle.getValue();
    // A blank line on each side, topped up rather than added blindly: without
    // the one above, a quote landing straight after a paragraph reads as a
    // lazy continuation of it, and without the one below whatever the reader
    // types next joins the quote.
    const trailing = (/\n*$/.exec(current)?.[0] ?? "").length;
    const lead = current === "" ? "" : "\n".repeat(Math.max(0, 2 - trailing));
    handle.append(`${lead}${blockquote(markdown)}\n\n`);
    // Radix hands focus back to the menu trigger as it closes, and a
    // synchronous focus here loses to that restore.
    requestAnimationFrame(() => handle.focus());
  });

  // The extensions must keep one identity for the editor's lifetime: the
  // compartment reconfigures on a new one, which would close an open panel.
  // The registry therefore arrives through a ref, not through the closure.
  const registryRef = useRef(registry);
  registryRef.current = registry;
  const extensions = useMemo(
    () => [
      editorCompletion(
        [
          refCompletionSource(slug, queryClient, issueNumber),
          mentionCompletionSource(slug, queryClient),
          commandCompletion(() => registryRef.current),
        ],
        queryClient,
      ),
      commandMarks(() => registryRef.current),
    ],
    [slug, queryClient, issueNumber],
  );

  const parsed = useMemo(
    () => (registry === null ? null : parseDraft(draft, registry)),
    [draft, registry],
  );
  const commands = parsed?.commands ?? [];
  const action = parsed?.action ?? null;
  const hideDraft = firstHideAll(commands);

  // Never `useSuspenseQuery`: the composer is mounted bare in tests with
  // seeded query data, and a suspending query there renders an empty div
  // whose failure reads as "cannot find role" rather than as suspense.
  const allComments = useQuery({
    ...allCommentsQuery(slug, issueNumber),
    enabled: hideDraft !== undefined,
  });
  const preview = useMemo(() => {
    if (hideDraft === undefined || allComments.data === undefined) return null;
    const selection = hideSelectionFor(allComments.data, hideDraft);
    return { selection, ...hidePreview(selection, hideDraft) };
  }, [hideDraft, allComments.data]);

  const broken = [
    ...(parsed?.invalid ?? []),
    ...(action !== null && staging.staged.length > 0
      ? [{ line: `/me ${action}`, reason: ACTION_WITH_FILES }]
      : []),
    // Only once the drain has landed: while it is in flight the line is
    // fine, and disabling the submit for "nothing to hide" would be a
    // verdict on a card nobody has read yet.
    ...(preview !== null && preview.selection.pick.length === 0
      ? [nothingToHide(hideDraft?.hidden !== false)]
      : []),
  ];
  const empty =
    (parsed?.body ?? draft).trim() === "" &&
    staging.staged.length === 0 &&
    commands.length === 0 &&
    action === null;
  // Folding an empty box is what keeps it from taking the screen (T-532); one
  // holding anything stays open, because the draft is the only copy of it.
  //
  // A broken command line counts as content even though `empty` cannot see it:
  // it yields neither a body nor a command, so a draft that is nothing else
  // reads as empty while still rendering its error block. That error block is
  // then the one thing that can outlive the buttons explaining what to do
  // about it — and the next card drops it along with the draft it came from,
  // because `issue-detail.tsx` keys this component by card number (T-317).
  //
  // `opening` is the floating button's press, from the moment it lands until
  // the focus it hands over does: see `open`.
  const [opening, setOpening] = useState(false);
  // The submit's ▾ menu open counts as using the box (T-1002): on a phone the
  // menu is a sheet that takes the focus, and an empty box folding under it
  // would take the ▾, and the menu with it, away.
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const expanded =
    engaged ||
    opening ||
    splitMenuOpen ||
    !empty ||
    broken.length > 0 ||
    rows.length > 0;
  // Folded, it is no form to say anything in: a macro sent from there says so
  // in a toast.
  const refused = useRefusedSave({
    fields: [],
    form: expanded ? "draft" : null,
  });
  // What the error block and the button say lags the draft by a pause, so a
  // line on its way to being right is not called wrong (T-805).
  const verdict = useCommandVerdict(draft, broken);
  const label = submitLabel({
    uploading,
    running,
    broken: verdict.shown.length,
    commands: commands.length,
    withComment: (parsed?.body ?? "") !== "" || staging.staged.length > 0,
    action: action !== null,
  });
  const summaryId = useId();
  // Gone while a command is broken, as the button then asks for the fix.
  const summary =
    verdict.shown.length === 0 ? commandSummary(parsed?.summaries ?? []) : null;

  /**
   * Unfold, then focus, inside the button's own tap: iOS raises the keyboard
   * only for a focus the tap itself makes. The unfold has to reach the DOM
   * first — folded on a phone the box is static at the end of the page, and
   * focusing it there would scroll the page down to it. Unfolded, the dock is
   * sticky and the box is already at the bottom of the screen. `opening`
   * stands down in the same render the focus engages the box in, so a focus
   * that never lands folds it back.
   */
  function open() {
    flushSync(() => setOpening(true));
    editor.current?.focus();
    setOpening(false);
  }

  const [saving, setSaving] = useState<{ name: string; body: string } | null>(
    null,
  );
  // Read once the box unfolds, before the ▾ is reached, rather than as its
  // menu opens: a menu whose items arrive after it opened has been placed for
  // fewer of them, and below a box at the foot of the page the rest no longer
  // fit. Not as the card mounts: the card's own reads are all it makes then.
  useQuery({ ...macrosQuery, enabled: expanded });
  useQuery({ ...projectMacrosQuery(slug), enabled: expanded });
  // The ⚡ waits for the same lists before its menu opens, for the same reason.
  const [lightningOpen, setLightningOpen] = useState(false);
  const readMacros = () =>
    Promise.allSettled([
      queryClient.ensureQueryData(macrosQuery),
      queryClient.ensureQueryData(projectMacrosQuery(slug)),
    ]);
  const openLightning = (next: boolean) => {
    if (!next) {
      setLightningOpen(false);
      return;
    }
    void readMacros().then(() => setLightningOpen(true));
  };

  async function submit(source: SubmitSource = { from: "editor" }) {
    if (uploading || running || files.finding || wordUnfinished()) return;
    const macro = source.from === "macro" ? source.macro : null;
    // A send judges the draft as it stands, without the pause typing gets,
    // and the editor marks the same lines at once. A macro is judged below,
    // with the draft it joins: the draft alone is not what goes out.
    if (macro === null && verdict.judgeNow()) {
      if (view.current !== null) revealBrokenCommands(view.current);
      return;
    }
    // Its triggers wait for the registry: without one, its command lines
    // would go out as prose.
    if (macro !== null && registry === null) return;
    const failure =
      macro === null
        ? ("Couldn't run the commands" as const)
        : (`Couldn't run "${macro.name}"` as const);
    const sent = refused.sending();
    saved.answer();
    // Said in the toast, for a macro: nothing on screen marks its lines.
    const refuse = (problem: BrokenCommand) =>
      toastFailure(failure, problem.reason);
    // The card this draft belongs to, read before the first `await`: the page
    // keys this component by card number, so its props name the card the draft
    // was written on for as long as it is mounted — but an upload outlives it,
    // and the page hook this calls back into has moved to the next card by
    // then.
    const target: Target = { slug, issueNumber, issueId };
    const typed = editor.current?.getValue() ?? "";
    const raw = macro === null ? typed : joinMacro(typed, macro.body);
    // Re-parsed from the document rather than trusting the onChange mirror:
    // the text at submit time is what gets executed.
    const current =
      registry === null
        ? {
            body: raw.trim(),
            commands: [],
            action: null,
            invalid: [],
            summaries: [],
          }
        : parseDraft(raw, registry);
    if (macro !== null && registry !== null) {
      const problem = [
        ...current.invalid,
        ...unknownCommandLines(macro.body, registry),
        ...(current.action !== null && staging.staged.length > 0
          ? [{ line: `/me ${current.action}`, reason: ACTION_WITH_FILES }]
          : []),
      ][0];
      if (problem !== undefined) {
        refuse(problem);
        return;
      }
    }
    if (current.invalid.length > 0) return;
    if (current.action !== null && staging.staged.length > 0) return;
    if (
      current.body === "" &&
      current.commands.length === 0 &&
      current.action === null &&
      staging.staged.length === 0
    ) {
      // Pressable while empty, so the press can say what is missing instead
      // of a greyed button saying nothing (T-800). Nothing is sent.
      setEmptyPressed(true);
      editor.current?.focus();
      return;
    }
    const kind: CommentKind = current.action === null ? "comment" : "action";

    let full = current.action ?? current.body;
    if (staging.pending(full)) {
      setUploading(true);
      try {
        full = await staging.resolve(full, target.slug, target.issueNumber);
      } catch (error) {
        // Draft and staged images stay put for another attempt.
        const message = "Couldn't upload the files";
        refused.refuse(sent, message, error);
        saved.refuse({ message, detail: refusalWords(error) });
        return;
      } finally {
        setUploading(false);
      }
    }

    if (current.commands.length > 0) {
      setRunning(true);
      try {
        // Fetched rather than read off the rendered query: the ids about to
        // be written have to be the ones the card holds now, not the ones it
        // held when the line was typed.
        const items =
          firstHideAll(current.commands) === undefined
            ? []
            : await queryClient.fetchQuery(
                allCommentsQuery(target.slug, target.issueNumber),
              );
        const resolved = resolveDraftCommands(current.commands, items);
        if (resolved.length === 0) {
          // Typed, the preview has said so already; a macro shows none.
          const hide = firstHideAll(current.commands);
          if (macro !== null && hide !== undefined) {
            refuse(nothingToHide(hide.hidden));
          }
          return;
        }
        const result = (await onSendWithCommands(
          full,
          resolved,
          target,
          kind,
        )) as CommandSubmitResult | undefined;
        const settled = result === undefined ? null : settledToast(result);
        if (settled !== null) toast.success(settled);
      } catch (error) {
        // The whole submission was refused, comment included — the draft is
        // the only copy of it, so it stays exactly as typed.
        refused.refuse(sent, failure, error);
        // A macro is not what the box holds.
        if (macro === null)
          saved.refuse({ message: failure, detail: refusalWords(error) });
        // A conflict is the card having moved on — a new spec version, a
        // review already given — so what the commands were judged by is
        // read again.
        if (error instanceof TodouError && error.status === 409) {
          for (const queryKey of [
            ["issue", target.slug, target.issueNumber],
            ["spec", target.slug, target.issueNumber],
          ]) {
            void queryClient.invalidateQueries({ queryKey });
          }
        }
        return;
      } finally {
        setRunning(false);
      }
    } else {
      onSend(full, target, kind);
    }
    takeSent(typed);
  }

  /**
   * Empties the box of what was sent, `typed`. What was typed after it while
   * the files went up or the commands ran is the next comment, as it is after
   * a comment with neither, which leaves the box at once (T-1126).
   */
  function takeSent(typed: string) {
    // Taking text out from under an input method leaves its letters behind
    // beside the word it was making.
    if (composing.current) {
      afterComposing.current = () => takeSent(typed);
      return;
    }
    const now = editor.current?.getValue() ?? typed;
    saved.release();
    if (now === typed) {
      editor.current?.setValue("");
      setDraft("");
      saved.drop();
      staging.clear();
      return;
    }
    // Files placed since are still to go up; the ones sent are not to be
    // deleted with the rest of the draft.
    staging.keepUploaded();
    // Changed somewhere inside what was sent, it cannot be told apart: all of
    // it stays.
    if (!now.startsWith(typed)) return;
    const end = now.length - now.slice(typed.length).trimStart().length;
    // By a change of its own, which leaves the caret where it is being typed.
    if (view.current !== null) {
      view.current.dispatch({ changes: { from: 0, to: end } });
    } else {
      editor.current?.setValue(now.slice(end));
    }
  }

  const sendMacro = (macro: Macro) => void submit({ from: "macro", macro });
  const macroItems: ReactNode = (
    <MacroMenuItems
      slug={slug}
      kind="comment"
      onPick={sendMacro}
      set={registry}
      usable={(macro) =>
        registry === null || !carriesRefused(macro.body, registry)
      }
    >
      {expanded && draft.trim() !== "" && (
        <DropdownMenuItem
          onSelect={() =>
            setSaving({
              name: draftName(draft),
              body: withoutStagedTokens(draft),
            })
          }
        >
          Save draft as macro…
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild>
        <Link to="/settings/macros">Manage macros…</Link>
      </DropdownMenuItem>
    </MacroMenuItems>
  );

  return (
    <div
      ref={root}
      // The dock in `issue-detail.tsx` styles itself off this.
      data-collapsed={expanded ? undefined : ""}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        const waiting = afterComposing.current;
        afterComposing.current = null;
        // Once the editor has read the word that came of it.
        if (waiting !== null) setTimeout(waiting);
      }}
    >
      {/* A reply box is a groove with the field in it (T-1085). What it
        reports about the draft sits inside it, over the editor, and
        outside the form: their buttons take no `type`, and in a form they
        would submit it. */}
      <div className="todou-composer">
        <div className="todou-composer-notices empty:hidden">
          {rows.length > 0 && (
            <div className="todou-composer-unsent max-h-[30dvh] overflow-y-auto">
              {rows.map((entry) => (
                <UnsentRow
                  key={entry.id}
                  entry={entry}
                  commands={registry}
                  onSend={(body, kind) => {
                    onSend(body, { slug, issueNumber, issueId }, kind);
                    dropUnsent(card, entry.id);
                  }}
                  onEdit={() => {
                    putBack(entry);
                    // Not from inside the press, which takes the focus.
                    requestAnimationFrame(() => editor.current?.focus());
                  }}
                  onDiscard={() => {
                    dropUnsent(card, entry.id);
                    toast("Comment discarded", {
                      action: {
                        label: "Undo",
                        onClick: () => restoreUnsent(card, entry),
                      },
                    });
                  }}
                />
              ))}
            </div>
          )}
          <StagedFileTray
            staged={staging.staged}
            onRemove={staging.remove}
            disabled={uploading}
          />
          <CommandErrors broken={verdict.shown} />
          {action !== null && me.data !== undefined && (
            <div
              role="status"
              aria-label="action preview"
              className="todou-composer-notice todou-composer-notice--kind-action flex flex-wrap items-baseline"
            >
              <UserChip
                user={me.data}
                nameClassName="todou-composer-notice-name"
                link={false}
              />
              <span className="min-w-0 wrap-anywhere">{action}</span>
            </div>
          )}
          {preview !== null && preview.selection.pick.length > 0 && (
            <div
              role="status"
              className="todou-composer-notice todou-composer-notice--kind-hide"
            >
              <p className="todou-emphasis todou-emphasis--tone-foreground">
                {preview.headline}
              </p>
              {preview.kept.map((entry) => (
                <p key={entry.id} className="mt-0.5">
                  <span className="todou-code">#comment-{entry.id}</span>{" "}
                  {entry.reason}
                </p>
              ))}
            </div>
          )}
          <ComposerWatchersLine
            slug={slug}
            issueNumber={issueNumber}
            watchers={watchers}
          />
        </div>
        <form
          className="flex flex-col in-data-[low-window=line]:flex-row in-data-[low-window=line]:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="todou-composer-field min-w-0 in-data-[low-window=line]:flex-1">
            {/* One row in both states, so the editor keeps its place in the
            tree, and its document, when the ⚡ comes and goes. */}
            <div
              className={clsx(
                "todou-composer-field-row flex",
                expanded ? "items-start" : "items-center",
              )}
            >
              <MarkdownEditor
                ref={editor}
                onView={(next) => {
                  view.current = next;
                }}
                initialValue={saved.initial}
                ownerManagedDirty
                ariaLabel="Write a comment"
                placeholder={
                  expanded &&
                  spelling !== null &&
                  can(viewerRole, "comment.commands")
                    ? `Write a comment… (${spelling} references other issues, / runs a command)`
                    : "Write a comment…"
                }
                // Sticky at the viewport bottom: an auto-growing draft must
                // not swallow the page, especially on small/mobile viewports.
                className="todou-composer-input max-h-(--composer-most) min-w-0 flex-1"
                extensions={extensions}
                onChange={(next) => {
                  setDraft(next);
                  if (files.placing.current) return;
                  refused.clear();
                  saved.answer();
                }}
                staging={staging.editor}
                onSubmit={() => void submit()}
              />
              {/* The folded box has no submit to hang the macros on, so they
              get a button of their own, two presses from sent (T-1002). */}
              {!expanded && (
                <DropdownMenu open={lightningOpen} onOpenChange={openLightning}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Macros"
                      data-composer-macros=""
                      disabled={uploading || running || registry === null}
                      onPointerEnter={() => void readMacros()}
                      onFocus={() => void readMacros()}
                    >
                      <ZapIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className={MACRO_MENU_WIDTH}>
                    {macroItems}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {emptyPressed && (
              <p role="alert" className="todou-composer-error mt-1.5">
                Write a comment first.
              </p>
            )}
            {/* Above the button rather than in its label, where it widened the
            page on a phone (T-880); a paragraph wraps within the box. */}
            {expanded && summary !== null && (
              <p
                id={summaryId}
                className="todou-composer-summary mt-2 text-right wrap-anywhere"
              >
                {summary}
              </p>
            )}
            {(refused.failures ?? saved.refused) && (
              <div className="todou-composer-refused mt-1.5">
                {refused.failures ??
                  (saved.refused && (
                    <ActionFailure
                      message={`${saved.refused.message}.`}
                      detail={saved.refused.detail}
                    />
                  ))}
              </div>
            )}
            {/* A phone's way into a folded box it cannot see (T-532). A layer of
            its own over the page rather than a state of the box: the box is
            ordinary content at the end of the timeline, and the button fades
            out while that box is on screen instead of turning into it — two
            looks swapped in one spot flickered as the page scrolled past the
            spot (T-585). Centred, not in a corner: the bottom corners are
            where a phone's edge swipes start. The layer is no wider than the
            button, so that it need not let taps through and the button take
            them back: `pointer-events: auto` would keep the button live under
            an open menu (T-1128). */}
            {!expanded && (
              <div
                ref={setOpener}
                inert={openerHidden}
                data-state={openerHidden ? "hidden" : "shown"}
                data-vv-follow=""
                data-makes-room="gone"
                className="todou-composer-opener-layer fixed inset-x-0 z-20 mx-auto flex w-fit sm:hidden"
                style={{ bottom: "calc(var(--orz-vv-bottom, 0px) + 1rem)" }}
              >
                <Button
                  type="button"
                  data-composer-opener=""
                  className="todou-composer-opener"
                  onClick={open}
                  aria-label={
                    watchers.length > 0 ? openerLabel(watchers) : undefined
                  }
                >
                  <MessageSquarePlusIcon /> Comment
                  {/* Display only: the whole button still opens the editor, and
                  an interactive element inside a button is invalid. */}
                  {watchers.length > 0 && (
                    <>
                      <span
                        aria-hidden
                        className="todou-composer-opener-divider mx-1 w-px"
                      />
                      <WatcherStack
                        watchers={watchers}
                        aria-hidden
                        ringClassName="todou-composer-opener-ring"
                      />
                    </>
                  )}
                </Button>
              </div>
            )}
            {/* The buttons get a row of their own (attach left, submit right),
            the same layout as the issue-body, edit-comment and new-issue
            editors. Not rendered rather than hidden, so an invisible button
            cannot sit in the tab order. */}
          </div>
          {expanded && (
            <div className="todou-composer-actions flex items-center justify-between">
              <div className="todou-composer-tools flex items-center">
                <StagedFileUploadButton
                  onFiles={staging.stage}
                  disabled={uploading}
                />
                {!plain && <EditorShortcutsHelp />}
              </div>
              <SplitButton
                variant="default"
                size="sm"
                disabled={uploading || running || files.finding}
              >
                <SplitButtonAction
                  type="submit"
                  disabled={verdict.shown.length > 0}
                  aria-describedby={summary !== null ? summaryId : undefined}
                >
                  <SendIcon /> {label}
                </SplitButtonAction>
                <SplitButtonMenu
                  triggerLabel="Macros"
                  align="end"
                  disabled={registry === null}
                  contentClassName={MACRO_MENU_WIDTH}
                >
                  <OpenSignal onChange={setSplitMenuOpen} />
                  {macroItems}
                </SplitButtonMenu>
              </SplitButton>
            </div>
          )}
        </form>
      </div>
      {/* Outside the form: React carries a submit up through the portal, and
      the dialog's own would send the comment too. */}
      <SaveDraftDialog
        slug={slug}
        draft={saving}
        onClose={() => {
          setSaving(null);
          // Radix hands focus back to the menu item, gone by now.
          requestAnimationFrame(() => editor.current?.focus());
        }}
      />
    </div>
  );
}

/** Wide enough that a macro's name stays on one line in the menu. */
const MACRO_MENU_WIDTH = "min-w-56";

/**
 * The comment box's Save draft as macro… (T-1002): one of the reader's own
 * by default, or shared in this card's project for a reader who keeps the
 * project's shared macros.
 */
function SaveDraftDialog({
  slug,
  draft,
  onClose,
}: {
  slug: string;
  draft: { name: string; body: string } | null;
  onClose: () => void;
}) {
  const project = useQuery({ ...projectQuery(slug), enabled: draft !== null });
  const sharedIn =
    project.data !== undefined &&
    can(project.data.viewer_role ?? null, "macro.manage")
      ? { slug, name: project.data.name }
      : undefined;
  return (
    <MacroDialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      kind="comment"
      owner={{ personal: true, sharedIn }}
      initial={draft ?? undefined}
      title="Save draft as macro"
    />
  );
}
