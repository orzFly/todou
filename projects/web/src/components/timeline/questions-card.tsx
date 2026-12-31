import { Button } from "@orz/ui/components/button";
import { ModuleMarker } from "@orz/ui/components/card";
import { Checkbox } from "@orz/ui/components/checkbox";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { Frame, FrameBar } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Label } from "@orz/ui/components/label";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { Timestamp } from "@orz/ui/components/timestamp";
import {
  TITLE_KEEP_CHARS,
  ToolbarButton,
  ToolbarFocusable,
  ToolbarItem,
  ToolbarItemText,
  ToolbarLabel,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import {
  holdRevealed,
  revealBlock,
  useOwnHold,
} from "@orz/ui/hooks/scroll-insets";
import { PortalContainerContext } from "@orz/ui/lib/portal-container";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { sel } from "@orz/ui/names";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AnsweredComment,
  IssueQuestionsItem,
  Question,
  QuestionAnswer,
  QuestionAnswerInput,
  QuestionSettlement,
  QuestionsComponent,
} from "@todou/shared";
import { answerRecordOf, TodouError } from "@todou/shared";
import { clsx } from "clsx";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleSlashIcon,
  MessageCircleQuestionMarkIcon,
  PictureInPicture2Icon,
} from "lucide-react";
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { api } from "@/api/queries.ts";
import { questionsQuery } from "@/api/questions.ts";
import { ImageTextContext } from "@/components/shared/external-image.tsx";
import { MarkdownEditor } from "@/components/shared/markdown-editor.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { useSayDone } from "@/components/shared/next-waiting.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { WholeParagraphsBlock } from "@/components/shared/whole-paragraphs.tsx";
import type { Target } from "@/components/timeline/comment-item.tsx";
import { useOpenQuestions } from "@/components/timeline/open-questions.tsx";
import { useTimelineSettlement } from "@/components/timeline/timeline-answers.tsx";
import { dropDraft, questionsDraftKey, readDraft } from "@/lib/drafts.ts";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { IN_HAND } from "@/lib/in-hand.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";
import { documentPip, useDocumentPip } from "@/lib/use-document-pip.ts";
import { useKeptDraft } from "@/lib/use-kept-draft.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

type Draft = { selected: Set<number>; other: string; declined: boolean };

const emptyDraft = (): Draft => ({
  selected: new Set(),
  other: "",
  declined: false,
});

const resolved = (d: Draft): boolean =>
  d.selected.size > 0 || d.other.trim() !== "" || d.declined;

/** A draft as `localStorage` keeps it: the set as an array. */
type StoredDraft = { selected: number[]; declined: boolean; other: string };

/**
 * The unsubmitted answers this browser kept for one question comment
 * (T-800), laid over a blank form: a key the comment no longer asks is
 * dropped, an option index it no longer has is too.
 */
function restoredDrafts(
  commentId: number,
  component: QuestionsComponent,
): Record<string, Draft> {
  const stored =
    readDraft<Record<string, StoredDraft>>(questionsDraftKey(commentId)) ?? {};
  return Object.fromEntries(
    component.questions.map((q) => {
      const kept = stored[q.key];
      if (kept === undefined || typeof kept !== "object") {
        return [q.key, emptyDraft()];
      }
      const selected = Array.isArray(kept.selected)
        ? kept.selected.filter(
            (i) => Number.isInteger(i) && i >= 0 && i < q.options.length,
          )
        : [];
      return [
        q.key,
        {
          selected: new Set(q.multiple ? selected : selected.slice(0, 1)),
          declined: kept.declined === true && selected.length === 0,
          other: typeof kept.other === "string" ? kept.other : "",
        },
      ];
    }),
  );
}

/** The answers begun, as they are stored; null where none is. */
function begun(
  drafts: Record<string, Draft>,
): Record<string, StoredDraft> | null {
  const entries = Object.entries(drafts).filter(
    ([, d]) => d.selected.size > 0 || d.declined || d.other !== "",
  );
  if (entries.length === 0) return null;
  return Object.fromEntries(
    entries.map(([key, d]) => [
      key,
      { selected: [...d.selected], declined: d.declined, other: d.other },
    ]),
  );
}

/**
 * The submission's payload, assembled at the `mutate()` call rather than
 * by the mutation itself. `drafts` is component state and does not reset
 * when the card under it is swapped, while `component` is a prop that
 * does — read together at the wrong moment they pair the new card's keys
 * with empty answers, and a sealed target would deliver that to the old
 * card accurately.
 *
 * `force` (T-517) sends each still-unresolved question as a decline — the
 * answer hiding the comment would give it. Only genuinely unanswered
 * questions take that branch: a resolved draft never holds a selection
 * beside its decline (`toggleDecline` clears one), and one holding nothing
 * but whitespace in "other" is unresolved, so its stray text is dropped
 * rather than sent.
 */
