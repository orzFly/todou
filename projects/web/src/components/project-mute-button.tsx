import { useQuery } from "@tanstack/react-query";
import { BellOffIcon, BellRingIcon } from "lucide-react";
import { mutesQuery, useMuteProject, useUnmuteProject } from "@/api/mutes.ts";

/**
 * Project-wide mute (T-372), the same "act on the whole project" family as
 * Mark all read, so it sits beside it in the list's and the board's bars,
 * drawn there as a toolbar command (T-797).
 *
 * Reads the stored setting (mutesQuery) rather than deriving anything from
 * the page: project mute is one row in the settings, not a property of any
 * card this page happens to have loaded. Plain useQuery, not suspense —
 * the toolbar must render before the fetch lands, showing the unmuted
 * state.
 */
export function useProjectMute(slug: string) {
  const { data } = useQuery(mutesQuery);
  const muteProject = useMuteProject();
  const unmuteProject = useUnmuteProject();
  const muted = (data?.projects ?? []).some((p) => p.slug === slug);
  return {
    muted,
    /** The accessible name: what is seen, and then which project. */
    label: `${muted ? "Unmute project" : "Mute project"} ${slug}`,
    text: muted ? "Unmute project" : "Mute project",
    Icon: muted ? BellOffIcon : BellRingIcon,
    pending: muteProject.isPending || unmuteProject.isPending,
    toggle: () => (muted ? unmuteProject : muteProject).mutate({ slug }),
  };
}
