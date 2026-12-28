import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { DropdownMenuItem } from "@orz/ui/components/dropdown-menu";
import { Textarea } from "@orz/ui/components/textarea";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { actionTextProblem, isHidden } from "@todou/shared";
import { clsx } from "clsx";
import {
  AsteriskIcon,
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { api } from "@/api/queries.ts";
import {
  EntryActionsMenu,
  QUOTE_HOST,
} from "@/components/issue/entry-actions-menu.tsx";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { RevisionHistory } from "@/components/shared/revision-history.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import {
  type CommentItemProps,
  canEditComment,
  canHideComment,
  type Target,
  useCommentWrites,
} from "@/components/timeline/comment-item.tsx";
import { EVENT_ACTOR_NAME } from "@/components/timeline/event-head-row.tsx";
import { useQuoteRow } from "@/components/timeline/quote-reply.tsx";
import { RunTime, useRunPlace } from "@/components/timeline/timeline-run.tsx";
import { inlineActionSource } from "@/lib/action-text.ts";
import { useCommentImages } from "@/lib/external-content.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";
import {
  TIMELINE_ROW_NARROW,
  TIMELINE_TIME_NARROW,
} from "@/lib/timeline-time.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

const TIME = "todou-action-item-time shrink-0 whitespace-nowrap";

/**
 * A `/me` line (T-575): one sentence that starts with its author's name, laid
 * out like an event row because that is the shape of a sentence on this
 * timeline, but in the body's colour, because a person wrote it. Every write a
 * comment offers is here too, since it is one — all of them behind the `…`,
 * because a pencil beside the time is what made the row read as a comment
 * card with its border taken off (T-579).
 */
