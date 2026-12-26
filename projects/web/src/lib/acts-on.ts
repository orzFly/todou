import { can, type MemberRole } from "@todou/shared";

/**
 * Whether an open question and a spec awaiting review are for a reader of
 * this role to settle (T-1094): the same two capabilities the server's
 * keep-check asks for before either holds a card in the inbox.
 *
 * No role is a server older than the field, whose inbox holds the card for
 * everyone.
 */
export function actsOn(role: MemberRole | undefined): {
  answers: boolean;
  reviews: boolean;
} {
  return {
    answers: role === undefined || can(role, "question.answer"),
    reviews: role === undefined || can(role, "spec.review"),
  };
}
