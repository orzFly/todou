import { DropdownMenuItem } from "@orz/ui/components/dropdown-menu";
import {
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
  ToolbarOverflow,
} from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import { CheckCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { projectWatchersQuery } from "@/api/queries.ts";
import { useMarkAllRead } from "@/components/issue/use-mark-all-read.ts";
import { useProjectMute } from "@/components/project-mute-button.tsx";
import { ProjectWatchersChip } from "@/components/shared/project-watchers.tsx";

/**
 * What acts on the whole project, at the end of the list's and the board's
 * toolbars (T-797). The watchers stay on the bar; the two commands are the
 * first to move into the ⋯. Reading them all is its icon, as the user has it,
 * so that the filters keep their words (T-1187); its name is the tooltip's,
 * and its row's in the ⋯. Muted says so in words.
 */
export function ProjectCommands({
  slug,
  crowded = false,
  more,
}: {
  slug: string;
  /**
   * Beside a list's filters: Mute waits in the ⋯ from the start, so that the
   * filters keep their words, and comes out once the project is muted.
   */
  crowded?: boolean;
  /** What the bar keeps in its ⋯ whatever its width. */
  more?: ReactNode;
}) {
  const watchers = useQuery(projectWatchersQuery(slug)).data?.project ?? [];
  const read = useMarkAllRead(slug, "this project");
  const mute = useProjectMute(slug);
  const waits = crowded && !mute.muted;
  return (
    <>
      {/* Not drawn while nobody watches: an empty part still takes a gap. */}
      {watchers.length > 0 && (
        <ToolbarItem>
          <ProjectWatchersChip slug={slug} />
        </ToolbarItem>
      )}
      <ToolbarButton
        priority={1}
        aria-label={read.wordedLabel}
        tooltip="Mark all read"
        disabled={read.pending}
        onClick={read.markAllRead}
      >
        <CheckCheckIcon />
      </ToolbarButton>
      {!waits && (
        <ToolbarButton
          priority={1}
          labelCollapse="never"
          active={mute.muted}
          aria-label={mute.label}
          disabled={mute.pending}
          onClick={mute.toggle}
        >
          <mute.Icon />
          <ToolbarLabel>{mute.text}</ToolbarLabel>
        </ToolbarButton>
      )}
      {(waits || more !== undefined) && (
        <ToolbarOverflow>
          {waits && (
            <DropdownMenuItem disabled={mute.pending} onSelect={mute.toggle}>
              <mute.Icon />
              {mute.text}
            </DropdownMenuItem>
          )}
          {more}
        </ToolbarOverflow>
      )}
    </>
  );
}
