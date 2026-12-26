import type { Status } from "@todou/shared";

/**
 * Whether a card in this status reminds once of its pending spec and open
 * questions (T-1001): the switch is on and the status is open. A closed
 * status keeps the switch without acting on it.
 */
export function remindsOnce(
  status: Pick<Status, "category" | "remind_once"> | undefined,
): boolean {
  return status?.category === "open" && status.remind_once;
}

/**
 * Whether reading this card retires a reminder it has not given yet: it
 * reminds once, and a spec waiting on the reader or an open question has
 * not reminded. Whether either waits on this reader at all is the caller's: a
 * list row and an inbox row disagree on what makes a spec wait, and the
 * reader's role decides for both (T-1094).
 */
export function pendingReminder(
  issue: {
    status?: Pick<Status, "category" | "remind_once">;
    open_questions?: number;
    spec_review_reminded?: boolean;
    questions_reminded?: boolean;
  },
  waits: { spec: boolean; questions: boolean },
): boolean {
  if (!remindsOnce(issue.status)) return false;
  return (
    (waits.spec && !issue.spec_review_reminded) ||
    (waits.questions &&
      (issue.open_questions ?? 0) > 0 &&
      !issue.questions_reminded)
  );
}
