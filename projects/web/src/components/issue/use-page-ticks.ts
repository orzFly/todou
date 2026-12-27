import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { useQueryClient } from "@tanstack/react-query";
import type { Issue, Label, Member } from "@todou/shared";
import { isTickWaiting } from "@/api/drawn-changes.ts";
import { useCardTicks } from "@/api/issues.ts";

/**
 * The open card's label and assignee pickers, for every control on its page
 * that has one: the details, and the assignee button under the title on a
 * phone.
 */
export function usePageTicks(slug: string, issue: Issue, members: Member[]) {
  const queryClient = useQueryClient();
  const { onToggleLabel, onToggleAssignee } = useCardTicks(slug, members);
  // A tick is a write with no editor behind it, so nothing else reports it to
  // the guard.
  useDirtySource(() => isTickWaiting(queryClient, slug, issue.number));
  return {
    toggleLabel: (label: Label) => onToggleLabel(issue, label),
    toggleAssignee: (userId: number) => onToggleAssignee(issue, userId),
  };
}
