import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Issue } from "@todou/shared";
import { api } from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

/**
 * A card's label and assignee writes, for every control on the page that
 * makes them: the sidebar, and the assignee button under the title on a
 * phone. Toggling is relative to what the card holds right now, so two
 * controls cannot disagree about what a press means.
 */
export function useIssuePatch(slug: string, issue: Issue) {
  const queryClient = useQueryClient();
  const patch = useMutation({
    // The card rides in the variables so the request and the settle-time
    // invalidation read it from there rather than from this closure, which
    // `/issues/7 → /issues/8` moves out from under them.
    mutationFn: (vars: {
      slug: string;
      issueNumber: number;
      label_ids?: number[];
      assignee_ids?: number[];
    }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        ...(vars.label_ids === undefined ? {} : { label_ids: vars.label_ids }),
        ...(vars.assignee_ids === undefined
          ? {}
          : { assignee_ids: vars.assignee_ids }),
      }),
    onSettled: (_data, _error, vars) => {
      queryClient.invalidateQueries({
        queryKey: ["issue", vars.slug, vars.issueNumber],
      });
      queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] });
      queryClient.invalidateQueries({
        queryKey: ["timeline", vars.slug, vars.issueNumber],
      });
    },
    onError: (error, vars) =>
      toastFailure(
        `Couldn't change the ${vars.label_ids === undefined ? "assignees" : "labels"}`,
        error,
      ),
  });

  // A label toggle is a write with no editor behind it, so nothing else
  // reports it to the guard.
  useDirtySource(() => patch.isPending);

  const target = { slug, issueNumber: issue.number };
  const toggle = (ids: number[], id: number) =>
    ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

  return {
    toggleLabel: (labelId: number) =>
      patch.mutate({
        ...target,
        label_ids: toggle(
          issue.labels.map((l) => l.id),
          labelId,
        ),
      }),
    toggleAssignee: (userId: number) =>
      patch.mutate({
        ...target,
        assignee_ids: toggle(
          issue.assignees.map((a) => a.id),
          userId,
        ),
      }),
  };
}
