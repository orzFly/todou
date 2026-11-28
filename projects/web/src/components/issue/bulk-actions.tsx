import { ToolbarButton, ToolbarLabel } from "@orz/ui/components/toolbar";
import type { Status } from "@todou/shared";
import { CheckCheckIcon } from "lucide-react";
import { useMarkIssuesReadAction } from "@/api/reads.ts";
import { BulkAssigneeMenu } from "@/components/issue/bulk-assignee-menu.tsx";
import { BulkLabelMenu } from "@/components/issue/bulk-label-menu.tsx";
import { BulkStatusMenu } from "@/components/issue/bulk-status-menu.tsx";
import { useSelectedRows } from "@/lib/use-selected-rows.ts";

/**
 * What a selection can do (T-707, T-775), for the list and the board alike:
 * the commands a `SelectionBar` holds while anything is selected. They give
 * up their words and then move into the bar's ⋯ as it narrows (T-797).
 *
 * Set status spends the selection, because the cards leave the place they
 * were picked from. The other three keep it, so a selection can be labelled,
 * assigned and read in one go.
 */
export function BulkActions({
  slug,
  statuses,
  issueNumbers,
  onMoved,
}: {
  slug: string;
  statuses: readonly Status[];
  issueNumbers: readonly number[];
  onMoved?: () => void;
}) {
  const rows = useSelectedRows(slug, issueNumbers);
  const anyUnread = rows.some((row) => row.unread);
  const { mutate: markRead } = useMarkIssuesReadAction();

  return (
    <>
      <BulkStatusMenu
        slug={slug}
        statuses={statuses}
        issueNumbers={issueNumbers}
        onMoved={onMoved}
      />
      <BulkLabelMenu slug={slug} issueNumbers={issueNumbers} />
      <BulkAssigneeMenu slug={slug} issueNumbers={issueNumbers} />
      <ToolbarButton
        disabled={!anyUnread}
        onClick={() => markRead({ slug, numbers: [...issueNumbers] })}
      >
        <CheckCheckIcon />
        <ToolbarLabel>Mark read</ToolbarLabel>
      </ToolbarButton>
    </>
  );
}
