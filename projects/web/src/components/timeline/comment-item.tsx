import { Button } from "@orz/ui/components/button";
import { Card, CardContent, CardHeader } from "@orz/ui/components/card";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { DropdownMenuItem } from "@orz/ui/components/dropdown-menu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MemberRole, TimelineComment } from "@todou/shared";
import { can, canOver, isAction, isHidden } from "@todou/shared";
import { clsx } from "clsx";
import { EyeOffIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { memo, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { api } from "@/api/queries.ts";
import { invalidateSearchRefQueries } from "@/api/search-refs.ts";
import {
  EntryActionsMenu,
  EntryHeaderActions,
  QUOTE_HOST,
  useTimeOpensMenu,
} from "@/components/issue/entry-actions-menu.tsx";
import {
  StagedFileTray,
  StagedFileUploadButton,
  useStagedFiles,
} from "@/components/issue/staged-files.tsx";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import {
  COMMENT_BODY,
  COMMENT_CARD_HEADER,
  COMMENT_SURFACE,
  CommentHeaderIdentity,
  CommentHeaderLine,
  CommentHeaderMeta,
  useCommentNamed,
} from "@/components/shared/comment-header-meta.tsx";
import { ImageTextContext } from "@/components/shared/external-image.tsx";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { RevisionHistory } from "@/components/shared/revision-history.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { ActionItem } from "@/components/timeline/action-item.tsx";
import {
  type HideSettles,
  useHideSettles,
} from "@/components/timeline/hide-settles.ts";
import { QuestionsCard } from "@/components/timeline/questions-card.tsx";
import { useQuoteTarget } from "@/components/timeline/quote-reply.tsx";
import { SpecCommentAnchorCard } from "@/components/timeline/spec-comment-card.tsx";
import { RunTime, useRunPlace } from "@/components/timeline/timeline-run.tsx";
import { useDiscardGuard } from "@/components/timeline/use-discard-guard.tsx";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";
import { useCommentImages } from "@/lib/external-content.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { focusBack, focusHome } from "@/lib/focus-keeper.ts";
import { IN_HAND } from "@/lib/in-hand.ts";
import { openInSight } from "@/lib/on-screen-keyboard.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";
import { type RefusedSave, useRefusedSave } from "@/lib/use-refused-save.tsx";

export type Viewer = {
  id: number;
  /** This reader's role in the project, null for a non-member. */
  role: MemberRole | null;
};

/**
 * What a comment write was aimed at, decided before its handler's first
 * `await` and carried through the mutation's variables. `Mutation.execute`
 * hands them to `fn` unchanged, so they survive the option swap a
 * route-param change performs on a mutation still pending — a closure's
 * `slug`/`issueNumber` do not, and a cross-project jump into a database
 * that reuses this comment id would overwrite the other card's comment.
 */
export type Target = { slug: string; issueNumber: number; commentId: number };

/** Mirror of the `comment.modify` gate: your own, or anyone's as an admin. */
export function canEditComment(
  viewer: Viewer | null | undefined,
  authorId: number,
): boolean {
  if (!viewer) return false;
  return canOver(viewer.role, "comment.modify", viewer.id === authorId);
}

/** Mirror of the `comment.hide` gate: a writer, whoever wrote the comment. */
export function canHideComment(viewer: Viewer | null | undefined): boolean {
  return can(viewer?.role ?? null, "comment.hide");
}

export type CommentItemProps = {
  slug: string;
  issueNumber: number;
  comment: TimelineComment;
  viewer?: Viewer | null;
  pending?: boolean;
};

/**
 * A timeline comment, drawn as what its kind says it is (T-575).
 *
 * Memoized because the timeline re-renders as it fills in on first load
 * (T-602), once per batch, and every comment already drawn would otherwise
 * render again each time.
 */
export const CommentItem = memo(function CommentItem(props: CommentItemProps) {
  return isAction(props.comment) ? (
    <ActionItem {...props} />
  ) : (
    <PlainCommentItem {...props} />
  );
});

/**
 * The three writes every timeline comment offers, with the invalidation they
 * share. Callbacks rather than state, because what a successful save closes
 * is the caller's own editor; `onSaved` gets the text as that editor held it.
 *
 * A hide sent with `undoable` raises "Comment hidden" or "Action hidden" with
 * Undo (T-858). The toast outlives the caller: a hidden comment folds away and
 * unmounts, and Undo still runs, because `MutationObserver.mutate` builds a
 * fresh mutation whatever is subscribed and the options' callbacks travel with
 * it.
 */
export function useCommentWrites({
  commentId,
  refused,
  onSaved,
  onDeleted,
  noun,
}: {
  commentId: number;
  /** Where a refused save is said: the caller's editor, its text the field. */
  refused: RefusedSave<"body">;
  onSaved: (typed: string) => void;
  onDeleted: () => void;
  noun: "comment" | "action";
}) {
  const queryClient = useQueryClient();
  const hiddenToast = noun === "comment" ? "Comment hidden" : "Action hidden";
  const invalidateComment = (target: Target) => {
    queryClient.invalidateQueries({
      queryKey: ["timeline", target.slug, target.issueNumber],
    });
    // A migrated comment may be cached under any historical address. The
    // mutation supplies only its current one, so recheck search targets.
    void invalidateSearchRefQueries(queryClient);
  };
  const save = useMutation({
    // The editor stays open for more typing, so a second save can follow
    // before the first is answered; in turn, or the older text could land last.
    scope: { id: `comment-body-${commentId}` },
    mutationFn: (
      vars: Target & { body: string; typed: string; onRefused?: () => void },
    ) =>
      api.updateComment(vars.slug, vars.issueNumber, vars.commentId, vars.body),
    onMutate: refused.sending,
    onSuccess: (_updated, vars) => {
      invalidateComment(vars);
      refused.clear();
      onSaved(vars.typed);
    },
    onError: (error, vars, sent) => {
      vars.onRefused?.();
      refused.refuse(sent, `Couldn't save the ${noun}`, error);
    },
  });
  const setHidden = useMutation({
    mutationFn: (vars: Target & { hidden: boolean; undoable?: boolean }) =>
      api.setCommentsHidden(vars.slug, vars.issueNumber, {
        hidden: vars.hidden,
        comment_ids: [vars.commentId],
      }),
    onSuccess: (_result, vars) => {
      invalidateComment(vars);
      if (!vars.hidden || !vars.undoable) return;
      toast(hiddenToast, {
        action: {
          label: "Undo",
          // The hide's own target: by now the page may show another card.
          onClick: () =>
            setHidden.mutate({ ...vars, hidden: false, undoable: false }),
        },
      });
    },
    onError: (error, vars) =>
      toastFailure(
        `Couldn't ${vars.hidden ? "hide" : "unhide"} the ${noun}`,
        error,
      ),
  });
  const remove = useMutation({
    mutationFn: (vars: Target) =>
      api.deleteComment(vars.slug, vars.issueNumber, vars.commentId),
    onSuccess: (_result, vars) => {
      onDeleted();
      return invalidateComment(vars);
    },
    onError: (error) => toastFailure(`Couldn't delete the ${noun}`, error),
  });
  return { save, setHidden, remove };
}

/** The confirmation's words, as the user chose them on T-858. */
function hideConfirmation(asks: HideSettles): {
  title: string;
  description: string;
  confirmLabel: string;
} {
  if (asks?.kind === "questions") {
    const noun = asks.count === 1 ? "question" : "questions";
    return {
      title: `Hide this comment and decline its ${asks.count} ${noun}?`,
      description:
        "Unhiding brings back only the comment: answers cannot be changed afterwards.",
      confirmLabel: "Hide and decline",
    };
  }
  // The only other thing a hide settles; `null` is never shown, since the
  // dialog opens only with something to settle.
  return {
    title: "Hide this comment and resolve its annotation?",
    description:
      "Unhiding brings back only the comment: a resolved annotation cannot be reopened.",
    confirmLabel: "Hide and resolve",
  };
}

/**
 * What a comment in a run shows only while it is pointed at (T-1161): its
 * `#comment-N`, and the pencil. Over the card's upper edge, in the room
 * between it and what stands above: in the corner they would take a third of
 * the first line from the words, or cover it.
 */
function CommentReach({
  slug,
  issueNumber,
  commentId,
  children,
}: {
  slug: string;
  issueNumber: number;
  commentId: number;
  children: ReactNode;
}) {
  const returnState = useReturnLinkState();
  const anchor = commentAnchor(commentId);
  const named = useCommentNamed(slug, issueNumber, commentId);
  return (
    <div
      className="todou-comment-reach absolute -top-3.5 right-2 z-1 flex items-center max-md:hidden"
      data-named={named ? "" : undefined}
      data-testid="comment-reach"
    >
      <CardLink
        slug={slug}
        number={issueNumber}
        hash={anchor}
        // The timeline lands on it: useTimelineAnchor.
        hashScrollIntoView={false}
        state={returnState}
        className="todou-comment-reach-id select-all"
      >{`#${anchor}`}</CardLink>
      {children}
    </div>
  );
}

function PlainCommentItem({
  slug,
  issueNumber,
  comment,
  viewer = null,
  pending = false,
}: CommentItemProps) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingHide, setConfirmingHide] = useState(false);
  // Kept apart from `confirmingHide` so the dialog keeps its words while it
  // fades out: the refetch after the hide turns `settles` to null.
  const [hideAsks, setHideAsks] = useState<HideSettles>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const editorName = `comment-${comment.id}`;
  const bodyRef = useRef<HTMLDivElement>(null);
  const quoteRef = useQuoteTarget(comment.body, bodyRef);
  // One still being sent has an id of this page's own making.
  const images = useCommentImages(slug, issueNumber, pending ? null : comment);
  const place = useRunPlace();
  const returnState = useReturnLinkState();
  // The head of the run says who wrote it (T-1161).
  const nameless = place !== null;
  const timeOpensMenu = useTimeOpensMenu();
  const editor = useRef<MarkdownEditorHandle>(null);
  const [uploading, setUploading] = useState(false);
  const staging = useStagedFiles();
  const refCompletion = useRefCompletion(slug, issueNumber);
  const target: Target = { slug, issueNumber, commentId: comment.id };
  const mayHide = canHideComment(viewer) && !isHidden(comment);
  const mayEdit = canEditComment(viewer, comment.author.id);
  const mayDelete = canEditComment(viewer, comment.author.id);
  const settles = useHideSettles(
    slug,
    issueNumber,
    comment,
    mayHide && !pending,
  );
  const refused = useRefusedSave({
    fields: ["body"],
    form: editing ? "body" : null,
  });
  const { save, setHidden, remove } = useCommentWrites({
    commentId: comment.id,
    refused,
    onSaved: (typed) => {
      discard.saved(typed);
    },
    onDeleted: () => setConfirmingDelete(false),
    noun: "comment",
  });

  const discard = useDiscardGuard({
    editor,
    original: comment.body,
    close: () => {
      staging.discard();
      setEditing(false);
    },
    closeSaved: () => {
      staging.clear();
      setEditing(false);
    },
  });

  function toggleEditor() {
    if (editing) {
      discard.requestClose();
      return;
    }
    // The editor mounts fresh off comment.body each time edit mode opens, so
    // an abandoned draft never survives into the next one.
    staging.discard();
    setEditing(true);
  }

  /** The menu's Edit opens and never closes: it is not the pencil's toggle. */
  function openEditor() {
    if (!editing) openInSight(() => flushSync(toggleEditor));
  }

  async function handleSave() {
    if (uploading || wordUnfinished()) return;
    const body = (editor.current?.getValue() ?? comment.body).trimEnd();
    // `target` was read during render, before any of this: the upload below is
    // a real request, and by the time it answers the page may be showing
    // another card, whose comment of the same id this PATCH would overwrite.
    let full = body;
    if (staging.pending(body)) {
      const sent = refused.sending();
      setUploading(true);
      try {
        full = await staging.resolve(body, target.slug, target.issueNumber);
      } catch (error) {
        refused.refuse(sent, "Couldn't upload the files", error);
        return;
      } finally {
        setUploading(false);
      }
    }
    save.mutate({
      ...target,
      body: full,
      typed: body,
      onRefused: staging.keepUploaded(),
    });
  }

  const edited = comment.edited_at && (
    <RevisionHistory
      label="comment"
      editedAt={comment.edited_at}
      filename="comment.md"
      queryKey={["revisions", slug, issueNumber, "comment", comment.id]}
      fetchRevisions={() =>
        api.getCommentRevisions(slug, issueNumber, comment.id)
      }
    />
  );
  const sending = pending && (
    <span className="todou-note todou-note--size-ui-sm">sending…</span>
  );
  // Both a mark and the way back: a reader who got here through a Reveal
  // sees at once that this one is put away, and the same button restores it
  // for everybody. Unreadable without the capability, but still shown — the
  // mark is the point, and it is not a secret.
  const unhide = isHidden(comment) && (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="unhide comment"
      disabled={!canHideComment(viewer) || setHidden.isPending}
      onClick={() => setHidden.mutate({ ...target, hidden: false })}
    >
      <EyeOffIcon />
    </Button>
  );
  const pencil = mayEdit && (
    // Below the breakpoint the menu has it (T-696).
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="edit comment"
      onClick={editing ? toggleEditor : openEditor}
      {...focusHome(editorName)}
    >
      <PencilIcon />
    </Button>
  );
  const menu = (
    <EntryActionsMenu
      slug={slug}
      issueNumber={issueNumber}
      commentId={comment.id}
      body={comment.body}
      bodyRef={bodyRef}
      label="Comment actions"
      time={
        timeOpensMenu ? (
          <RunTime at={comment.created_at} place={place} />
        ) : undefined
      }
      triggerRef={menuTrigger}
      edit={
        mayEdit
          ? {
              open: openEditor,
              always: nameless,
              name: editorName,
            }
          : undefined
      }
    >
      {mayHide || mayDelete ? (
        <>
          {mayHide && (
            <DropdownMenuItem
              onSelect={() => {
                if (settles === null) {
                  setHidden.mutate({
                    ...target,
                    hidden: true,
                    undoable: true,
                  });
                  return;
                }
                setHideAsks(settles);
                setConfirmingHide(true);
              }}
            >
              <EyeOffIcon />
              {settles === null ? "Hide comment" : "Hide comment…"}
            </DropdownMenuItem>
          )}
          {mayDelete && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setConfirmingDelete(true)}
            >
              <Trash2Icon />
              Delete comment…
            </DropdownMenuItem>
          )}
        </>
      ) : null}
    </EntryActionsMenu>
  );

  return (
    <article
      // Anchor target for #comment-<id> permalinks; pending comments have
      // no server id yet, so they never claim an anchor.
      id={pending ? undefined : commentAnchor(comment.id)}
      className={clsx(COMMENT_SURFACE, nameless && "relative")}
      data-comment-id={comment.id}
      data-pending={pending ? "" : undefined}
    >
      {nameless && !pending && (
        <CommentReach
          slug={slug}
          issueNumber={issueNumber}
          commentId={comment.id}
        >
          {pencil}
        </CommentReach>
      )}
      <Card className={nameless && !editing ? "flow-root" : undefined}>
        {nameless ? (
          // In the first line of the words rather than on one of its own; an
          // editor is a box, and would stand beside it down its whole height.
          // Over the words, or a picture and a quote, which are placed, are
          // drawn on it and take its presses (T-1230).
          <div
            className={clsx(
              "todou-comment-corner relative z-1 flex items-center",
              editing ? "justify-end" : "float-right",
            )}
            data-testid="comment-corner"
          >
            {edited}
            {pending ? (
              <>
                {sending}
                <RunTime at={comment.created_at} place={place} />
              </>
            ) : (
              <>
                <span className="todou-comment-actions flex shrink-0 items-center">
                  {unhide}
                  {menu}
                </span>
                {!timeOpensMenu && (
                  <CardLink
                    slug={slug}
                    number={issueNumber}
                    hash={commentAnchor(comment.id)}
                    hashScrollIntoView={false}
                    state={returnState}
                    className="todou-comment-corner-time whitespace-nowrap"
                  >
                    <RunTime at={comment.created_at} place={place} />
                  </CardLink>
                )}
              </>
            )}
          </div>
        ) : (
          <CardHeader className={COMMENT_CARD_HEADER}>
            <CommentHeaderLine>
              <CommentHeaderIdentity>
                <UserChip user={comment.author} hung />
                {/* The pill the event row and the revision list draw, drawn the
                same way here. T-435 put the model name on the header's
                baseline instead, and a name on a baseline inside a box of
                fixed height is a name that moves against its own pill: it sat
                1px below the pill's top edge and 4.72px above its bottom one,
                where the other two rows hold it centred. The text decides
                where its box goes, never the other way round (T-487). */}
                <AgentContextBadge
                  context={comment.agent_context}
                  className="self-center"
                />
                {edited}
              </CommentHeaderIdentity>
              {pending ? (
                <CommentHeaderMeta createdAt={comment.created_at}>
                  {sending}
                </CommentHeaderMeta>
              ) : (
                <CommentHeaderMeta
                  comment={{ slug, issueNumber, id: comment.id }}
                  createdAt={comment.created_at}
                  timed={!timeOpensMenu}
                >
                  <EntryHeaderActions
                    className="todou-comment-actions"
                    mark={unhide}
                    pencil={pencil}
                    menu={menu}
                  />
                </CommentHeaderMeta>
              )}
            </CommentHeaderLine>
          </CardHeader>
        )}
        <CardContent className={COMMENT_BODY}>
          {/* Spec anchors render ABOVE the body: they are the context the
            comment is about (GitHub review-comment layout, T-23). */}
          {!pending && comment.component?.type === "spec_comment" && (
            <SpecCommentAnchorCard
              slug={slug}
              issueNumber={issueNumber}
              commentId={comment.id}
              component={comment.component}
              resolvedAt={comment.resolved_at}
              canResolve={can(viewer?.role ?? null, "spec.resolve")}
            />
          )}
          {editing ? (
            <div
              ref={refused.box("body")}
              className="todou-comment-editor"
              {...focusBack(editorName)}
              {...IN_HAND}
            >
              <MarkdownEditor
                ref={editor}
                autoFocus
                ownerManagedDirty
                initialValue={comment.body}
                ariaLabel="Edit comment"
                className="todou-comment-editor-input"
                placeholder="Edit comment… (paste or drop files)"
                extensions={refCompletion}
                staging={staging.editor}
                onChange={() => refused.edited("body")}
                onSubmit={() => void handleSave()}
                onCancel={discard.requestClose}
              />
              {refused.errorLine("body")}
              <StagedFileTray
                staged={staging.staged}
                onRemove={staging.remove}
                disabled={uploading}
              />
              {refused.failures}
              <div className="todou-comment-editor-actions flex justify-end">
                <StagedFileUploadButton
                  onFiles={staging.stage}
                  disabled={uploading}
                  label="Attach files"
                  className="mr-auto"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={discard.requestClose}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={uploading}
                  onClick={() => void handleSave()}
                >
                  {uploading ? "Uploading…" : "Save"}
                </Button>
              </div>
            </div>
          ) : (
            <div ref={quoteRef}>
              <MarkdownView
                source={images}
                slug={slug}
                issueNumber={issueNumber}
                host={QUOTE_HOST}
              >
                {comment.body}
              </MarkdownView>
            </div>
          )}
          {/* The component slot renders after the body and is immutable, so
            it stays put while the body above is edited. */}
          {!pending && !editing && comment.component?.type === "questions" && (
            <ImageTextContext.Provider value={images}>
              <QuestionsCard
                slug={slug}
                issueNumber={issueNumber}
                commentId={comment.id}
                component={comment.component}
                canAnswer={can(viewer?.role ?? null, "question.answer")}
              />
            </ImageTextContext.Provider>
          )}
        </CardContent>
        <ConfirmDialog
          open={confirmingDelete}
          onOpenChange={(next) => {
            setConfirmingDelete(next);
            // Radix hands focus back to the menu item that opened this, and
            // that item is gone — so it lands on <body>. The frame puts this
            // after radix's own restore; a synchronous focus loses to it.
            if (!next)
              requestAnimationFrame(() => menuTrigger.current?.focus());
          }}
          title="Delete this comment?"
          description={
            <>
              The comment is erased and cannot be brought back — comments have
              no trash the way issues do, and the edit history goes with it. To
              take it off the page while keeping it readable, use{" "}
              <strong>Hide</strong> instead.
            </>
          }
          confirmLabel="Delete"
          destructive
          pending={remove.isPending}
          onConfirm={() => remove.mutate(target)}
        />
        <ConfirmDialog
          open={confirmingHide}
          onOpenChange={(next) => {
            setConfirmingHide(next);
            // The same hand-back as the delete dialog's, for the same reason.
            if (!next)
              requestAnimationFrame(() => menuTrigger.current?.focus());
          }}
          {...hideConfirmation(hideAsks)}
          destructive
          pending={setHidden.isPending}
          // No `undoable`: what this hide settles is exactly what Undo could
          // not give back.
          onConfirm={() =>
            setHidden.mutate(
              { ...target, hidden: true },
              { onSuccess: () => setConfirmingHide(false) },
            )
          }
        />
        {discard.dialog}
      </Card>
    </article>
  );
}