const answersOf = (
  drafts: Record<string, Draft>,
  component: QuestionsComponent,
  force = false,
): QuestionAnswerInput[] =>
  component.questions.map((q) => {
    const d = drafts[q.key] ?? emptyDraft();
    if (force && !resolved(d)) {
      return { key: q.key, selected: [], declined: true };
    }
    return {
      key: q.key,
      selected: [...d.selected].sort((a, b) => a - b),
      ...(d.other.trim() === "" ? {} : { other: d.other }),
      declined: d.declined,
    };
  });

type SubmitVars = Target & { answers: QuestionAnswerInput[] };

/**
 * A drag that selects text inside a row still fires the row's click (measured
 * on Chromium 151), so copying an option's text would answer the question.
 * The selection is already built by the time the handler runs; a plain click
 * leaves it collapsed, even when the page had a stale selection elsewhere.
 * The row's own document, not this one: popped out (T-530), the drag selects
 * inside the floating window.
 */
function selectingInside(row: HTMLElement): boolean {
  const sel = row.ownerDocument.getSelection();
  return (
    sel !== null &&
    !sel.isCollapsed &&
    sel.focusNode !== null &&
    row.contains(sel.focusNode)
  );
}

/**
 * Markdown that sits inside an option row: kill the paragraph margins.
 * Those rows are horizontal flex, so whichever item holds markdown carries
 * `flex-1` — a code fence has no intrinsic width of its own, see `CodeBlock`.
 */
function InlineMarkdown({
  slug,
  issueNumber,
  children,
  className = "",
}: {
  slug: string;
  issueNumber: number;
  /** created_at of the content this text belongs to (T-80 time cutoff). */
  children: string;
  className?: string;
}) {
  // The comment's: one Load lets in its body and everything asked under it.
  const source = useContext(ImageTextContext);
  return (
    <div
      className={`min-w-0 [&_.orz-markdown>.orz-markdown-paragraph]:m-0 [&_.orz-markdown>p]:m-0 ${className}`}
    >
      <MarkdownView source={source} slug={slug} issueNumber={issueNumber}>
        {children}
      </MarkdownView>
    </div>
  );
}

/**
 * The `/questions` item's verdict in the shape the other two sources carry:
 * the comment id moves inside the record, the fields are otherwise the same.
 */
function settlementOf(
  item: IssueQuestionsItem | undefined,
): QuestionSettlement | null {
  if (item?.answer) {
    return {
      kind: "answered",
      answer: { comment_id: item.comment_id, ...item.answer },
    };
  }
  if (item?.withdrawal) {
    return {
      kind: "withdrawn",
      withdrawal: { comment_id: item.comment_id, ...item.withdrawal },
    };
  }
  return null;
}

/**
 * The interactive tail of a question comment (T-19). One submission covers
 * every question and is final — answered and withdrawn cards render
 * read-only.
 *
 * The settlement comes from three sources in order (T-365): the loaded
 * timeline's `question_answered` or `question_withdrawn` event, this
 * mount's own submission, and only then `/questions`. A card none of them
 * settles yet renders the neutral state — "unknown" is not "unanswered",
 * and the warning-tinted form asserts the latter.
 *
 * `canAnswer` is the `question.answer` gate (T-1092), and decides only how an
 * open card is drawn: how it was settled is everybody's to read.
 */
