import { Button } from "@orz/ui/components/button";
import { ToolbarFocusable, useToolbar } from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import type { ProjectWatchers } from "@todou/shared";
import { projectQuery, projectWatchersQuery } from "@/api/queries.ts";
import { WatcherPopover } from "@/components/shared/watcher-detail.tsx";
import {
  groupWatchers,
  WatcherStack,
  watchingLabel,
} from "@/components/shared/watcher-stack.tsx";

/**
 * Whether anyone is watching this project for an agent, at the project or at
 * one of its cards: the sidebar's and All projects' online dot. A session
 * watching every project (`--all-projects`) is listed under each of them, and
 * lit on every row it would say nothing about where anybody is working.
 */
export function projectWatched(watchers: ProjectWatchers | undefined): boolean {
  if (watchers === undefined) return false;
  return (
    watchers.project.some((watcher) => watcher.scope !== "all_projects") ||
    Object.values(watchers.issues).some((list) => list.length > 0)
  );
}

/**
 * The list and board toolbar's chip, one of the bar's commands: drawn at its
 * size, so it is no taller than the commands beside it (T-816), and in its
 * arrow-key order. Renders nothing while the read is pending, failed or
 * empty: presence is decoration, and an error state would be louder than the
 * feature.
 */
export function ProjectWatchersChip({ slug }: { slug: string }) {
  const watchers = useQuery(projectWatchersQuery(slug)).data?.project ?? [];
  const name = useQuery(projectQuery(slug)).data?.name ?? slug;
  const size = useToolbar()?.size ?? "sm";
  if (watchers.length === 0) return null;
  return (
    <WatcherPopover
      heading={`Watching ${name}`}
      watchers={watchers}
      label={watchingLabel(groupWatchers(watchers))}
      asChild
    >
      {/* Not a `ToolbarButton`: one with no words shows its name as a
          tooltip on hover, over the list the hover opens. */}
      <ToolbarFocusable>
        <Button variant="ghost" size={size}>
          <WatcherStack watchers={watchers} pulse aria-hidden />
        </Button>
      </ToolbarFocusable>
    </WatcherPopover>
  );
}
