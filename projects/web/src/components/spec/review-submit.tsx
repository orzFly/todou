import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { List, ListItem } from "@orz/ui/components/list";
import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  formatAnchorRange,
  type SpecReviewSubmitInput,
  type SpecReviewVerdict,
  TodouError,
} from "@todou/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "@/api/queries.ts";
import {
  invalidateSpecState,
  specQuery,
  useIsVersionPusher,
  useViewerApprovedCurrentRound,
} from "@/api/spec.ts";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import {
  type ReviewCompletion,
  useReviewCompletion,
} from "@/components/spec/use-review-completion.ts";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";
import { plural } from "@/lib/plural.ts";
import {
  confirmSubmittedSpecReviewDrafts,
  type SpecReviewDraft,
} from "@/lib/spec-drafts.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

const PUSHER_TITLE =
  "You pushed this version — its verdict has to come from someone else";

type LegacySubmit = {
  slug: string;
  issueNumber: number;
  version: number;
  verdict: SpecReviewVerdict;
  body?: string;
  comments: SpecReviewSubmitInput["comments"];
  completion: ReviewCompletion;
  submittedSummary: string;
  submittedDrafts: SpecReviewDraft[];
  onRefused: (error: unknown) => void;
};

function submitComments(
  drafts: SpecReviewDraft[],
): SpecReviewSubmitInput["comments"] {
  return drafts.map((draft) => ({
    anchor: {
      path: draft.anchor.path,
      version: draft.anchor.version,
      ...(draft.anchor.line_start !== null && draft.anchor.line_end !== null
        ? {
            line_start: draft.anchor.line_start,
            line_end: draft.anchor.line_end,
          }
        : {}),
      ...(draft.anchor.col_start !== null && draft.anchor.col_end !== null
        ? {
            col_start: draft.anchor.col_start,
            col_end: draft.anchor.col_end,
          }
        : {}),
    },
    body: draft.body,
  }));
}

/**
 * The atomic review form. Its text and request lifecycle live in the stable
 * spec session; this dialog may disappear without taking either with it.
 */
const NO_DRAFTS: ReadonlySet<string> = new Set();

