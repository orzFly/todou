import { useRouterState } from "@tanstack/react-router";
import {
  type CapabilityId,
  can,
  type MemberRole,
  type Project,
} from "@todou/shared";
import { useCallback, useMemo } from "react";
import {
  BOARD_ROUTE,
  INSIGHTS_ROUTE,
  LIST_ROUTE,
  NEW_ISSUE_ROUTE,
  SEARCH_ROUTE,
  SETTINGS_ROUTE,
} from "@/lib/layout.ts";

/**
 * Where a switch to another project lands (T-973): the same kind of page
 * there, wherever there is one and the reader's role there may see it. The
 * sidebar's project rows and the header's project switcher both ask this,
 * so the two can never land in different places.
 */

/** A page of a project that a switch can land on. */
export type ProjectPage =
  | "/projects/$slug"
  | "/projects/$slug/board"
  | "/projects/$slug/insights"
  | "/projects/$slug/settings"
  | "/projects/$slug/settings/members"
  | "/projects/$slug/settings/statuses"
  | "/projects/$slug/settings/labels"
  | "/projects/$slug/settings/references"
  | "/projects/$slug/issues/new"
  | "/projects/$slug/search";

/** Where the reader is: the deepest route on screen. */
export type SwitchPlace = {
  routeId: string | undefined;
  slug: string | undefined;
  search: Record<string, unknown>;
};

export type SwitchTarget = {
  to: ProjectPage;
  search: Record<string, unknown>;
};

const LIST: SwitchTarget = { to: "/projects/$slug", search: {} };

const SETTINGS_CATEGORIES: Record<string, ProjectPage> = {
  [`${SETTINGS_ROUTE}/`]: "/projects/$slug/settings",
  [`${SETTINGS_ROUTE}/members`]: "/projects/$slug/settings/members",
  [`${SETTINGS_ROUTE}/statuses`]: "/projects/$slug/settings/statuses",
  [`${SETTINGS_ROUTE}/labels`]: "/projects/$slug/settings/labels",
  [`${SETTINGS_ROUTE}/references`]: "/projects/$slug/settings/references",
};

/**
 * The search params a page carries to another project: only those that mean
 * the same thing there. Every other one names something by this project's
 * ids — a status, a label, a day picked on its calendar — and stays behind.
 */
const CARRIED: Record<string, readonly string[]> = {
  [INSIGHTS_ROUTE]: ["range", "from", "to", "grain"],
  [NEW_ISSUE_ROUTE]: [
    "quote_project",
    "quote_issue",
    "quote_comment",
    "quote_part",
  ],
  [SEARCH_ROUTE]: ["q", "in"],
};

function pick(
  search: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (search[key] !== undefined) out[key] = search[key];
  }
  return out;
}

/** The params at `routeId` that a switch could carry, and nothing else. */
export function carriedSearch(
  routeId: string | undefined,
  search: Record<string, unknown>,
): Record<string, unknown> {
  const keys = routeId === undefined ? undefined : CARRIED[routeId];
  return keys === undefined ? {} : pick(search, keys);
}

/**
 * A role the server did not say counts as allowed, as the project tabs
 * count it: an older server leaves `viewer_role` out of every row.
 */
const allows = (role: MemberRole | undefined, capability: CapabilityId) =>
  role === undefined || can(role, capability);

/**
 * The page in the other project that matches `place`, for a reader holding
 * `role` there. The list is the fallback: every member may read it.
 */
export function switchTarget(
  place: SwitchPlace,
  role: MemberRole | undefined,
): SwitchTarget {
  const { routeId, slug } = place;
  const search = carriedSearch(routeId, place.search);
  switch (routeId) {
    case LIST_ROUTE:
      return LIST;
    case BOARD_ROUTE:
      return { to: "/projects/$slug/board", search: {} };
    case INSIGHTS_ROUTE:
      return allows(role, "insights.read")
        ? { to: "/projects/$slug/insights", search }
        : LIST;
    case SEARCH_ROUTE:
      return allows(role, "search.run")
        ? { to: "/projects/$slug/search", search }
        : LIST;
    case NEW_ISSUE_ROUTE: {
      if (!allows(role, "issue.create")) return LIST;
      if (search.quote_issue === undefined) {
        return { to: "/projects/$slug/issues/new", search: {} };
      }
      // The quote still names the card it came from, which a switch moves
      // into another project unless the address says which one it is.
      const from = search.quote_project ?? slug;
      return {
        to: "/projects/$slug/issues/new",
        search:
          from === undefined ? search : { ...search, quote_project: from },
      };
    }
    default: {
      const category =
        routeId === undefined ? undefined : SETTINGS_CATEGORIES[routeId];
      if (category === undefined) return LIST;
      return allows(role, "member.list") ? { to: category, search: {} } : LIST;
    }
  }
}

/** What a `Link` to the switch's target takes. */
export type SwitchLink = SwitchTarget & { params: { slug: string } };

/**
 * Each project's link from where the reader is, for a row that is a real
 * link and needs its address before anyone clicks it.
 *
 * Read off the matches on screen, as `useLayout` reads them, and selected
 * as one string, so a render of the router that leaves the place and its
 * carried params as they were re-renders no row.
 */
export function useProjectSwitch(): (
  project: Pick<Project, "slug" | "viewer_role">,
) => SwitchLink {
  const key = useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined) return "";
      const slug = (deepest.params as { slug?: string }).slug;
      return JSON.stringify([
        deepest.routeId,
        slug ?? null,
        carriedSearch(
          deepest.routeId,
          deepest.search as Record<string, unknown>,
        ),
      ]);
    },
  });
  const place = useMemo<SwitchPlace>(() => {
    if (key === "") return { routeId: undefined, slug: undefined, search: {} };
    const [routeId, slug, search] = JSON.parse(key) as [
      string,
      string | null,
      Record<string, unknown>,
    ];
    return { routeId, slug: slug ?? undefined, search };
  }, [key]);
  return useCallback(
    (project) => ({
      ...switchTarget(place, project.viewer_role),
      params: { slug: project.slug },
    }),
    [place],
  );
}
