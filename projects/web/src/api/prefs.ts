import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { MePrefs, type MePrefsPatch } from "@todou/shared";
import { api } from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

export const prefsQuery = queryOptions({
  queryKey: ["me-prefs"],
  queryFn: () => api.getMyPrefs(),
  // A change from another tab or device arrives as a `me` event (T-275),
  // and this tab's own toggle invalidates on settle, so the only thing a
  // focus refetch would add is a request that finds the same values.
  staleTime: 60_000,
});

const PREF_DEFAULTS = MePrefs.parse({});

/** The surfaces that render a ref and a title together (T-157). */
export type RefSurface = "list" | "board" | "detail" | "reference";

/**
 * Where this surface puts the ref relative to the title. The board answers
 * with a third value, `own_line`; the rest are `before | after`.
 *
 * Still-loading prefs fall back to the schema defaults rather than blocking
 * the render, so only an account that changed a surface can catch a frame of
 * the other order — the same trade-off `MarkReadButton` makes.
 */
export function useRefPlacement<S extends RefSurface>(
  surface: S,
): MePrefs[`ref_placement_${S}`] {
  const prefs = useQuery(prefsQuery).data;
  return (prefs ?? PREF_DEFAULTS)[`ref_placement_${surface}`];
}

/** The on/off keys, which are all display-only switches. */
type BooleanPref = {
  [K in keyof MePrefs]: MePrefs[K] extends boolean ? K : never;
}[keyof MePrefs];

function useBooleanPref(key: BooleanPref): boolean {
  const prefs = useQuery(prefsQuery).data;
  return (prefs ?? PREF_DEFAULTS)[key];
}

/** Whether a markdown body draws its rich references as bordered chips. */
export function useBoxedRefLinks(): boolean {
  return useBooleanPref("boxed_ref_links");
}

/** Whether an over-long reference title is cut to the chip's width cap. */
export function useTruncateRefTitle(): boolean {
  return useBooleanPref("truncate_ref_title");
}

/** Whether a card named twice in one body carries its title both times. */
export function useShowRepeatedRefTitle(): boolean {
  return useBooleanPref("show_repeated_ref_title");
}

/** Whether an off-site link in a markdown body opens in a new tab (T-552). */
export function useOpenExternalLinksInNewTab(): boolean {
  return useBooleanPref("open_external_links_in_new_tab");
}

/** What a project without an uploaded icon draws (T-555). */
export function useProjectIconFallback(): MePrefs["project_icon_fallback"] {
  const prefs = useQuery(prefsQuery).data;
  return (prefs ?? PREF_DEFAULTS).project_icon_fallback;
}

/** What a person without an uploaded avatar draws (T-555). */
export function useUserAvatarFallback(): MePrefs["user_avatar_fallback"] {
  const prefs = useQuery(prefsQuery).data;
  return (prefs ?? PREF_DEFAULTS).user_avatar_fallback;
}

/**
 * How far a board column's status colour reaches (T-915). Handed to orz as
 * is, never mapped through a table. A server that predates the key answers
 * without it, hence the second fallback.
 */
export function useBoardColumnTint(): MePrefs["board_column_tint"] {
  const prefs = useQuery(prefsQuery).data;
  return prefs?.board_column_tint ?? PREF_DEFAULTS.board_column_tint;
}

/**
 * Optimistic preference patch (T-97): the toggle flips instantly, and the
 * inbox is invalidated alongside because the server filters weak-unread
 * rows from /me/inbox with this same preference.
 */
export function usePatchPrefs() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: MePrefsPatch) => api.patchMyPrefs(patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: ["me-prefs"] });
      const before = queryClient.getQueryData<MePrefs>(["me-prefs"]);
      if (before) {
        queryClient.setQueryData<MePrefs>(["me-prefs"], {
          ...before,
          ...patch,
        });
      }
      return { before };
    },
    onError: (error, _patch, context) => {
      if (context?.before) {
        queryClient.setQueryData(["me-prefs"], context.before);
      }
      toastFailure("Couldn't save the setting", error);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["me-prefs"] });
      queryClient.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
}
