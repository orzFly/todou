import { isPlainClick } from "@orz/ui/lib/link";
import { cls } from "@orz/ui/names";
import { useQueryClient } from "@tanstack/react-query";
import { formatRef, type InboxItem, isInboxFor } from "@todou/shared";
import { type MouseEvent, useCallback } from "react";
import { toast } from "sonner";
import {
  type DealtWith,
  inboxQuery,
  nextWaiting,
  waitingCards,
} from "@/api/inbox.ts";
import { CardLink, SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { useLayoutContext } from "@/lib/content-width.tsx";
import { UNANSWERED_QUESTIONS_HASH } from "@/lib/question-landing.ts";
import type { ReturnLinkState } from "@/lib/return-view-history.ts";

/**
 * Says that a card was dealt with, and leads to the next one that waits on the
 * reader (T-1189): a toast with a link in it, so that no way back through the
 * inbox is needed where the inbox is not on screen. Where it stands beside the
 * card, its next row is the way, and there is none here.
 *
 * Called as the reader sends what they did, because the inbox may have let the
 * card go by the time the server has answered. What it returns says so then:
 * `alone`, without a next card too.
 */
export function useSayDone(slug: string, number: number) {
  const queryClient = useQueryClient();
  const state = useReturnLinkState();
  const { collection, card } = useLayoutContext();
  const beside = collection?.kind === "inbox" && card === "beside";
  return useCallback(
    (did: DealtWith) => {
      const waiting = () =>
        waitingCards(queryClient.getQueryData(inboxQuery.queryKey));
      const before = waiting();
      return (message: string, { alone }: { alone: boolean }) => {
        const next = beside
          ? null
          : nextWaiting(before, waiting(), { slug, number }, did);
        if (next === null) {
          if (alone) toast.success(message);
          return;
        }
        const id = `done:${slug}/${number}`;
        toast.success(message, {
          id,
          action: <NextLink item={next} state={state} toastId={id} />,
        });
      };
    },
    [queryClient, state, beside, slug, number],
  );
}

/**
 * Opens where the reader is to do something: on the first question without an
 * answer, or on the spec. Drawn as the button orz gives a toast's action.
 */
function NextLink({
  item,
  state,
  toastId,
}: {
  item: InboxItem;
  state: ReturnLinkState | undefined;
  toastId: string;
}) {
  const ref = formatRef(item.project.ref_prefix ?? null, item.number);
  const link = {
    slug: item.project.slug,
    number: item.number,
    state,
    className: cls("orz-sonner-toast-action"),
    "data-button": "",
    "data-action": "",
    "aria-label": `Next: ${ref} ${item.title}`.trim(),
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (isPlainClick(event)) toast.dismiss(toastId);
    },
  };
  return isInboxFor(item, "questions") ? (
    <CardLink
      {...link}
      hash={UNANSWERED_QUESTIONS_HASH}
      hashScrollIntoView={false}
    >
      Next: {ref}
    </CardLink>
  ) : (
    <SpecLink {...link}>Next: {ref}</SpecLink>
  );
}
