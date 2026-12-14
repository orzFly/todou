/**
 * The reads of a card opened from its collection, sent when the move starts
 * rather than when the card renders (T-971), so the opening transition can
 * hold its new screen until they are in and draw the card once, on its
 * landing.
 *
 * Waiting on a read is the transition's business (`expectSettle`); here is
 * only what to read, and which of it the landing cannot do without.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { IssueQuestions } from "@todou/shared";
import { attachmentsQuery } from "@/api/attachments.ts";
import { issueQuery } from "@/api/issues.ts";
import { issueMetadataQuery } from "@/api/metadata.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  projectQuery,
  statusesQuery,
} from "@/api/queries.ts";
import { questionsQuery } from "@/api/questions.ts";
import { latestSpecPushQuery, specQuery } from "@/api/spec.ts";
import {
  needsHead,
  timelineHeadOptions,
  timelineTailOptions,
} from "@/api/timeline.ts";
import { CARD_ROUTE_ID } from "@/lib/card-from.ts";
import { awaitingSettle } from "@/lib/card-transition.ts";
import type { Place } from "@/lib/layout.ts";
import { isQuestionLandingHash } from "@/lib/question-landing.ts";

/** A card a move opens from its collection, and what its address asks to land on. */
export type CardOpening = { slug: string; number: number; questions: boolean };

/** The card an opening move reads ahead: the card's own route only, not its spec. */
export function openingOf(next: Place, hash: string): CardOpening | null {
  if (next.routeId !== CARD_ROUTE_ID) return null;
  const { slug, number } = next.params;
  if (slug === undefined || number === undefined) return null;
  // The page reads its number the same way, so the keys read here are the
  // keys it asks for.
  const parsed = Number(number);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return { slug, number: parsed, questions: isQuestionLandingHash(hash) };
}

let opened: {
  slug: string;
  number: number;
  read: Promise<IssueQuestions>;
} | null = null;

/**
 * Sends the card's reads. Ends once every read the card's landing depends on
 * has an answer or has failed; never rejects.
 */
export function readOpeningCard(
  client: QueryClient,
  card: CardOpening,
): Promise<void> {
  const { slug, number } = card;
  const issue = client.ensureQueryData(issueQuery(slug, number));
  const tail = client.ensureInfiniteQueryData(
    timelineTailOptions(slug, number),
  );
  const landing: Promise<unknown>[] = [
    issue,
    client.ensureQueryData(projectQuery(slug)),
    client.ensureQueryData(statusesQuery(slug)),
    client.ensureQueryData(labelsQuery(slug)),
    client.ensureQueryData(membersQuery(slug)),
    tail,
  ];
  aside(client.ensureQueryData(attachmentsQuery(slug, number)));
  aside(client.ensureQueryData(issueMetadataQuery(slug, number)));

  if (card.questions) {
    // Fresh every time, as the landing itself reads it: an answer given since
    // the last read moves the landing to the next question.
    const read = client.fetchQuery({
      ...questionsQuery(slug, number),
      staleTime: 0,
    });
    opened = { slug, number, read };
    landing.push(read);
    // The landing does not pick a question before the head is in, when the
    // newest page does not reach the start.
    landing.push(
      tail.then((data) => {
        if (!needsHead(data.pages[0])) return;
        const head = client.ensureInfiniteQueryData(
          timelineHeadOptions(slug, number),
        );
        api.flush();
        return head;
      }),
    );
  } else {
    opened = null;
    aside(client.ensureQueryData(questionsQuery(slug, number)));
  }

  issue.then(
    (data) => {
      if (data.spec_version == null) return;
      aside(client.ensureQueryData(specQuery(slug, number)));
      aside(client.ensureQueryData(latestSpecPushQuery(slug, number)));
      api.flush();
    },
    () => {},
  );

  api.flush();
  return Promise.allSettled(landing).then(() => {});
}

/**
 * A read the card renders without: it fills in when it comes, and a failure
 * stays in the cache for the component that reads it to handle as it would
 * have, by reading again or showing it.
 */
function aside(read: Promise<unknown>): void {
  read.catch(() => {});
}

/**
 * The questions read when the card was opened, while that opening still
 * waits for its card. Handed out for as long as that lasts rather than once:
 * under StrictMode the landing's effect runs twice, and the second run has
 * to find the same read.
 */
export function openingQuestions(
  slug: string,
  number: number,
): Promise<IssueQuestions> | undefined {
  if (!awaitingSettle() || opened === null) return undefined;
  if (opened.slug !== slug || opened.number !== number) return undefined;
  return opened.read;
}