export function ReviewSubmitDialog({
  slug,
  issueNumber,
  currentVersion,
  drafts,
  outdatedDraftIds = NO_DRAFTS,
  newerVersionLink,
  summary: controlledSummary,
  open,
  pendingVerdict: controlledPendingVerdict,
  onSummaryChange,
  onClose,
  onSubmit,
  onSubmitted,
}: {
  slug: string;
  issueNumber: number;
  currentVersion: number;
  drafts: SpecReviewDraft[];
  /** Drafts whose lines no longer read the same in this version. */
  outdatedDraftIds?: ReadonlySet<string>;
  /** Where to go once a push has made this version stale. */
  newerVersionLink?: ReactNode;
  summary?: string;
  open: boolean;
  pendingVerdict?: SpecReviewVerdict | null;
  onSummaryChange?: (summary: string) => void;
  onClose: () => void;
  /** `onRefused` with what came back, for the form to say. */
  onSubmit?: (
    verdict: SpecReviewVerdict,
    onRefused: (error: unknown) => void,
  ) => void;
  /** Compatibility seam for standalone dialog consumers and focused tests. */
  onSubmitted?: () => void;
}) {
  const [localSummary, setLocalSummary] = useState("");
  const [localVerdict, setLocalVerdict] = useState<SpecReviewVerdict | null>(
    null,
  );
  const editor = useRef<MarkdownEditorHandle>(null);
  const field = useRef<HTMLDivElement | null>(null);
  // An on-screen keyboard takes its room from the dialog, and so from the part
  // that scrolls: the box it came up for would be left under that part's edge.
  useEffect(() => {
    if (!open) return;
    const keepInView = () => {
      if (field.current?.contains(document.activeElement))
        field.current.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener(VIEWPORT_CHROME_EVENT, keepInView);
    return () => window.removeEventListener(VIEWPORT_CHROME_EVENT, keepInView);
  }, [open]);
  const refused = useRefusedSave({
    fields: ["body"],
    form: open ? currentVersion : null,
  });
  const localSubmitting = useRef(false);
  const refCompletion = useRefCompletion(slug, issueNumber);
  const queryClient = useQueryClient();
  const beginCompletion = useReviewCompletion(slug, issueNumber);
  const isPusher = useIsVersionPusher(slug, issueNumber, currentVersion);
  const approvedInCurrentRound = useViewerApprovedCurrentRound(
    slug,
    issueNumber,
    currentVersion,
  );
  const spec = useQuery(specQuery(slug, issueNumber)).data;
  // Behind the version under review is the cache lagging behind a push, not
  // a newer version having replaced it.
  const staleVersion =
    spec !== undefined &&
    spec !== null &&
    spec.current_version > currentVersion;
  // The cached status is the cached version's, which a version ahead of it
  // does not share.
  const withdrawn =
    spec?.current_version === currentVersion &&
    spec.review_status === "withdrawn";
  const summary = controlledSummary ?? localSummary;
  const latestSummary = useRef(summary);
  latestSummary.current = summary;
  const legacySubmit = useMutation({
    mutationFn: (input: LegacySubmit) =>
      api.submitSpecReview(input.slug, input.issueNumber, {
        version: input.version,
        verdict: input.verdict,
        ...(input.body === undefined ? {} : { body: input.body }),
        comments: input.comments,
      }),
    onSuccess: (result, input) => {
      confirmSubmittedSpecReviewDrafts(
        input.slug,
        input.issueNumber,
        input.submittedDrafts,
      );
      return input.completion.complete(result, () => {
        localSubmitting.current = false;
        if (input.completion.isCurrent()) {
          if (
            (editor.current?.getValue() ?? latestSummary.current) ===
            input.submittedSummary
          ) {
            setLocalSummary("");
            editor.current?.setValue("");
          }
          setLocalVerdict(null);
          onSubmitted?.();
        }
      });
    },
    onError: (error, input) => {
      if (error instanceof TodouError && error.status === 409) {
        void invalidateSpecState(queryClient, input.slug, input.issueNumber);
      }
      setLocalVerdict(null);
      localSubmitting.current = false;
      input.onRefused(error);
    },
  });
  const pendingVerdict =
    controlledPendingVerdict ?? (legacySubmit.isPending ? localVerdict : null);
  const pending = pendingVerdict !== null;
  const saysNothing = summary.trim() === "" && drafts.length === 0;
  // The buttons and submit guard share these conditions.
  const commentDisabled = pending || staleVersion || saysNothing;
  const verdictDisabled = pending || staleVersion || withdrawn || isPusher;
  const approveDisabled = verdictDisabled || approvedInCurrentRound;
  const outdatedCount = drafts.filter((draft) =>
    outdatedDraftIds.has(draft.id),
  ).length;
  const staleTitle = saysNothing
    ? `Spec v${currentVersion} is no longer current.`
    : `Spec v${currentVersion} is no longer current. Your review draft has been kept.`;
  const verdictTitle = staleVersion
    ? staleTitle
    : withdrawn
      ? "This spec has been withdrawn"
      : isPusher
        ? PUSHER_TITLE
        : undefined;
  const approveTitle =
    verdictTitle ??
    (approvedInCurrentRound
      ? "You already approved this spec in the current review round"
      : undefined);
  const commentTitle = staleVersion
    ? staleTitle
    : saysNothing
      ? "Write a summary or draft a comment first"
      : undefined;
  const submit = (verdict: SpecReviewVerdict) => {
    if (
      verdict === "comment"
        ? commentDisabled
        : verdict === "approve"
          ? approveDisabled
          : verdictDisabled
    )
      return;
    if (localSubmitting.current || wordUnfinished()) return;
    const sent = refused.sending();
    const onRefused = (error: unknown) =>
      refused.refuse(sent, "Couldn't submit the review", error);
    if (onSubmit !== undefined) {
      onSubmit(verdict, onRefused);
      return;
    }
    localSubmitting.current = true;
    setLocalVerdict(verdict);
    const submittedSummary =
      controlledSummary === undefined
        ? (editor.current?.getValue() ?? localSummary)
        : summary;
    const body = submittedSummary.trim();
    legacySubmit.mutate({
      slug,
      issueNumber,
      version: currentVersion,
      verdict,
      ...(body === "" ? {} : { body }),
      comments: submitComments(drafts),
      completion: beginCompletion(),
      submittedSummary,
      submittedDrafts: drafts.map((draft) => ({
        ...draft,
        anchor: { ...draft.anchor },
      })),
      onRefused,
    });
  };

  const summaryBox = refused.box("body");

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent
        // In the middle of what an on-screen keyboard leaves of the window
        // (T-1191): both values are zero without one, where this is where orz
        // puts a dialog and how high it lets it be.
        data-vv-follow=""
        className="top-[calc(50%+(var(--orz-vv-top,0px)-var(--orz-vv-bottom,0px))/2)] max-h-[calc(100dvh-2rem-var(--orz-vv-top,0px)-var(--orz-vv-bottom,0px))] sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          if (editor.current?.dismissCompletion() === true) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader className="min-w-0">
          <DialogTitle className="todou-review-submit-title min-w-0 [overflow-wrap:anywhere]">
            Finish review — spec v{currentVersion}
          </DialogTitle>
        </DialogHeader>
        {/* On a phone the buttons stay in view and what is over them scrolls.
            From `sm` up it is no box, and the dialog scrolls whole. */}
        <DialogBody className="todou-review-submit-body flex flex-col *:shrink-0 sm:contents">
          {staleVersion && (
            <p role="status">
              {staleTitle}
              {newerVersionLink ? <> {newerVersionLink}</> : null}
            </p>
          )}

          {/* Rows of one framed list, never a box apiece inside the dialog
              (orz's Surfaces, T-883); the scroller goes inside the frame. */}
          {drafts.length > 0 && (
            <List
              variant="collection"
              framed
              className="todou-review-submit-drafts min-w-0"
            >
              <ul className="max-h-48 overflow-y-auto [overflow-wrap:anywhere]">
                {drafts.map((draft) => (
                  <ListItem asChild key={draft.id}>
                    <li className="todou-review-submit-draft">
                      <span className="todou-review-submit-draft-anchor">
                        {draft.anchor.path}
                        {draft.anchor.line_start !== null &&
                          ` ${formatAnchorRange(draft.anchor)}`}{" "}
                        (v{draft.anchor.version}
                        {draft.anchor.line_start === null && ", file"})
                      </span>{" "}
                      {outdatedDraftIds.has(draft.id) && (
                        <>
                          <span className="todou-spec-tag">outdated</span>{" "}
                        </>
                      )}
                      <span className="todou-review-submit-draft-body">
                        {draft.body.split("\n")[0]}
                      </span>
                    </li>
                  </ListItem>
                ))}
              </ul>
            </List>
          )}
          <p className="todou-note todou-note--size-xs">
            {drafts.length === 0
              ? "No draft comments — this review carries the summary only."
              : outdatedCount === 0
                ? `${plural(drafts.length, "draft comment")} will be posted with this review.`
                : `${plural(drafts.length, "draft comment")} will be posted with this review; ${outdatedCount} no longer ${outdatedCount === 1 ? "matches" : "match"} v${currentVersion} and will be posted as outdated.`}
          </p>

          <div
            ref={(el) => {
              field.current = el;
              summaryBox(el);
            }}
          >
            <MarkdownEditor
              ref={editor}
              ariaLabel="Review summary"
              className="todou-review-submit-input max-h-48"
              initialValue={summary}
              ownerManagedDirty={controlledSummary !== undefined}
              onChange={(value) => {
                setLocalSummary(value);
                onSummaryChange?.(value);
                refused.edited("body");
              }}
              placeholder="Summary (markdown, optional)"
              extensions={refCompletion}
            />
            {refused.errorLine("body", "mt-1.5")}
          </div>
        </DialogBody>
        {refused.failures}

        {/* On a phone Approve has a line of its own, over the other two
            (T-1191): each is sent as it is pressed. */}
        <div className="todou-review-submit-actions grid min-w-0 grid-cols-2 sm:flex sm:justify-end">
          <Button
            variant="outline"
            className="hidden sm:inline-flex"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            variant="outline"
            className="todou-review-submit-verdict"
            disabled={commentDisabled}
            title={commentTitle}
            onClick={() => submit("comment")}
          >
            {pendingVerdict === "comment" ? "Submitting…" : "Comment"}
          </Button>
          <Button
            variant="outline"
            intent="danger"
            className="todou-review-submit-verdict"
            disabled={verdictDisabled}
            title={verdictTitle}
            onClick={() => submit("request_changes")}
          >
            {pendingVerdict === "request_changes"
              ? "Submitting…"
              : "Request changes"}
          </Button>
          <Button
            className="todou-review-submit-verdict order-first col-span-2 sm:order-none"
            disabled={approveDisabled}
            title={approveTitle}
            onClick={() => submit("approve")}
          >
            {pendingVerdict === "approve" ? "Submitting…" : "Approve"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
