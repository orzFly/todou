import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { Toolbar } from "@orz/ui/components/toolbar";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { EditorShortcutsHelp } from "@orz/ui-codemirror/components/editor-shortcuts-help";
import { revealBrokenCommands } from "@orz/ui-codemirror/extensions/slash-commands";
import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type {
  Issue,
  IssueCreateInput,
  IssueMuteMode,
  IssueUpdateInput,
  Status,
} from "@todou/shared";
import { can } from "@todou/shared";
import { clsx } from "clsx";
import { CircleSlashIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { issueQuery } from "@/api/issues.ts";
import { macrosQuery, pickMacros, projectMacrosQuery } from "@/api/macros.ts";
import { invalidateAfterMute } from "@/api/mutes.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  projectQuery,
  statusesQuery,
  useCan,
  useViewerRole,
} from "@/api/queries.ts";
import { useRefSpelling } from "@/api/references.ts";
import { searchCommentRefQuery as commentRefQuery } from "@/api/search-refs.ts";
import { AssigneePicker } from "@/components/issue/assignee-picker.tsx";
import {
  type BlockDirection,
  blockSectionOf,
} from "@/components/issue/blocks-section.tsx";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import {
  LabelPicker,
  useCanCreateLabels,
  useCreateLabel,
} from "@/components/issue/label-picker.tsx";
import {
  type SidebarAdd,
  SidebarMoreMenu,
} from "@/components/issue/more-actions-menu.tsx";
import { MuteControl } from "@/components/issue/mute-menu.tsx";
import {
  FieldValue,
  SidebarSection,
} from "@/components/issue/sidebar-section.tsx";
import {
  StagedBlockSection,
  useStagedBlocks,
} from "@/components/issue/staged-blocks.tsx";
import {
  StagedFileTray,
  StagedFileUploadButton,
  useStagedFiles,
} from "@/components/issue/staged-files.tsx";
import { StatusMenu } from "@/components/issue/status-menu.tsx";
import { StatusPill, statusColor } from "@/components/issue/status-pill.tsx";
import { PageSkeleton } from "@/components/page-skeleton.tsx";
import { CARD_ROUTE, useCardSearch } from "@/components/shared/card-link.tsx";
import {
  CommandErrors,
  useCommandVerdict,
} from "@/components/shared/command-errors.tsx";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useCommandRegistry } from "@/components/timeline/composer.tsx";
import { LG_UP } from "@/lib/breakpoints.ts";
import { useWidthQuery } from "@/lib/content-width.tsx";
import { mentionCompletionSource } from "@/lib/editor/mention-completion.ts";
import {
  editorCompletion,
  refCompletionSource,
} from "@/lib/editor/ref-completion.ts";
import {
  commandCompletion,
  commandMarks,
} from "@/lib/editor/slash-commands.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";
import { plainTextEditor } from "@/lib/plain-text-editor.ts";
import { quotedMarkdown } from "@/lib/quote-cut.ts";
import { quotedReference } from "@/lib/quote-markdown.ts";
import { parseSourceSpan } from "@/lib/rehype-source-span.ts";
import {
  applyDraftCommands,
  commandLinesSetting,
  lineDeletions,
  newIssueSubmitLabel,
  parseDraft,
  type SidebarValue,
  withoutRanges,
} from "@/lib/slash-commands.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

// Mirrors the server's choice when no status is sent with a new issue.
export function pickDefaultStatus(statuses: Status[]): Status | undefined {
  return statuses.find((s) => s.is_default) ?? statuses[0];
}

/** The form the button row submits from outside it. */
const FORM_ID = "new-issue-form";
const TITLE_ERROR_ID = "new-issue-title-error";

/**
 * The page, for whoever may open an issue here. Asked before anything the
 * address names is read, so a link that quotes a comment or fills in a macro
 * asks for neither on behalf of a reader who could not send it (T-1092).
 *
 * A form that is open stays open when the role is taken away meanwhile: what
 * is written in it is kept nowhere else, and the send says what the server
 * says. By slug, since switching projects keeps this instance.
 */
