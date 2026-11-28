import {
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
} from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import { CheckCheckIcon } from "lucide-react";
import { projectWatchersQuery } from "@/api/queries.ts";
import { useMarkAllRead } from "@/components/issue/mark-all-read-button.tsx";
import { useProjectMute } from "@/components/project-mute-button.tsx";
import { ProjectWatchersChip } from "@/components/shared/project-watchers.tsx";

/**
 * What acts on the whole project, at the end of the list's and the board's
 * toolbars (T-797). The watchers stay on the bar; the two commands are the
 * first to move into the ⋯, and keep their words when they do not fit rather
 * than standing as two unnamed icons beside the filters (T-100).
 */
export function ProjectCommands({ slug }: { slug: string }) {
  const watchers = useQuery(projectWatchersQuery(slug)).data?.project ?? [];
  const read = useMarkAllRead(slug, "this project");
  const mute = useProjectMute(slug);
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
        labelCollapse="never"
        aria-label={read.label}
        disabled={read.pending}
        onClick={read.markAllRead}
      >
        <CheckCheckIcon />
        <ToolbarLabel>Mark all read</ToolbarLabel>
      </ToolbarButton>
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
    </>
  );
}
