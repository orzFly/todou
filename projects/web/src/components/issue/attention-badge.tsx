import { Badge } from "@orz/ui/components/badge";
import { Link } from "@tanstack/react-router";
import type { BlockRef } from "@todou/shared";
import {
  AtSignIcon,
  BookOpenTextIcon,
  CirclePauseIcon,
  HandIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { BlockedHoverCard } from "@/components/shared/blocked-hover-card.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { holds } from "@/lib/blocks.ts";
import { UNANSWERED_QUESTIONS_HASH } from "@/lib/question-landing.ts";

/*
 * The badges issue rows, board cards and inbox rows wear after the title, all
 * orz's Badge so the row reads them as one family (T-910). Warning is
 * "somebody is waiting on you": a question, a spec review, each a link to
 * where the reader answers it.
 *
 * Keep the label at icon + one token, and put the detail in `title`. The inbox
 * used to spell its reasons out ("spec v1 awaiting review", "question
 * waiting"); a row's trailing group never shrinks, so at 375px those two
 * badges squeezed the issue title to zero width and the row named no issue at
 * all (T-116).
 */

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
    <Badge intent="warning" asChild className={className}>
      <Link
        to="/projects/$slug/issues/$number"
        params={{ slug, number: String(issueNumber) }}
        hash={UNANSWERED_QUESTIONS_HASH}
        hashScrollIntoView={false}
        state={returnState}
        aria-label={label}
        title={label}
      >
        <MessageCircleQuestionIcon aria-hidden="true" />
        {count}
      </Link>
    </Badge>
  );
}

/**
 * "Something else has to happen first" (T-377), worn in the same places as
 * the two warning badges.
 *
 * Deliberately NOT warning: warning here means somebody is waiting on you,
 * and a blocked card is the opposite: it is the one waiting, and nothing the
 * reader does to it now helps.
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
      <Badge
        variant="secondary"
        role="img"
        aria-label={label}
        className={className}
        title={label}
      >
        <CirclePauseIcon />
        {count}
      </Badge>
    </BlockedHoverCard>
  );
}

/**
 * "Other cards are waiting for this one" (T-886), always right after
 * `BlockedBadge` and drawn like it. Not warning: beside the question and the
 * review that colour reads as a call to act, and this badge offers nothing to
 * click, so the reader could only fret at it (T-905).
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
      <Badge
        variant="secondary"
        role="img"
        aria-label={label}
        className={className}
        title={label}
      >
        <HandIcon />
        {count}
      </Badge>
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
    <Badge intent="warning" asChild className={className}>
      <Link
        to="/projects/$slug/issues/$number/spec"
        params={{ slug, number: String(issueNumber) }}
        state={returnState}
        title={
          version === null
            ? "a spec is awaiting review"
            : `spec v${version} is awaiting review`
        }
      >
        <BookOpenTextIcon />
        spec
      </Link>
    </Badge>
  );
}

/**
 * The @-mention marker (T-373). The accent, not warning: the warning family is
 * somebody waiting on you (a question, a review); a mention is news about
 * you, and its colour sits with the unread markers that say the same thing.
 */
export function MentionBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="marker"
      className={className}
      title="someone @-mentioned you here"
    >
      <AtSignIcon />
    </Badge>
  );
}
