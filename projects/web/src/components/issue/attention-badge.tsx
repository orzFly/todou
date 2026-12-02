import { cn } from "@orz/ui";
import { Link } from "@tanstack/react-router";
import type { BlockRef } from "@todou/shared";
import {
  AtSignIcon,
  BookOpenTextIcon,
  CirclePauseIcon,
  HandIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { BlockedHoverCard } from "@/components/shared/blocked-hover-card.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { holds } from "@/lib/blocks.ts";
import { UNANSWERED_QUESTIONS_HASH } from "@/lib/question-landing.ts";

const ATTENTION_PILL =
  "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs border-warning/40 bg-warning/10 text-[color-mix(in_oklab,var(--warning),var(--foreground)_65%)]";

/**
 * The warning-tinted "somebody is waiting" pill worn by issue rows, board
 * cards and inbox rows alike: waiting on you (a question, a spec review), or
 * waiting on this card (`BlocksBadge`).
 *
 * Keep the label at icon + one token, and put the detail in `title`. The inbox
 * used to spell its reasons out ("spec v1 awaiting review", "question
 * waiting"); a row's trailing group never shrinks, so at 375px those two pills
 * squeezed the issue title to zero width and the row named no issue at all
 * (T-116).
 */
function AttentionBadge({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cn(ATTENTION_PILL, className)} title={title}>
      {children}
    </span>
  );
}

export function QuestionBadge({
  slug,
  issueNumber,
  count,
  className,
}: {
  slug: string;
  issueNumber: number;
  count: number;
  className?: string;
}) {
  const returnState = useReturnLinkState();
  const label = `${count} unanswered question(s)`;
  return (
    <Link
      to="/projects/$slug/issues/$number"
      params={{ slug, number: String(issueNumber) }}
      hash={UNANSWERED_QUESTIONS_HASH}
      hashScrollIntoView={false}
      state={returnState}
      aria-label={label}
      className={cn(
        "inline-flex rounded-full hover:brightness-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        className,
      )}
    >
      <AttentionBadge title={label}>
        <MessageCircleQuestionIcon className="size-3.5" aria-hidden="true" />
        {count}
      </AttentionBadge>
    </Link>
  );
}

/**
 * "Something else has to happen first" (T-377), worn in the same places as
 * the two above.
 *
 * Deliberately NOT warning: this file's warning tint means somebody is
 * waiting — on you, or on this card — and a blocked card is the opposite: it
 * is the one waiting, and nothing the reader does to it now helps. Same
 * shape, neutral colour, so the row still scans as one family of pills.
 *
 * The `title` doubles as the accessible name: a tooltip is not reliably read
 * out, and an icon with a bare number says nothing on its own.
 */
export function BlockedBadge({
  slug,
  blockedBy,
  className,
}: {
  slug: string;
  blockedBy: BlockRef[] | undefined;
  className?: string;
}) {
  const refs = (blockedBy ?? []).filter(holds);
  const count = refs.length;
  if (count === 0) return null;
  const label = `waiting for ${count} other issue(s)`;
  return (
    <BlockedHoverCard slug={slug} refs={refs}>
      <span
        role="img"
        aria-label={label}
        className={cn(
          "inline-flex items-center gap-1 rounded-full border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground",
          className,
        )}
        title={label}
      >
        <CirclePauseIcon className="size-3.5" />
        {count}
      </span>
    </BlockedHoverCard>
  );
}

/**
 * "Other cards are waiting for this one" (T-886), always right after
 * `BlockedBadge`. Warning, unlike that one: a card holding others up is one
 * to do first, which puts it with the question and the review.
 *
 * Its own span rather than an `AttentionBadge`, which passes no props on:
 * the hover card's trigger puts its handlers on this element.
 */
export function BlocksBadge({
  slug,
  blocks,
  className,
}: {
  slug: string;
  blocks: BlockRef[] | undefined;
  className?: string;
}) {
  const refs = (blocks ?? []).filter(holds);
  const count = refs.length;
  if (count === 0) return null;
  const label = `blocking ${count} other issue(s)`;
  return (
    <BlockedHoverCard slug={slug} refs={refs} direction="blocks">
      <span
        role="img"
        aria-label={label}
        className={cn(ATTENTION_PILL, className)}
        title={label}
      >
        <HandIcon className="size-3.5" />
        {count}
      </span>
    </BlockedHoverCard>
  );
}

export function SpecReviewBadge({
  slug,
  issueNumber,
  version,
  className,
}: {
  slug: string;
  issueNumber: number;
  version: number | null;
  className?: string;
}) {
  const returnState = useReturnLinkState();
  return (
    <Link
      to="/projects/$slug/issues/$number/spec"
      params={{ slug, number: String(issueNumber) }}
      state={returnState}
      className={cn("inline-flex rounded-full hover:brightness-95", className)}
    >
      <AttentionBadge
        title={
          version === null
            ? "a spec is awaiting review"
            : `spec v${version} is awaiting review`
        }
      >
        <BookOpenTextIcon className="size-3.5" />
        spec
      </AttentionBadge>
    </Link>
  );
}

/**
 * The @-mention marker (T-373). Primary, not warning: the warning family is
 * somebody waiting (a question, a review, a blocked card); a mention is news
 * about you, and its colour sits with the unread markers that say the same
 * thing.
 */
export function MentionBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-xs text-[color-mix(in_oklab,var(--primary),var(--foreground)_65%)]",
        className,
      )}
      title="someone @-mentioned you here"
    >
      <AtSignIcon className="size-3.5" />
    </span>
  );
}
