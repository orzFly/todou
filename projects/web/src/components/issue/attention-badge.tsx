import { Badge } from "@orz/ui/components/badge";
import type { BlockRef } from "@todou/shared";
import {
  AtSignIcon,
  BookOpenTextIcon,
  CirclePauseIcon,
  CirclePlayIcon,
  HandIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { BlockedHoverCard } from "@/components/shared/blocked-hover-card.tsx";
import { CardLink, SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { holds } from "@/lib/blocks.ts";
import type { CardFrom } from "@/lib/card-from.ts";
import { plural } from "@/lib/plural.ts";
import { UNANSWERED_QUESTIONS_HASH } from "@/lib/question-landing.ts";

/*
 * The badges issue rows, board cards and inbox rows wear beside the title,
 * all orz's Badge so the row reads them as one family (T-910). Warning is
 * "somebody is waiting on you": a question, a spec review, each a link to
 * where the reader answers it, and a mention and a card just unblocked
 * (T-935).
 *
 * A question or a spec that is not waiting on this reader is `quiet`, drawn as
 * secondary, as blocked-by is: one they have already read past in a status
 * that reminds once (T-1001), or any on a card where their role can neither
 * answer nor review (T-1094).
 *
 * Keep the label at icon + one token, and put the detail in `title`. The inbox
 * used to spell its reasons out ("spec v1 awaiting review", "question
 * waiting"); a row's trailing group never shrinks, so at 375px those two
 * badges squeezed the issue title to zero width and the row named no issue at
 * all (T-116).
 */

/** Warning, or blocked-by's secondary when it waits on somebody else. */
function attention(quiet: boolean) {
  return quiet
    ? { variant: "secondary" as const }
    : { intent: "warning" as const };
}

export function QuestionBadge({
  slug,
  issueNumber,
  count,
  from,
  quiet = false,
  className,
}: {
  slug: string;
  issueNumber: number;
  count: number;
  /** As the row's own link (`IssueRow`, T-936). */
  from?: CardFrom;
  /** None of them waits on the reader, or not any more. */
  quiet?: boolean;
  className?: string;
}) {
  const returnState = useReturnLinkState();
  const label = plural(count, "unanswered question");
  return (
    <Badge {...attention(quiet)} asChild className={className}>
      <CardLink
        slug={slug}
        number={issueNumber}
        from={from}
        hash={UNANSWERED_QUESTIONS_HASH}
        hashScrollIntoView={false}
        state={returnState}
        aria-label={label}
        title={label}
      >
        <MessageCircleQuestionIcon aria-hidden="true" />
        {count}
      </CardLink>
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
  const label = `waiting for ${plural(count, "other issue")}`;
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
  const label = `blocking ${plural(count, "other issue")}`;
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
  from,
  quiet = false,
  className,
}: {
  slug: string;
  issueNumber: number;
  version: number | null;
  /** As the row's own link (`IssueRow`, T-936). */
  from?: CardFrom;
  /** It does not wait on the reader, or not any more. */
  quiet?: boolean;
  className?: string;
}) {
  const returnState = useReturnLinkState();
  return (
    <Badge {...attention(quiet)} asChild className={className}>
      <SpecLink
        slug={slug}
        number={issueNumber}
        from={from}
        state={returnState}
        title={
          version === null
            ? "a spec is awaiting review"
            : `spec v${version} is awaiting review`
        }
      >
        <BookOpenTextIcon />
        spec
      </SpecLink>
    </Badge>
  );
}

/**
 * The @-mention marker (T-373). Warning since T-935: somebody named you and is
 * waiting to hear back, the same call as a question. The accent it used to
 * wear sat apart from the unread count once that took the Inbox button's
 * primary.
 */
export function MentionBadge({ className }: { className?: string }) {
  return (
    <Badge
      intent="warning"
      className={className}
      title="someone @-mentioned you here"
    >
      <AtSignIcon />
    </Badge>
  );
}

/**
 * Every blocker of this card has cleared and one of the clearings is unread
 * (T-935): the work may start, so warning, like a question — it is your turn.
 * The play icon is `BlockedBadge`'s pause released.
 *
 * No text and no name of its own: it is drawn inside the mark-read button,
 * which names it. A muted card's (T-372) is secondary, as its count is.
 */
export function UnblockedBadge({
  muted = false,
  className,
}: {
  muted?: boolean;
  className?: string;
}) {
  return (
    <Badge
      {...(muted ? { variant: "secondary" as const } : { intent: "warning" })}
      className={className}
    >
      <CirclePlayIcon aria-hidden="true" />
    </Badge>
  );
}