export function NewIssuePage() {
  const { slug } = useParams({ from: "/authed/projects/$slug/issues/new" });
  const mayCreate = useCan(slug, "issue.create");
  const [openedIn, setOpenedIn] = useState(mayCreate ? slug : null);
  if (mayCreate && openedIn !== slug) setOpenedIn(slug);
  if (!mayCreate && openedIn !== slug) {
    return (
      <EmptyState
        orientation="vertical"
        icon={CircleSlashIcon}
        title="You can't open issues in this project"
        action={
          <Button asChild size="sm">
            <Link
              to="/projects/$slug"
              params={{ slug }}
              activeOptions={NOT_CURRENT}
            >
              Issues
            </Link>
          </Button>
        }
      />
    );
  }
  return <FilledNewIssue />;
}

/**
 * The form, plus whatever it is opened to quote. Two layers because
 * `MarkdownEditor` reads `initialValue` once at mount and the quoted text
 * arrives from the network: the form may not mount before it is here.
 */
function FilledNewIssue() {
  const { slug } = useParams({ from: "/authed/projects/$slug/issues/new" });
  const search = useSearch({ from: "/authed/projects/$slug/issues/new" });
  const { quote_issue: quotedIssue, quote_comment: quotedComment } = search;
  const from = search.quote_project ?? slug;

  const comment = useQuery({
    ...commentRefQuery(from, quotedIssue ?? 0, quotedComment ?? 0),
    enabled: quotedIssue !== undefined && quotedComment !== undefined,
  });
  const issue = useQuery({
    ...issueQuery(from, quotedIssue ?? 0),
    enabled: quotedIssue !== undefined && quotedComment === undefined,
  });

  const macroId = quotedIssue === undefined ? search.macro : undefined;
  const mine = useQuery({ ...macrosQuery, enabled: macroId !== undefined });
  const shared = useQuery({
    ...projectMacrosQuery(slug),
    enabled: macroId !== undefined,
  });

  if (quotedIssue === undefined) {
    if (macroId === undefined) return <NewIssueForm slug={slug} />;
    if (mine.isLoading || shared.isLoading) {
      return <PageSkeleton kind="new-issue" />;
    }
    // Only a macro this page would offer: an address naming another
    // project's, or one since deleted, opens the blank page.
    const usable = pickMacros(mine.data, shared.data, slug, "issue");
    const macro = [...usable.mine, ...usable.shared].find(
      (m) => m.id === macroId,
    );
    return (
      <NewIssueForm
        // A second macro picked from the ▾ on this page is a new form, as
        // the editor reads its text once.
        key={macro?.id ?? "blank"}
        slug={slug}
        initialTitle={macro?.title ?? ""}
        initialBody={macro?.body ?? ""}
      />
    );
  }
  const source = quotedComment === undefined ? issue : comment;
  if (source.isLoading) return <PageSkeleton kind="new-issue" />;

  const quoted = source.data ?? null;
  const address = `${window.location.origin}/projects/${from}/issues/${quotedIssue}`;
  return (
    <NewIssueForm
      slug={slug}
      initialBody={
        quoted === null
          ? ""
          : quotedReference({
              body: quotedMarkdown(
                quoted.body,
                parseSourceSpan(search.quote_part),
              ),
              authorLogin: quoted.author.login,
              permalink:
                quotedComment === undefined
                  ? address
                  : `${address}#${commentAnchor(quotedComment)}`,
            })
      }
      quoteMissing={quoted === null}
    />
  );
}

