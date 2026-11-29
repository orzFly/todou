import { Button } from "@orz/ui/components/button";
import { ToolbarFocusable, useToolbar } from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import type { Watcher } from "@todou/shared";
import { projectQuery, projectWatchersQuery } from "@/api/queries.ts";
import { WatcherPopover } from "@/components/shared/watcher-detail.tsx";
import {
  groupWatchers,
  WatcherStack,
  watchingLabel,
} from "@/components/shared/watcher-stack.tsx";

/** A project's project-level watchers as a stack that opens the session list. */
export function ProjectWatchersButton({
  projectName,
  watchers,
  live = false,
  className,
}: {
  projectName: string;
  watchers: readonly Watcher[];
  /** A dot on each avatar instead of the toolbar's leading pulse (T-542). */
  live?: boolean;
  className?: string;
}) {
  if (watchers.length === 0) return null;
  return (
    <WatcherPopover
      heading={`Watching ${projectName}`}
      watchers={watchers}
      label={watchingLabel(groupWatchers(watchers))}
      className={className}
    >
      <WatcherStack
        watchers={watchers}
        pulse={!live}
        live={live}
        // On a card the dot's ring cuts it out of the card, not the page.
        ringClassName={live ? "ring-card" : undefined}
        aria-hidden
      />
    </WatcherPopover>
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
