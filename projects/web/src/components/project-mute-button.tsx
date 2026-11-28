import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { BellOffIcon, BellRingIcon } from "lucide-react";
import { mutesQuery, useMuteProject, useUnmuteProject } from "@/api/mutes.ts";

/**
 * Project-wide mute (T-372), the same "act on the whole project" family as
 * Mark all read, so it sits beside it in the list toolbar and the board
 * header.
 *
 * Reads the stored setting (mutesQuery) rather than deriving anything from
 * the page: project mute is one row in the settings, not a property of any
 * card this page happens to have loaded. Plain useQuery, not suspense —
 * the toolbar must render before the fetch lands, showing the unmuted
 * state.
 *
 * Split from the button so a toolbar can draw it as one of its own commands
 * (T-797).
 */
export function useProjectMute(slug: string) {
  const { data } = useQuery(mutesQuery);
  const muteProject = useMuteProject();
  const unmuteProject = useUnmuteProject();
  const muted = (data?.projects ?? []).some((p) => p.slug === slug);
  return {
    muted,
    /** The accessible name, which names the project. */
    label: muted ? `Unmute ${slug}` : `Mute ${slug}`,
    text: muted ? "Unmute project" : "Mute project",
    Icon: muted ? BellOffIcon : BellRingIcon,
    pending: muteProject.isPending || unmuteProject.isPending,
    toggle: () => (muted ? unmuteProject : muteProject).mutate({ slug }),
  };
}

export function ProjectMuteButton({
  slug,
  compact = false,
  className,
}: {
  slug: string;
  /** Icon only — for tight spots, same contract as MarkAllReadButton. */
  compact?: boolean;
  className?: string;
}) {
  const { label, text, Icon, pending, toggle } = useProjectMute(slug);

  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("text-muted-foreground", className)}
      disabled={pending}
      title={label}
      aria-label={label}
      onClick={toggle}
    >
      <Icon className="size-3.5" />
      {!compact && <span>{text}</span>}
    </Button>
  );
}