export function ActionItem({
  slug,
  issueNumber,
  comment,
  viewer = null,
  pending = false,
}: CommentItemProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const quoteRow = useQuoteRow(comment.body, bodyRef);
  const images = useCommentImages(slug, issueNumber, pending ? null : comment);
  const editInput = useRef<HTMLTextAreaElement | null>(null);
  /** Set by Edit action, so closing the menu hands the focus to the input. */
  const openingEditor = useRef(false);
  const returnState = useReturnLinkState();
  const target: Target = { slug, issueNumber, commentId: comment.id };
  const mayEdit = canEditComment(viewer, comment.author.id);
  const mayHide = canHideComment(viewer) && !isHidden(comment);
  const mayUnhide = canHideComment(viewer) && isHidden(comment);
  // The editor was opened from inside a menu that has since closed, so
  // without this the focus would fall to the document.
  const closeEditor = () => {
    setEditing(false);
    requestAnimationFrame(() => menuTrigger.current?.focus());
  };
  const saved = useAnsweredSave(
    () => (editing ? draft.trim() : null),
    closeEditor,
  );
  useDirtySource(() => editing && draft.trim() !== comment.body.trim());
  const refused = useRefusedSave({
    fields: ["body"],
    form: editing ? "body" : null,
  });
  const { save, setHidden, remove } = useCommentWrites({
    commentId: comment.id,
    refused,
    onSaved: saved,
    onDeleted: () => setConfirmingDelete(false),
    noun: "action",
  });
  const problem = editing ? actionTextProblem(draft) : null;
  const problemId = useId();
  const { ref: refusable, ...marks } = refused.control(
    "body",
    problem === null ? undefined : problemId,
  );

  const submitEdit = () => {
    if (problem !== null || save.isPending) return;
    const body = draft.trim();
    save.mutate({ ...target, body, typed: body });
  };

  // Laid out as an event's row is, in a run and alone (T-1161).
  const place = useRunPlace();
  const nameless = place !== null;
  const time = <RunTime at={comment.created_at} place={place} />;
  const timeClass = clsx(
    TIME,
    nameless ? "order-last" : ["sm:order-last", TIMELINE_TIME_NARROW],
  );
  const icon = (
    <span
      className={clsx(
        "todou-action-item-icon inline-flex shrink-0 align-middle",
        nameless && "items-center self-start",
      )}
    >
      <AsteriskIcon className="todou-event-icon" />
    </span>
  );

  // Below sm, EventRow's inline flow element for element. From sm up an event
  // is one truncated line, but an action is a sentence somebody wrote, up to
  // 500 characters, and a flex line made it a column of its own beside the
  // name, with the icon and the badge centred on the whole block (T-705). So
  // the name, badge, icon and sentence share one paragraph, and the `…` and
  // time hold its first line, the time on the right edge where an event's is.
  // The {" "} separators are for the inline modes; whitespace between grid or
  // flex items is never rendered.
  return (
    <div
      ref={quoteRow}
      id={pending ? undefined : commentAnchor(comment.id)}
      data-comment-id={comment.id}
      data-comment-kind="action"
      data-pending={pending ? "" : undefined}
      data-run={nameless ? "in" : "alone"}
      className={clsx(
        "todou-action-item",
        nameless
          ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline"
          : [
              "sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline",
              TIMELINE_ROW_NARROW,
            ],
      )}
    >
      {nameless && icon}
      <div className={clsx(!nameless && "max-sm:inline")}>
        {!nameless && (
          <>
            {/* A space plus these margins comes to the gap-2 an event row puts
                between the same three, within half a pixel. */}
            <span className="sm:me-1">
              <UserChip
                user={comment.author}
                nameClassName={EVENT_ACTOR_NAME}
                hung
              />
            </span>{" "}
            <AgentContextBadge
              context={comment.agent_context}
              // A pixel taller than the line it sits in, so without the margins
              // the first line of a wrapped sentence came out taller than the
              // rest.
              className="align-middle sm:-my-1 sm:me-1"
            />{" "}
            {icon}{" "}
          </>
        )}
        {editing ? (
          // A block, so it starts under the name and spans the column the
          // sentence wraps in: a 500-character line has to be readable while
          // it is edited, which a one-line input scrolling sideways is not.
          <form
            className="todou-action-item-editor mt-1 flex min-w-0 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              submitEdit();
            }}
          >
            {/* No autoFocus: the menu that opens this still holds a focus
                trap when it mounts, and takes the focus straight back. */}
            <Textarea
              {...marks}
              ref={(input) => {
                editInput.current = input;
                refusable(input);
              }}
              aria-label="Edit action"
              aria-invalid={problem !== null || marks["aria-invalid"]}
              value={draft}
              rows={1}
              // Still one line, only drawn wrapped: a pasted break becomes a
              // space, as it would in an input, and Enter saves.
              onChange={(e) => {
                setDraft(e.target.value.replace(/\r\n?|\n/g, " "));
                refused.edited("body");
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeEditor();
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitEdit();
                }
              }}
              className="todou-action-item-input resize-none"
            />
            {refused.errorLine("body")}
            {refused.failures}
            <div className="todou-action-item-editor-foot flex items-start">
              {problem !== null && draft.trim() !== "" && (
                <p
                  id={problemId}
                  role="status"
                  className="todou-action-item-error"
                >
                  {problem}
                </p>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ms-auto"
                onClick={closeEditor}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={problem !== null || save.isPending}
              >
                Save
              </Button>
            </div>
          </form>
        ) : (
          <div
            ref={bodyRef}
            className="todou-action-item-body inline min-w-0 flex-1 wrap-anywhere [&_.orz-markdown]:inline [&_p]:inline"
          >
            <MarkdownView
              source={images}
              inline
              slug={slug}
              issueNumber={issueNumber}
              host={QUOTE_HOST}
            >
              {inlineActionSource(comment.body)}
            </MarkdownView>
          </div>
        )}{" "}
        {comment.edited_at && !pending && (
          <>
            <RevisionHistory
              label="action"
              editedAt={comment.edited_at}
              filename="action.md"
              queryKey={["revisions", slug, issueNumber, "comment", comment.id]}
              fetchRevisions={() =>
                api.getCommentRevisions(slug, issueNumber, comment.id)
              }
            />{" "}
          </>
        )}
      </div>
      {/* The time is last on a wide row, where every event's time lines up
          against the right edge, so the `…` sits before it there; below sm
          an event's time runs on from its sentence, and the `…` follows. */}
      <span
        className={clsx(
          "todou-action-item-meta",
          place === null
            ? "max-sm:contents sm:flex sm:items-baseline"
            : "flex items-baseline",
        )}
      >
        {pending ? (
          <>
            <span className={timeClass}>{time}</span>{" "}
            <span className="todou-action-item-sending">sending…</span>
          </>
        ) : (
          <>
            <CardLink
              slug={slug}
              number={issueNumber}
              hash={commentAnchor(comment.id)}
              hashScrollIntoView={false}
              state={returnState}
              className={timeClass}
            >
              {time}
            </CardLink>{" "}
            <EntryActionsMenu
              slug={slug}
              issueNumber={issueNumber}
              commentId={comment.id}
              body={comment.body}
              bodyRef={bodyRef}
              label="Comment actions"
              triggerRef={menuTrigger}
              // Inline, a middle-aligned box one line tall still pokes out of
              // the line box; the negative margin keeps it from counting.
              triggerClassName={clsx(
                "todou-action-item-menu",
                place === null
                  ? "-my-1 align-middle sm:my-0 sm:self-center"
                  : "self-center",
              )}
              onCloseAutoFocus={(e) => {
                if (!openingEditor.current) return;
                openingEditor.current = false;
                e.preventDefault();
                const input = editInput.current;
                if (input === null) return;
                input.focus();
                // An input's caret lands at the end; a textarea's at the start.
                input.setSelectionRange(input.value.length, input.value.length);
              }}
            >
              {mayEdit || mayHide || mayUnhide ? (
                <>
                  {mayEdit && (
                    <DropdownMenuItem
                      onSelect={() => {
                        openingEditor.current = true;
                        setDraft(comment.body);
                        setEditing(true);
                      }}
                    >
                      <PencilIcon />
                      Edit action
                    </DropdownMenuItem>
                  )}
                  {mayHide && (
                    <DropdownMenuItem
                      onSelect={() =>
                        // An action carries no component, so hiding one
                        // settles nothing and Undo gives all of it back.
                        setHidden.mutate({
                          ...target,
                          hidden: true,
                          undoable: true,
                        })
                      }
                    >
                      <EyeOffIcon />
                      Hide action
                    </DropdownMenuItem>
                  )}
                  {mayUnhide && (
                    <DropdownMenuItem
                      disabled={setHidden.isPending}
                      onSelect={() =>
                        setHidden.mutate({ ...target, hidden: false })
                      }
                    >
                      <EyeIcon />
                      Unhide action
                    </DropdownMenuItem>
                  )}
                  {mayEdit && (
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => setConfirmingDelete(true)}
                    >
                      <Trash2Icon />
                      Delete action…
                    </DropdownMenuItem>
                  )}
                </>
              ) : null}
            </EntryActionsMenu>
          </>
        )}
      </span>
      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={(next) => {
          setConfirmingDelete(next);
          // Same hand-back as a comment's: the item that opened this is gone.
          if (!next) requestAnimationFrame(() => menuTrigger.current?.focus());
        }}
        title="Delete this action?"
        description="It cannot be brought back — there is no trash for it."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate(target)}
      />
    </div>
  );
}