function NewIssueForm({
  slug,
  initialTitle = "",
  initialBody = "",
  quoteMissing = false,
}: {
  slug: string;
  /** A macro's title (T-1002). */
  initialTitle?: string;
  initialBody?: string;
  /** The page was opened to quote something it could not read. */
  quoteMissing?: boolean;
}) {
  const navigate = useNavigate();
  const cardSearch = useCardSearch();
  const queryClient = useQueryClient();
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const labels = useSuspenseQuery(labelsQuery(slug));
  const members = useSuspenseQuery(membersQuery(slug));
  const canCreateLabels = useCanCreateLabels(slug);
  const createLabel = useCreateLabel(slug);
  // Status, Labels and Assignees are `issue.triage`, which a reporter does
  // not hold: the server refuses them outright, so offering them would only
  // produce a 403 after the issue was already written.
  const role = useViewerRole(slug);
  const canTriage = can(role, "issue.triage");
  const canBlock = can(role, "issue.block");
  const requireTitle =
    useSuspenseQuery(projectQuery(slug)).data.require_title === true;
  // Notifications needs no capability at all, but it does not bring the
  // sidebar out on its own: a reporter files the card and lands on it, where
  // the same control is one click away, and an aside holding one row is not
  // worth restacking their page for.
  //
  // Both gates are `writer`, so today this is exactly `canTriage` — spelled
  // as the rule it is (the aside appears when it holds a section) rather than
  // as the one capability that currently decides it.
  const showSidebar = canTriage || canBlock;
  // The page's box, not the window: beside the sidebar it is the window less
  // the sidebar's column (T-973).
  const wide = useWidthQuery(LG_UP);
  const registry = useCommandRegistry(slug, "new-issue", role);
  const spelling = useRefSpelling(slug);
  // Read when the page mounts, as the editor reads it: the keys this button
  // lists are CodeMirror's, which the plain textarea has none of.
  const [plain] = useState(plainTextEditor);

  const [title, setTitle] = useState(initialTitle);
  // Set by a press of Create issue that the title cannot carry; any typing in
  // the title clears it.
  const [titleMissing, setTitleMissing] = useState(false);
  const titleInput = useRef<HTMLInputElement | null>(null);
  const editor = useRef<MarkdownEditorHandle>(null);
  const view = useRef<EditorView | null>(null);
  // Seeded rather than left empty: the live command parsing reads `draft`,
  // and submitting re-reads the editor anyway, so this only governs what the
  // form shows before it is sent.
  const [draft, setDraft] = useState(initialBody);
  const [statusId, setStatusId] = useState("");
  const [labelIds, setLabelIds] = useState<number[]>([]);
  const [assigneeIds, setAssigneeIds] = useState<number[]>([]);
  // null is "notifying", the state a card carries with no mute row of its
  // own: creating with it selected sends nothing.
  const [mute, setMute] = useState<IssueMuteMode | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refused = useRefusedSave({ fields: ["title", "body"], form: slug });
  const staging = useStagedFiles();
  const blocks = useStagedBlocks();
  // The block the ⋯ is adding to, drawn with its picker open until that
  // picker closes; a pick stages a row, which keeps the block up from there.
  const [adding, setAdding] = useState<BlockDirection | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  // A block that goes away takes the focus inside it along: the × that
  // removed its last row, the picker closed without a pick. ⋯ is where its
  // add has just come back to.
  const drawsBlock = (direction: BlockDirection) =>
    adding === direction ||
    blocks.staged.some((row) => row.direction === direction);
  const drawnBlocks = (["blocked_by", "blocks"] as const).map(drawsBlock);
  const wasDrawn = useRef(drawnBlocks);
  useLayoutEffect(() => {
    const before = wasDrawn.current;
    wasDrawn.current = drawnBlocks;
    const gone = before.some((drawn, i) => drawn && !drawnBlocks[i]);
    const active = document.activeElement;
    if (gone && (active === null || active === document.body)) {
      more.current?.focus({ preventScroll: true });
    }
  });
  // Creation and each PATCH are checkpoints, not the end of the draft:
  // downstream failures leave every field editable on this same card.
  const createdRef = useRef<Issue | null>(null);
  const savedFieldsRef = useRef<IssueCreateInput | null>(null);
  const createdDefaultRef = useRef<Status | null>(null);
  const defaultStatus =
    createdDefaultRef.current ?? pickDefaultStatus(statuses.data);
  const defaultStatusId = defaultStatus?.id;

  // The whole unfinished draft is protected, including sidebar-only work.
  // Keep this protection until replay completes; successful navigation opts
  // out below. The editor and staged files retain their own dirty sources.
  useDirtySource(
    () =>
      // Against what it opened with: a page a macro filled in is not an edit.
      title.trim() !== initialTitle.trim() ||
      labelIds.length > 0 ||
      assigneeIds.length > 0 ||
      (statusId !== "" && Number(statusId) !== defaultStatusId) ||
      blocks.staged.length > 0 ||
      mute !== null,
  );

  // Same identity for the editor's lifetime: the compartment reconfigures on
  // a new extension list, which would close whatever panel was open. The
  // registry therefore arrives through a ref (T-161's rule, reused here).
  const registryRef = useRef(registry);
  registryRef.current = registry;
  const extensions = useMemo(
    () =>
      canTriage
        ? [
            editorCompletion(
              [
                refCompletionSource(slug, queryClient),
                mentionCompletionSource(slug, queryClient),
                commandCompletion(() => registryRef.current),
              ],
              queryClient,
            ),
            commandMarks(() => registryRef.current),
          ]
        : // Every command this page has writes one of the three triage
          // fields, so without the capability there is none to complete. The
          // marks stay, for the line the submit stops at (T-1092).
          [
            editorCompletion(
              [
                refCompletionSource(slug, queryClient),
                mentionCompletionSource(slug, queryClient),
              ],
              queryClient,
            ),
            commandMarks(() => registryRef.current),
          ],
    [slug, queryClient, canTriage],
  );

  const parsed = useMemo(
    () => (registry === null ? null : parseDraft(draft, registry)),
    [draft, registry],
  );
  // The sidebar shows what Create will send: the form with the description's
  // commands on top, folded the way `submit` folds them (T-865).
  const shown =
    parsed === null
      ? { statusId, labelIds, assigneeIds }
      : applyDraftCommands(
          { statusId, labelIds, assigneeIds },
          parsed.commands,
        );
  // Before anybody picks, the pill shows the status the server will choose.
  const shownStatus =
    statuses.data.find((s) => String(s.id) === shown.statusId) ?? defaultStatus;
  const shownLabels = labels.data.filter((label) =>
    shown.labelIds.includes(label.id),
  );

  /**
   * A pick in the sidebar overrides the description, so every line that set
   * the same value goes with it; otherwise the line would win at submit and
   * the pick would show nothing.
   */
  function dropLinesSetting(value: SidebarValue) {
    const handle = editor.current;
    if (registry === null || !canTriage || handle === null) return;
    const cm = view.current;
    const text = cm === null ? handle.getValue() : cm.state.doc.toString();
    const ranges = lineDeletions(
      text,
      commandLinesSetting(text, registry, value),
    );
    if (ranges.length === 0) return;
    if (cm === null) {
      handle.setValue(withoutRanges(text, ranges));
    } else {
      // Its own undo step, so one undo restores exactly these lines: left to
      // itself, CodeMirror joins it to the typing just before.
      cm.dispatch({
        changes: ranges,
        userEvent: "delete",
        annotations: isolateHistory.of("full"),
      });
    }
  }

  /** Flips `id` against what the sidebar shows, not against the form alone. */
  const toggled = (form: number[], id: number, showing: boolean) =>
    showing
      ? form.filter((each) => each !== id)
      : form.includes(id)
        ? form
        : [...form, id];

  const broken = parsed?.invalid ?? [];
  // What the error block and the button say lags the draft by a pause, so a
  // line on its way to being right is not called wrong (T-805).
  const verdict = useCommandVerdict(draft, broken);
  // The server refuses a card with neither (T-785), and a blank title
  // outright where the project requires one.
  const hasTitle = title.trim() !== "";
  const hasBody = (parsed?.body ?? draft).trim() !== "";
  const canSubmit = requireTitle ? hasTitle : hasTitle || hasBody;

  async function submit() {
    const trimmedTitle = title.trim();
    if (submitting) return;
    // A send judges the draft as it stands, without the pause typing gets,
    // so a broken line is reported beside a missing title, not after it.
    const brokenNow = verdict.judgeNow();
    if (!canSubmit) {
      // Pressable while the title is missing, so the press can say what is
      // missing under the field it is missing from (T-800). Nothing is sent.
      setTitleMissing(true);
      titleInput.current?.focus();
      return;
    }
    if (brokenNow) {
      // The editor marks the lines the block reports, at once.
      if (view.current !== null) revealBrokenCommands(view.current);
      return;
    }
    // Re-parsed from the document rather than from the onChange mirror: the
    // text at submit time is what gets executed.
    const raw = editor.current?.getValue() ?? "";
    const current = registry === null ? null : parseDraft(raw, registry);
    if (current !== null && current.invalid.length > 0) return;
    const parsedBody = current === null ? raw : current.body;
    // A text whose files go up is sent trimmed at the end, as one with its
    // files appended always was.
    const text = staging.pending(parsedBody)
      ? parsedBody.trimEnd()
      : parsedBody;
    const fields =
      current === null
        ? { statusId, labelIds, assigneeIds }
        : applyDraftCommands(
            { statusId, labelIds, assigneeIds },
            current.commands,
          );
    const input: IssueCreateInput = {
      title: trimmedTitle,
      body: text,
      // Empty triage sets ask for nothing on create. PATCH separately checks
      // the current capability: even an empty set is a triage write there.
      status_id:
        canTriage && fields.statusId !== ""
          ? Number(fields.statusId)
          : undefined,
      label_ids: canTriage ? fields.labelIds : [],
      assignee_ids: canTriage ? fields.assigneeIds : [],
    };
    const sent = refused.sending();
    setSubmitting(true);
    try {
      let issue = createdRef.current;
      if (staging.pending(text)) {
        // Before the card exists the files go up as drafts of no card, and
        // the card is created with its final body, so it is never edited;
        // a failed upload leaves no card behind. On a retry after creation
        // they go up onto the card, and a changed body is a real edit.
        input.body = await staging.resolve(text, slug, issue?.number ?? null);
      }
      if (!issue) {
        issue = await api.createIssue(slug, input);
        // If creation chose the default, keep the server's actual choice:
        // a stale statuses query must not immediately PATCH it back.
        if (input.status_id === undefined) {
          createdDefaultRef.current = issue.status ?? defaultStatus ?? null;
        }
        savedFieldsRef.current = {
          ...input,
          status_id: canTriage
            ? (input.status_id ?? issue.status?.id ?? defaultStatusId)
            : undefined,
        };
        createdRef.current = issue;
      }
      // Removing a /status command restores the form's default. PATCH
      // needs its concrete id: undefined would silently leave the old status.
      if (canTriage && input.status_id === undefined) {
        input.status_id = createdDefaultRef.current?.id ?? defaultStatusId;
      }
      const saved = savedFieldsRef.current;
      if (saved !== null) {
        const patch: IssueUpdateInput = {};
        if (input.title !== saved.title) patch.title = input.title;
        if (input.body !== saved.body) patch.body = input.body;
        if (canTriage) {
          if (input.status_id !== saved.status_id) {
            patch.status_id = input.status_id;
          }
          if (
            input.label_ids.length !== saved.label_ids.length ||
            input.label_ids.some((id) => !saved.label_ids.includes(id))
          ) {
            patch.label_ids = input.label_ids;
          }
          if (
            input.assignee_ids.length !== saved.assignee_ids.length ||
            input.assignee_ids.some((id) => !saved.assignee_ids.includes(id))
          ) {
            patch.assignee_ids = input.assignee_ids;
          }
        }
        if (Object.keys(patch).length > 0) {
          await api.updateIssue(slug, issue.number, patch);
          // Only sent fields have reached the server. In particular, losing
          // triage permission must not advance those fields' checkpoints.
          savedFieldsRef.current = { ...saved, ...patch };
        }
      }
      // Everything below needs the card's number, so none of it can run
      // before the create above. Each step is resumable on its own — the
      // edges drop out of the tray as they land, and a mute is a PUT — so a
      // failure here leaves the button able to finish the job, which is the
      // whole reason it does not navigate away first.
      await blocks.createAll(slug, issue.number);
      if (mute !== null) {
        await api.muteIssue(slug, issue.number, { mode: mute });
        invalidateAfterMute(queryClient, "issue", slug);
      }
      queryClient.invalidateQueries({ queryKey: ["issues", slug] });
      staging.clear();
      blocks.clear();
      navigate({
        to: CARD_ROUTE,
        params: { slug, number: String(issue.number) },
        search: cardSearch(),
        // The work this navigation leaves behind is committed: the issue
        // exists, its attachments are uploaded, and `createdRef` reuses it.
        // The guard cannot know that — its predicates read the title and the
        // body, and the state that would clear them lands after this call —
        // so the page that did the committing says so itself and the
        // navigation goes through (T-317).
        ignoreBlocker: true,
      });
    } catch (error) {
      // Past the create, the card exists and the same button finishes the
      // rest; it must not read as though nothing was made.
      refused.refuse(
        sent,
        createdRef.current === null
          ? "Couldn't create the issue"
          : "Couldn't finish creating the issue",
        error,
      );
    } finally {
      setSubmitting(false);
    }
  }

  const blockSection = (direction: BlockDirection) =>
    drawsBlock(direction) && (
      <StagedBlockSection
        key={direction}
        slug={slug}
        blocks={blocks}
        direction={direction}
        disabled={submitting}
        startAdding={adding === direction}
        onPickerClose={() => {
          if (adding === direction) setAdding(null);
        }}
      />
    );
  const stagedBlocks = [blockSection("blocked_by"), blockSection("blocks")];
  const adds: SidebarAdd[] = canBlock
    ? (["blocked_by", "blocks"] as const)
        .filter((direction) => !drawsBlock(direction))
        .map((direction) => {
          const { title } = blockSectionOf(direction);
          return {
            key: direction === "blocked_by" ? "blocked-by" : "blocks",
            text: title,
            label: `Add a ${title.toLowerCase()} entry`,
            onSelect: () => setAdding(direction),
          };
        })
    : [];

  const sidebar = (
    <>
      <div className="todou-new-issue-side-fields">
        {/* The card page's first row: the bell and the ⋯ stand at its end
            whether or not the status before them is the reader's to set. */}
        <div className="todou-new-issue-side-status flex items-center justify-end">
          {canTriage && (
            <SidebarSection
              name="status"
              title="Status"
              titleHidden
              className="min-w-0 flex-1"
            >
              {shownStatus && (
                <StatusMenu
                  status={shownStatus}
                  statuses={statuses.data}
                  onStatus={(s) => {
                    dropLinesSetting({ field: "status" });
                    setStatusId(String(s.id));
                  }}
                  trigger={
                    <FieldValue beforeControls style={statusColor(shownStatus)}>
                      <StatusPill status={shownStatus} />
                    </FieldValue>
                  }
                />
              )}
            </SidebarSection>
          )}
          <MuteControl mode={mute} onPick={setMute} />
          <SidebarMoreMenu adds={adds} triggerRef={more} />
        </div>

        {canTriage && (
          <>
            <SidebarSection name="labels" title="Labels" titleHidden>
              <LabelPicker
                allLabels={labels.data}
                selected={shownLabels}
                onToggle={(label) => {
                  const showing = shown.labelIds.includes(label.id);
                  dropLinesSetting({ field: "label", id: label.id });
                  setLabelIds((prev) => toggled(prev, label.id, showing));
                }}
                onCreate={canCreateLabels ? createLabel : undefined}
                trigger={
                  <FieldValue
                    empty={shownLabels.length === 0 ? "Labels" : undefined}
                  >
                    <LabelChips labels={shownLabels} />
                  </FieldValue>
                }
              />
            </SidebarSection>

            <SidebarSection name="assignees" title="Assignees" titleHidden>
              <AssigneePicker
                members={members.data}
                selectedIds={shown.assigneeIds}
                onToggle={(userId) => {
                  const showing = shown.assigneeIds.includes(userId);
                  dropLinesSetting({ field: "assignee", id: userId });
                  setAssigneeIds((prev) => toggled(prev, userId, showing));
                }}
                trigger={
                  <FieldValue
                    empty={
                      shown.assigneeIds.length === 0 ? "Assignees" : undefined
                    }
                  >
                    {/* `min-w-0`, as `AssigneeChips` on the card: a long
                        name is cut short instead of widening the column. */}
                    <span className="todou-new-issue-side-assignees flex min-w-0 flex-wrap">
                      {members.data
                        .filter((member) =>
                          shown.assigneeIds.includes(member.user.id),
                        )
                        .map((member) => (
                          // Unlinked: a link inside the button that opens
                          // the picker would be a control in a control.
                          <UserChip
                            key={member.user.id}
                            user={member.user}
                            link={false}
                          />
                        ))}
                    </span>
                  </FieldValue>
                }
              />
            </SidebarSection>
          </>
        )}
      </div>

      {stagedBlocks}
    </>
  );

  const { ref: refusable, ...marks } = refused.control(
    "title",
    titleMissing ? TITLE_ERROR_ID : undefined,
  );

  return (
    // One grid, so each part is in the DOM once: where the page's box is
    // wide enough the details stand beside the form and its buttons;
    // otherwise they come between the description and the buttons, where they
    // are filled in on the way to Create issue rather than after it.
    <div
      className={clsx(
        "grid gap-x-6 gap-y-4",
        showSidebar && wide && "grid-cols-[1fr_240px] grid-rows-[auto_1fr]",
      )}
      inert={submitting}
    >
      <form
        id={FORM_ID}
        className={clsx("min-w-0 space-y-4", wide && "col-start-1 row-start-1")}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <PageHead title="New issue" />
        <div className="space-y-2">
          <Label htmlFor="new-issue-title">Title</Label>
          {/* No `required`: the browser's own bubble would answer the press
              before the form could, and say less than the line below. */}
          <Input
            {...marks}
            ref={(input) => {
              titleInput.current = input;
              refusable(input);
            }}
            id="new-issue-title"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleMissing(false);
              refused.edited("title");
            }}
            placeholder="Dig up the potatoes"
            aria-required={requireTitle}
            aria-invalid={titleMissing || marks["aria-invalid"] === true}
            autoFocus
          />
          {titleMissing && (
            <p
              id={TITLE_ERROR_ID}
              role="alert"
              className="todou-new-issue-error"
            >
              Add a title.
            </p>
          )}
          {refused.errorLine("title")}
        </div>
        <div ref={refused.box("body")} className="space-y-2">
          {/* A contenteditable is not a labelable element, so the caption
              stands on its own and the editor carries its own name. */}
          <Label>Description</Label>
          {quoteMissing && (
            <p className="todou-note todou-note--size-sm">
              The text this was opened to quote could not be read — it may have
              been deleted, or be in a project you cannot see.
            </p>
          )}
          <MarkdownEditor
            ref={editor}
            onView={(next) => {
              view.current = next;
            }}
            initialValue={initialBody}
            ariaLabel="Description"
            placeholder={
              spelling === null
                ? ""
                : canTriage
                  ? `Markdown supported. ${spelling} references other issues, / runs a command.`
                  : `Markdown supported. Reference other issues with ${spelling}.`
            }
            className="todou-new-issue-field"
            extensions={extensions}
            readOnly={submitting}
            onChange={(next) => {
              setDraft(next);
              refused.edited("body");
            }}
            onSubmit={() => void submit()}
            staging={staging.editor}
          />
          {refused.errorLine("body")}
          <CommandErrors broken={verdict.shown} />
          <StagedFileTray
            staged={staging.staged}
            onRemove={staging.remove}
            disabled={submitting}
          />
        </div>
      </form>

      {showSidebar && (
        // A grid item floors at min-content, so without `min-w-0` the Labels
        // chips never shrink; and unlike issue-detail's sidebar there is no
        // `overflow-y-auto` here to clip them — they paint over the form.
        <aside
          className={clsx(
            "todou-new-issue-side min-w-0",
            wide && "col-start-2 row-span-2 row-start-1",
          )}
        >
          {sidebar}
        </aside>
      )}

      <div
        className={clsx(
          "min-w-0 space-y-4 self-start",
          wide && "col-start-1 row-start-2",
        )}
      >
        {refused.failures}
        <div className="todou-new-issue-actions flex">
          {/* A toolbar, so that short of room Attach files gives up its words,
              then goes into the ⋯, rather than pushing the page wider (T-882). */}
          <Toolbar
            size="sm"
            pane={false}
            aria-label="Description tools"
            className="todou-new-issue-tools -m-1 flex-1"
          >
            <StagedFileUploadButton
              onFiles={staging.stage}
              disabled={submitting}
              label="Attach files"
            />
            {!plain && <EditorShortcutsHelp />}
          </Toolbar>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              // Cancel is still a guarded departure. Keep every staged item
              // intact until the reader actually chooses to discard it.
              navigate({ to: "/projects/$slug", params: { slug }, search: {} });
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={FORM_ID}
            disabled={submitting || verdict.shown.length > 0}
          >
            {newIssueSubmitLabel({ submitting, broken: verdict.shown.length })}
          </Button>
        </div>
      </div>
    </div>
  );
}