export function QuestionsCard({
  slug,
  issueNumber,
  commentId,
  component,
  canAnswer,
}: {
  slug: string;
  issueNumber: number;
  commentId: number;
  component: QuestionsComponent;
  canAnswer: boolean;
}) {
  const fromTimeline = useTimelineSettlement(commentId);
  const [submitted, setSubmitted] = useState<AnsweredComment | null>(null);
  const established: QuestionSettlement | null =
    fromTimeline ??
    (submitted === null ? null : { kind: "answered", answer: submitted });
  const status = useQuery({
    ...questionsQuery(slug, issueNumber),
    // Sent only when the timeline and this mount's own submission both
    // prove nothing — commonly the settlement is already in the loaded
    // window, and then this request never goes out.
    enabled: established === null,
  });
  const settlement =
    established ??
    settlementOf(status.data?.items.find((i) => i.comment_id === commentId));
  // Answered or withdrawn, by anyone: a kept draft is never shown again.
  const settled = settlement !== null;
  useEffect(() => {
    if (settled) dropDraft(questionsDraftKey(commentId));
  }, [settled, commentId]);

  if (settlement) {
    const hasDescriptions = component.questions.some((q) =>
      q.options.some((o) => o.description !== undefined),
    );
    return (
      <SettledCard
        slug={slug}
        issueNumber={issueNumber}
        component={component}
        settlement={settlement}
        hasDescriptions={hasDescriptions}
      />
    );
  }
  if (status.isSuccess && !canAnswer) {
    return (
      <ReadOnlyQuestions
        slug={slug}
        issueNumber={issueNumber}
        component={component}
      />
    );
  }
  if (status.isSuccess) {
    return (
      <AnswerForm
        slug={slug}
        issueNumber={issueNumber}
        commentId={commentId}
        component={component}
        onAnswered={(record) => {
          if (record.comment_id === commentId) setSubmitted(record);
        }}
      />
    );
  }
  // Neutral: the verdict is not established. The answered card's frame
  // and its read-only rows say exactly that much and nothing more; the
  // lid's words — the one cell whose content the verdict decides — wait as
  // a skeleton, and the failure is named below when /questions failed.
  return (
    <Frame className="todou-questions-card">
      <QuestionsLid>
        {!status.isError && (
          <DelayedSkeleton>
            <Skeleton className="todou-page-skeleton-verdict w-36" />
          </DelayedSkeleton>
        )}
      </QuestionsLid>
      <WholeParagraphsBlock className="todou-questions-card-body">
        {component.questions.map((q) => (
          <AnsweredQuestion
            key={q.key}
            slug={slug}
            issueNumber={issueNumber}
            question={q}
            known={false}
          />
        ))}
        {status.isError && (
          <LoadFailure
            message="Couldn't load answer status."
            detail={status.error.message}
            onRetry={() => status.refetch()}
            retrying={status.isFetching}
            size="xs"
          />
        )}
      </WholeParagraphsBlock>
    </Frame>
  );
}

/** The box's lid: the questions' marker, how they stand, then `action`. */
function QuestionsLid({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <FrameBar aria-label="Questions">
      <ToolbarItem flex keepChars={TITLE_KEEP_CHARS} className="gap-2">
        <ModuleMarker icon={<MessageCircleQuestionMarkIcon />} />
        {children}
      </ToolbarItem>
      {action}
    </FrameBar>
  );
}

/**
 * An answered or withdrawn card: the same frame and read-only rows.
 * A withdrawn card's rows stay neutral (`known={false}`), since nobody
 * picked anything, and only the lid says what became of the questions.
 */
function SettledCard({
  slug,
  issueNumber,
  component,
  settlement,
  hasDescriptions,
}: {
  slug: string;
  issueNumber: number;
  component: QuestionsComponent;
  settlement: QuestionSettlement;
  hasDescriptions: boolean;
}) {
  const [showDescriptions, setShowDescriptions] = useState(false);
  const answer = settlement.kind === "answered" ? settlement.answer : null;
  const { actor, created_at } =
    settlement.kind === "answered" ? settlement.answer : settlement.withdrawal;
  const reason =
    settlement.kind === "withdrawn" ? settlement.withdrawal.reason : null;
  return (
    <Frame className="todou-questions-card">
      <QuestionsLid
        action={
          hasDescriptions && (
            <ToolbarButton
              aria-expanded={showDescriptions}
              onClick={() => setShowDescriptions((v) => !v)}
            >
              {showDescriptions ? <ChevronUpIcon /> : <ChevronDownIcon />}
              <ToolbarLabel>
                {showDescriptions
                  ? "Hide option descriptions"
                  : "Show option descriptions"}
              </ToolbarLabel>
            </ToolbarButton>
          )
        }
      >
        {/* The words truncate, so they clip. The chip sits in a box one line
            tall, so it cannot stretch the line and lift these words off the
            baseline of the button label beside them; it overhangs that box by
            1px, and its focus ring by more. `py-1.5` moves the clip out past
            both, and `-my-1.5` gives the 6px back so the lid keeps its
            height. */}
        <ToolbarItemText className="-my-1.5 py-1.5">
          <span className="todou-emphasis">
            {settlement.kind === "answered" ? "Answered by" : "Withdrawn by"}
          </span>{" "}
          <span className="me-1 inline-flex h-lh items-center align-top">
            <UserChip user={actor} compact />
          </span>{" "}
          <SettledAt at={created_at} />
        </ToolbarItemText>
      </QuestionsLid>
      <WholeParagraphsBlock className="todou-questions-card-body">
        {component.questions.map((q) => (
          <AnsweredQuestion
            key={q.key}
            slug={slug}
            issueNumber={issueNumber}
            question={q}
            record={answer?.answers.find((a) => a.key === q.key)}
            showDescriptions={showDescriptions}
            known={answer !== null}
          />
        ))}
        {/* Literal text, as the reason was written: no refs, no markdown. */}
        {reason !== null && (
          <p className="todou-questions-card-note wrap-anywhere">— {reason}</p>
        )}
      </WholeParagraphsBlock>
    </Frame>
  );
}

