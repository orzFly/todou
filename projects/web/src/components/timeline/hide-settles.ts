import { useQuery } from "@tanstack/react-query";
import type { TimelineComment } from "@todou/shared";
import { questionsQuery } from "@/api/questions.ts";
import { useTimelineSettlement } from "@/components/timeline/timeline-answers.tsx";

/**
 * What hiding this comment would settle for good (T-858): the server declines
 * questions nobody answered and resolves an annotation nobody resolved, in
 * the hide's own transaction, and unhiding gives back neither (T-307).
 */
export type HideSettles =
  | { kind: "questions"; count: number }
  | { kind: "annotation" }
  | null;

/**
 * The rule `selectHidable` applies to a whole timeline, for one comment.
 *
 * A question comment whose settlement nobody has established — `/questions`
 * still loading, or failed — counts as open: the cost of that guess is one
 * dialog too many, and the other guess costs answers that cannot be given
 * back. One answer covers the whole set and a hide declines the whole set,
 * so the count is simply how many questions the comment asks.
 *
 * The query is `QuestionsCard`'s own, enabled under the same condition, so a
 * card already asking costs nothing extra. `offered` is whether the menu
 * offers Hide at all: a pending comment, or a reader who may not hide, has
 * no use for the answer and no reason to send for it.
 */
export function useHideSettles(
  slug: string,
  issueNumber: number,
  comment: TimelineComment,
  offered: boolean,
): HideSettles {
  const component = comment.component;
  const asks = component?.type === "questions";
  const fromTimeline = useTimelineSettlement(comment.id);
  const status = useQuery({
    ...questionsQuery(slug, issueNumber),
    enabled: offered && asks && fromTimeline === null,
  });
  if (!offered) return null;
  if (component?.type === "questions") {
    if (fromTimeline !== null) return null;
    const item = status.data?.items.find((i) => i.comment_id === comment.id);
    if (item?.answer || item?.withdrawal) return null;
    return { kind: "questions", count: component.questions.length };
  }
  if (component?.type === "spec_comment" && comment.resolved_at === null) {
    return { kind: "annotation" };
  }
  return null;
}
