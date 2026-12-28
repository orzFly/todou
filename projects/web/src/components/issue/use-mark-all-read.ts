import { type ReadCards, useMarkAllReadAction } from "@/api/reads.ts";

/**
 * "Mark all read" (T-100). One action for both scopes of `PUT /me/read`:
 * with a `slug` it sweeps that project, without one every project the
 * caller can read.
 *
 * For a toolbar's command (T-797), which is never disabled on an empty scope:
 * one that comes and goes is worse there than one that occasionally does
 * nothing. Sweeping twice is harmless: positions only move forward.
 */
export function useMarkAllRead(
  slug?: string,
  scopeName?: string,
  /** When what the reader sees of it was read; now, where left out. */
  upTo?: string,
  /** Only these cards of it (T-1177). */
  cards?: readonly ReadCards[],
) {
  const { mutate, isPending } = useMarkAllReadAction();
  const scope = scopeName ?? (slug === undefined ? "everything" : slug);
  return {
    /** The accessible name of an icon, which says what the sweep covers. */
    label: `Mark ${scope} as read`,
    /** Of a button that reads "Mark all read": what is seen comes first. */
    wordedLabel: `Mark all read in ${scope}`,
    pending: isPending,
    markAllRead: () => mutate({ slug, scope, upTo, cards }),
  };
}
