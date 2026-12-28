import { can } from "./permissions.ts";
import type { InboxItem, InboxReason } from "./schemas/inbox.ts";

/**
 * Whether a row is in the inbox for this reason: what a tab of the inbox shows,
 * and what reading that tab reads, so that the two are the same cards (T-1177).
 *
 * A reason that has already reminded is no longer why the row is there
 * (T-1001), and a question the reader cannot answer never was (T-1094).
 * `pending_spec_review` says as much of a spec by itself. No role is a server
 * older than the field, whose inbox holds the card for everyone.
 */
export function isInboxFor(item: InboxItem, reason: InboxReason): boolean {
  const role = item.project.viewer_role;
  switch (reason) {
    case "mentions":
      return item.mentions_you;
    case "comments":
      return item.unread_comments > 0;
    case "specs":
      return item.pending_spec_review && !item.spec_review_reminded;
    case "questions":
      return (
        item.open_questions > 0 &&
        !item.questions_reminded &&
        (role === undefined || can(role, "question.answer"))
      );
  }
}

/**
 * Whether the card waits on the reader, for an answer or for a review: such
 * cards come first in each project of their inbox, and the server sends every
 * one of them (T-1193). Not once it is closed, whose questions wait on nobody
 * (T-111).
 */
export const waitsOnReader = (item: InboxItem): boolean =>
  item.status.category !== "closed" &&
  (isInboxFor(item, "specs") || isInboxFor(item, "questions"));
