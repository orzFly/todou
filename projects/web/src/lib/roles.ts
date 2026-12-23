import { type MemberRole, roleCovers, roleRankOf } from "@todou/shared";

/**
 * `want` where the ceiling covers it, else the ceiling's own role; null when
 * nothing is allowed at all (T-340). A machine's role has to be one its
 * owner's covers, and both places that add one — the project settings page
 * and the agent's own projects dialog — have to apply the same cap, or the
 * one that does not sends the ordinary path into a 409.
 *
 * `undefined` is a ceiling nobody stated: a server from before the field.
 * It reads as null rather than as "no limit", because the client parses no
 * schema at runtime and a missing field would otherwise arrive as an
 * unbounded one.
 * Future desired roles and ceilings cannot produce a known grant either.
 * Validate the required desired role even when the ceiling is absent.
 */
export function cappedRole(
  want: MemberRole,
  ceiling: MemberRole | null | undefined,
): MemberRole | null {
  const wantRank = roleRankOf(want);
  const ceilingRank = ceiling == null ? undefined : roleRankOf(ceiling);
  if (wantRank === undefined || ceilingRank === undefined || ceiling == null) {
    return null;
  }
  return roleCovers(ceiling, want) ? want : ceiling;
}