function SettledAt({ at }: { at: string }) {
  return <Timestamp value={at} className="whitespace-nowrap" />;
}

/**
 * The lid's words on an open card: whom it waits for, and for how much. Once
 * one of several is answered, how many are (T-1183), which a screen reader is
 * told as it changes.
 */
function OpenTitle({
  children,
  component,
  answered = 0,
}: {
  children: string;
  component: QuestionsComponent;
  answered?: number;
}) {
  const count = component.questions.length;
  return (
    <ToolbarItemText>
      <span className="todou-emphasis">{children}</span>
      {" · "}
      <span role="status">
        {count === 1
          ? "1 question"
          : answered === 0
            ? `${count} questions`
            : `${answered} of ${count} answered`}
      </span>
    </ToolbarItemText>
  );
}

/**
 * An open card for a reader who may not answer it (T-1092): everything the
 * form asks, with nothing in it to press. No warning tint, which is for whom
 * the card waits on, and not reported to the page as open: the floating
 * Comment button stands aside for a reader about to answer, and commenting is
 * what this one can do. A draft this browser kept from when they could is
 * neither read nor dropped.
 */
function ReadOnlyQuestions({
  slug,
  issueNumber,
  component,
}: {
  slug: string;
  issueNumber: number;
  component: QuestionsComponent;
}) {
  return (
    <Frame className="todou-questions-card @container mt-1">
      <QuestionsLid>
        <OpenTitle component={component}>Awaiting an answer</OpenTitle>
      </QuestionsLid>
      <WholeParagraphsBlock className="todou-questions-card-body todou-questions-card-body--kind-form">
        {component.questions.map((q) => (
          <QuestionForm
            key={q.key}
            slug={slug}
            issueNumber={issueNumber}
            question={q}
            draft={BLANK}
          />
        ))}
      </WholeParagraphsBlock>
    </Frame>
  );
}

/** The draft of a question nobody here is answering. */
const BLANK = emptyDraft();

function AnswerForm({
  slug,
  issueNumber,
  commentId,
  component,
  onAnswered,
}: {
  slug: string;
  issueNumber: number;
  commentId: number;
  component: QuestionsComponent;
  /** Fed the POST's own event, so the answered screen is immediate. */
  onAnswered: (record: AnsweredComment) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    restoredDrafts(commentId, component),
  );
  // Kept across a reload, dropped once nothing is picked or written (T-800).
  // It answers for the Other boxes too, which are editors: a second word from
  // them would be that their text is lost.
  const answers = useMemo(() => begun(drafts), [drafts]);
  const latest = useRef(drafts);
  const kept = useKeptDraft(questionsDraftKey(commentId), answers, () =>
    begun(latest.current),
  );
  const queryClient = useQueryClient();
  const target: Target = { slug, issueNumber, commentId };
  const sayDone = useSayDone(slug, issueNumber);
  const refused = useRefusedSave({ fields: [] });
  const submit = useMutation({
    mutationFn: (vars: SubmitVars) =>
      api.submitAnswers(vars.slug, vars.issueNumber, vars.commentId, {
        answers: vars.answers,
      }),
    onMutate: ({ answers }) => ({
      sent: refused.sending(),
      say: sayDone({ answered: answers.length }),
    }),
    onSuccess: (result, vars, { say }) => {
      const count = vars.answers.length;
      // The card says it by itself, so only with a card to go on to.
      say(`Answered ${count} ${count === 1 ? "question" : "questions"}`, {
        alone: false,
      });
      if (vars.commentId === commentId) kept.drop();
      else dropDraft(questionsDraftKey(vars.commentId));
      const record = answerRecordOf(result);
      if (record !== null) onAnswered(record);
      for (const key of [
        ["questions", vars.slug, vars.issueNumber],
        ["timeline", vars.slug, vars.issueNumber],
        ["issue", vars.slug, vars.issueNumber],
        ["issues", vars.slug],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: (error, vars, context) => {
      const failure = "Couldn't submit the answers";
      // A conflict means someone answered or withdrew first; show which. That
      // takes the form's place, so nothing can be said in it.
      if (error instanceof TodouError && error.status === 409) {
        toastFailure(failure, error);
      } else {
        refused.refuse(context?.sent, failure, error);
      }
      queryClient.invalidateQueries({
        queryKey: ["questions", vars.slug, vars.issueNumber],
      });
    },
  });

  // On their way they are kept too, but whether they arrive is not known yet.
  useDirtySource(() => submit.isPending);

  const patch = (key: string, update: (d: Draft) => Draft) => {
    latest.current = {
      ...latest.current,
      [key]: update(latest.current[key] ?? emptyDraft()),
    };
    setDrafts(latest.current);
  };

  const openCount = component.questions.filter(
    (q) => !resolved(drafts[q.key] ?? emptyDraft()),
  ).length;
  const complete = openCount === 0;
  const blocked = !complete || submit.isPending;
  const [forcing, setForcing] = useState(false);

  // The gated submit's one remaining job: point at the first question this
  // reader has not answered. A native `disabled` button cannot take even
  // that — the browser drops the click before any handler runs — so the
  // button carries aria-disabled and the handler is what refuses. The
  // lookup stays inside this card's own element: auto-keys (`q1`) repeat
  // across comments, and a document-wide query would land on whichever
  // question card rendered first.
  const root = useRef<HTMLDivElement>(null);
  // The card's element on this page — the form, or the note standing in for
  // it while it is popped out — for the floating Comment to stand aside over.
  const [onPage, setOnPage] = useState<HTMLElement | null>(null);
  const { register } = useOpenQuestions();
  useEffect(
    () => (onPage === null ? undefined : register(onPage)),
    [onPage, register],
  );
  const keepHold = useOwnHold();
  // Popped out (T-530), the form is the floating window's whole content.
  // Its subtree remounts on every move, the Other editors included, so
  // anything a move must keep belongs in `drafts`, which stays here. The
  // window closes with this component — submitting swaps the card to its
  // answered state.
  const pip = useDocumentPip();
  const firstOpen = () => {
    const q = component.questions.find(
      (x) => !resolved(drafts[x.key] ?? emptyDraft()),
    );
    const row =
      q &&
      root.current?.querySelector<HTMLElement>(
        `[data-question-key="${q.key}"]`,
      );
    if (!row) return;
    revealBlock(row);
    // The hold keeps the row in place while this page reflows; the floating
    // window has no timeline loading around it.
    if (!pip.window) keepHold(holdRevealed(row, document.body));
  };
  const popOut = () => {
    const rect = root.current?.getBoundingClientRect();
    // Padding around the form inside the window, as `p-3` below.
    const pad = 24;
    pip
      .open({
        width: Math.round(Math.min((rect?.width ?? 480) + pad, 480)),
        height: Math.round(Math.min((rect?.height ?? 640) + pad, 720)),
      })
      .catch((error: unknown) =>
        toastFailure("Couldn't open the floating window", error),
      );
  };

  const form = (
    <Frame
      ref={(element: HTMLDivElement | null) => {
        root.current = element;
        if (!pip.window) setOnPage(element);
      }}
      intent="warning"
      className="todou-questions-card @container"
      {...(answers === null ? {} : IN_HAND)}
    >
      <QuestionsLid
        action={
          !pip.window &&
          documentPip() && (
            <ToolbarButton
              aria-label="Answer in a floating window"
              onClick={popOut}
            >
              <PictureInPicture2Icon />
            </ToolbarButton>
          )
        }
      >
        <OpenTitle
          component={component}
          answered={component.questions.length - openCount}
        >
          Awaiting your answer
        </OpenTitle>
      </QuestionsLid>
      <WholeParagraphsBlock className="todou-questions-card-body todou-questions-card-body--kind-form">
        {component.questions.map((q) => (
          <QuestionForm
            key={q.key}
            slug={slug}
            issueNumber={issueNumber}
            question={q}
            draft={drafts[q.key] ?? emptyDraft()}
            disabled={submit.isPending}
            onChange={(update) => patch(q.key, update)}
            // The two conditions the submit button carries, written again
            // here: a disabled button cannot intercept a keystroke, and this
            // submission is final — a card's questions can be answered once.
            onSubmit={() => {
              if (!complete || submit.isPending) return;
              submit.mutate({
                ...target,
                answers: answersOf(drafts, component),
              });
            }}
          />
        ))}
        {refused.failures}
      </WholeParagraphsBlock>
      <FrameBar side="bottom" aria-label="Answer">
        {!complete && !submit.isPending && (
          <ToolbarButton
            onClick={() => {
              if (!wordUnfinished()) setForcing(true);
            }}
          >
            Skip unanswered…
          </ToolbarButton>
        )}
        <ToolbarSpacer />
        {/*
          The gated button must stay pressable to point at the first unanswered
          question (T-517), so it carries aria-disabled rather than the native
          attribute — a disabled control swallows the click before any handler
          could run. No `overflow`: it never leaves the bar for the ⋯ menu.
        */}
        <ToolbarItem>
          <ToolbarFocusable>
            <Button
              size="sm"
              aria-disabled={blocked}
              className="todou-questions-card-submit"
              onClick={() => {
                if (blocked) {
                  firstOpen();
                  return;
                }
                if (wordUnfinished()) return;
                submit.mutate({
                  ...target,
                  answers: answersOf(drafts, component),
                });
              }}
            >
              {submit.isPending
                ? "Submitting…"
                : complete
                  ? "Submit answers"
                  : "Answer all to submit"}
            </Button>
          </ToolbarFocusable>
        </ToolbarItem>
      </FrameBar>
      <ConfirmDialog
        container={pip.window?.document.body}
        open={forcing}
        onOpenChange={setForcing}
        title="Submit with unanswered questions?"
        description={`This will decline to answer the ${openCount} unanswered question${openCount === 1 ? "" : "s"} for you — the same thing hiding this comment does. Answers cannot be changed afterwards.`}
        confirmLabel="Submit anyway"
        cancelLabel="Keep answering"
        destructive
        pending={submit.isPending}
        onConfirm={() => {
          setForcing(false);
          submit.mutate({
            ...target,
            answers: answersOf(drafts, component, true),
          });
        }}
      />
    </Frame>
  );

  if (!pip.window) return form;
  return (
    <>
      <Frame ref={setOnPage} intent="warning" className="todou-questions-card">
        <FrameBar aria-label="Questions">
          <ToolbarItem flex keepChars={TITLE_KEEP_CHARS} className="gap-2">
            <ModuleMarker icon={<PictureInPicture2Icon />} />
            <ToolbarItemText>
              <span className="todou-emphasis">
                Answering in a floating window
              </span>
            </ToolbarItemText>
          </ToolbarItem>
          <ToolbarButton onClick={pip.close}>Bring back</ToolbarButton>
        </FrameBar>
      </Frame>
      {createPortal(
        // orz's overlays open in the page's <body> unless told otherwise, out
        // of sight behind this window: the ⋯ menu included.
        <PortalContainerContext.Provider value={pip.window.document.body}>
          <div className="p-3">{form}</div>
        </PortalContainerContext.Provider>,
        pip.window.document.body,
      )}
    </>
  );
}

/**
 * One question's options, and the box for what they do not cover. Without
 * `onChange` nobody is answering: the options are drawn disabled, and there
 * is no box.
 */
function QuestionForm({
  slug,
  issueNumber,
  question,
  draft,
  disabled: held = false,
  onChange: change,
  onSubmit,
}: {
  slug: string;
  issueNumber: number;
  question: Question;
  draft: Draft;
  disabled?: boolean;
  onChange?: (update: (d: Draft) => Draft) => void;
  /** Ctrl-Enter in this question's "Other" box submits the whole form. */
  onSubmit?: () => void;
}) {
  const disabled = held || change === undefined;
  const onChange = (update: (d: Draft) => Draft) => change?.(update);
  const toggleOption = (index: number) =>
    onChange((d) => {
      if (d.selected.has(index)) {
        const selected = new Set(d.selected);
        selected.delete(index);
        // No `declined: false` here — a selection can only exist while it
        // already is false.
        return { ...d, selected };
      }
      const selected = new Set(question.multiple ? d.selected : []);
      selected.add(index);
      // Picking any option withdraws a decline — they are exclusive.
      return { ...d, selected, declined: false };
    });
  const toggleDecline = () =>
    onChange((d) =>
      d.declined
        ? { ...d, declined: false }
        : { ...d, declined: true, selected: new Set() },
    );
  // Radix only ever reports a radio being checked, so this only moves a single
  // choice. Clearing it by pressing the checked radio again (T-181) is each
  // item's `onClick` below; Radix's own click handler leaves a checked radio
  // alone.
  const pick = (value: string) => {
    if (value === DECLINE) {
      if (!draft.declined) toggleDecline();
      return;
    }
    const index = Number(value);
    if (!draft.selected.has(index)) toggleOption(index);
  };

  const id = useId();
  const legendId = `${id}-question`;
  const refCompletion = useRefCompletion(slug, issueNumber);
  // The box for other words is one line high until the reader enters it, and
  // from then on keeps the room it took, left empty or not: closing with the
  // press that leaves it, it would move what is under that press.
  const [entered, setEntered] = useState(draft.other !== "");

  // Two and four stand in pairs, any other number in threes.
  const across = {
    "--across": question.options.length % 2 === 0 ? 2 : 3,
  } as CSSProperties;
  const rows = (
    <>
      {question.options.map((option, index) => {
        const active = draft.selected.has(index);
        const controlId = `${id}-${index}`;
        return (
          <OptionRow
            key={option.label}
            controlId={controlId}
            disabled={disabled}
            onPress={() => toggleOption(index)}
            selected={active}
            control={
              question.multiple ? (
                <Checkbox
                  id={controlId}
                  checked={active}
                  disabled={disabled}
                  onCheckedChange={() => toggleOption(index)}
                  className="mt-0.5"
                />
              ) : (
                <RadioGroupItem
                  id={controlId}
                  value={String(index)}
                  disabled={disabled}
                  onClick={() => {
                    if (active) toggleOption(index);
                  }}
                  className="mt-0.5"
                />
              )
            }
            label={
              <InlineMarkdown slug={slug} issueNumber={issueNumber}>
                {option.label}
              </InlineMarkdown>
            }
            description={
              option.description === undefined ? undefined : (
                <InlineMarkdown
                  slug={slug}
                  issueNumber={issueNumber}
                  className="todou-question-option-hint"
                >
                  {option.description}
                </InlineMarkdown>
              )
            }
          />
        );
      })}
      <OptionRow
        controlId={`${id}-decline`}
        disabled={disabled}
        onPress={toggleDecline}
        selected={draft.declined}
        className="todou-question-option--kind-decline"
        control={
          question.multiple ? (
            <Checkbox
              id={`${id}-decline`}
              checked={draft.declined}
              disabled={disabled}
              onCheckedChange={toggleDecline}
              className="mt-0.5"
            />
          ) : (
            <RadioGroupItem
              id={`${id}-decline`}
              value={DECLINE}
              disabled={disabled}
              onClick={() => {
                if (draft.declined) toggleDecline();
              }}
              className="mt-0.5"
            />
          )
        }
        label={
          // Not `inline-flex`: inline, the box would sit on the label's line
          // by the icon's bottom edge, rise above that line and leave an empty
          // band beneath itself, lifting the row off centre in its box (T-925).
          <span className="todou-question-option-decline flex items-center">
            <CircleSlashIcon
              aria-hidden
              className="todou-question-option-decline-icon shrink-0"
            />
            Decline to answer
          </span>
        }
      />
    </>
  );

  return (
    // A fieldset is by itself no narrower than its longest word (T-1251).
    <fieldset
      className="todou-question min-w-0"
      data-question-key={question.key}
    >
      <legend className="todou-question-prompt w-full">
        {question.header !== undefined && (
          <GroupHeading>
            <InlineMarkdown slug={slug} issueNumber={issueNumber}>
              {question.header}
            </InlineMarkdown>
          </GroupHeading>
        )}
        <div id={legendId}>
          <InlineMarkdown slug={slug} issueNumber={issueNumber}>
            {question.question}
          </InlineMarkdown>
        </div>
      </legend>
      {question.multiple ? (
        <div className="todou-question-options" style={across}>
          {rows}
        </div>
      ) : (
        <RadioGroup
          aria-labelledby={legendId}
          value={
            draft.declined
              ? DECLINE
              : draft.selected.size > 0
                ? String([...draft.selected][0])
                : ""
          }
          onValueChange={pick}
          disabled={disabled}
          className="todou-question-options todou-question-options--pick-one"
          style={across}
        >
          {rows}
        </RadioGroup>
      )}
      {change !== undefined && (
        // biome-ignore lint/a11y/noStaticElementInteractions: nothing to press here: it hears that the text box in it was entered, which orz's editor does not tell
        <div onFocus={() => setEntered(true)}>
          <MarkdownEditor
            initialValue={draft.other}
            ownerManagedDirty
            readOnly={disabled}
            ariaLabel="Other / additional thoughts"
            onChange={(text) => {
              onChange((d) => ({ ...d, other: text }));
            }}
            placeholder={
              draft.declined
                ? "Why not? (optional, markdown)"
                : "Other / additional thoughts…"
            }
            className={clsx(
              "todou-question-editor",
              entered && "todou-question-editor--entered",
            )}
            extensions={refCompletion}
            onSubmit={onSubmit}
          />
        </div>
      )}
    </fieldset>
  );
}

/** A single-choice question's value for "Decline to answer". */
const DECLINE = "decline";

/**
 * One option: its control, the label naming it and, under that, its
 * description. The whole row takes a press, as the button it replaces did;
 * a press on the control or its label is already the control's own, so
 * the row leaves those alone.
 */
function OptionRow({
  controlId,
  disabled,
  selected,
  onPress,
  className,
  control,
  label,
  description,
}: {
  controlId: string;
  disabled: boolean;
  selected: boolean;
  onPress: () => void;
  className?: string;
  control: ReactNode;
  label: ReactNode;
  description?: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  // A drag across the text is a reader copying it, not answering.
  const guardLabel = (event: MouseEvent) => {
    if (row.current !== null && selectingInside(row.current)) {
      event.preventDefault();
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the row widens the control's own target; the control and its label are what a keyboard and a screen reader use
    // biome-ignore lint/a11y/useKeyWithClickEvents: as above
    <div
      ref={row}
      data-option-row=""
      data-disabled={disabled ? "" : undefined}
      data-selected={selected ? "" : undefined}
      className={clsx(
        "todou-question-option flex w-full items-start text-left",
        className,
      )}
      onClick={(event) => {
        if (disabled || selectingInside(event.currentTarget)) return;
        const target = event.target as Element;
        if (
          target.closest(
            `${sel("orz-checkbox")}, ${sel("orz-radio-group-item")}, label, a`,
          )
        ) {
          return;
        }
        onPress();
      }}
    >
      {control}
      <span className="todou-question-option-text min-w-0 flex-1">
        <Label
          htmlFor={controlId}
          // In the capture phase. A browser activates the control only once
          // the click has finished, but happy-dom does it as the click passes
          // the label, before React's handler at the root could cancel it;
          // cancelled on the way down, it holds in both.
          onClickCapture={guardLabel}
          className="todou-question-option-label block min-w-0 select-text"
        >
          {label}
        </Label>
        {description}
      </span>
    </div>
  );
}

/**
 * One question rendered read-only. `known` is false while the verdict is
 * still unestablished (T-365): no row is marked picked or dimmed, and the
 * icon column stays empty — the row asserts nothing either way.
 */
function AnsweredQuestion({
  slug,
  issueNumber,
  question,
  record,
  showDescriptions = false,
  known,
}: {
  slug: string;
  issueNumber: number;
  question: Question;
  record?: QuestionAnswer;
  showDescriptions?: boolean;
  /** Whether the answer this row renders is established. */
  known: boolean;
}) {
  const chosen = new Set(record?.selected.map((s) => s.index) ?? []);
  return (
    <div className="todou-question" data-question-key={question.key}>
      <div className="todou-question-prompt">
        {question.header !== undefined && (
          <GroupHeading>
            <InlineMarkdown slug={slug} issueNumber={issueNumber}>
              {question.header}
            </InlineMarkdown>
          </GroupHeading>
        )}
        <InlineMarkdown slug={slug} issueNumber={issueNumber}>
          {question.question}
        </InlineMarkdown>
      </div>
      <div className="todou-question-answers">
        {question.options.map((option, index) => {
          const active = chosen.has(index);
          return (
            <AnswerRow
              key={option.label}
              known={known}
              picked={known && active}
            >
              <InlineMarkdown slug={slug} issueNumber={issueNumber}>
                {option.label}
              </InlineMarkdown>
              {showDescriptions && option.description !== undefined && (
                <InlineMarkdown
                  slug={slug}
                  issueNumber={issueNumber}
                  className="todou-question-answer-hint"
                >
                  {option.description}
                </InlineMarkdown>
              )}
            </AnswerRow>
          );
        })}
        {record?.declined && (
          <AnswerRow known picked>
            <span className="todou-question-declined flex items-center">
              <CircleSlashIcon className="todou-question-declined-icon shrink-0" />{" "}
              declined to answer
            </span>
          </AnswerRow>
        )}
        {record?.other != null && (
          <div className="todou-question-other flex items-start">
            <span className="todou-question-other-label mt-0.5 shrink-0">
              other:
            </span>
            <InlineMarkdown
              slug={slug}
              issueNumber={issueNumber}
              className="flex-1"
            >
              {record.other}
            </InlineMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}

/** One row of an answered question: what was picked has a check before it. */
function AnswerRow({
  known,
  picked,
  children,
}: {
  known: boolean;
  picked: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-known={known ? "" : undefined}
      data-selected={picked ? "" : undefined}
      className="todou-question-answer flex items-start"
    >
      <span className="mt-0.5 w-4 shrink-0">
        {picked && <CheckIcon className="todou-question-answer-check" />}
      </span>
      <div className="todou-question-answer-text min-w-0 flex-1">
        {children}
      </div>
    </div>
  );
}
