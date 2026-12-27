import { queryOptions } from "@tanstack/react-query";
import {
  ISSUE_LIST_PAGE_SIZE,
  type UserIssueItem,
  UserIssueRole,
  UserIssueState,
} from "@todou/shared";
import {
  type IssuePages,
  LIST_PAGING,
  pagedMeta,
  readIssuePages,
  shareIssuePages,
} from "@/api/issue-pages.ts";
import { api } from "@/api/queries.ts";
import {
  type ActivityDateSearch,
  activityDateSearchParams,
  parseActivityDateSearch,
} from "@/lib/activity-calendar-search.ts";

const userKey = (ref: string) => ["user", ref] as const;

/**
 * One account's public identity. 60s staleTime, the metadata cadence: the
 * login an avatar render from here follow a rename eventually, never
 * instantly, which is the same freshness a member chip gets.
 */
export const userQuery = (ref: string) =>
  queryOptions({
    queryKey: userKey(ref),
    queryFn: async ({ client, signal }) => {
      const user = await api.getUser(ref);
      // Nobody is waiting on the key this writes, so it has to honour this
      // fetch's own cancellation: `api.getUser` takes no signal, and a
      // response landing after a logout `clear()` would otherwise rebuild
      // the cache that logout had just emptied, marked fresh (T-414).
      if (signal.aborted) return user;
      // One row, two addresses. What an id read returns also answers the
      // login key the redirect is about to subscribe to (and the reverse),
      // or every id address costs two reads. A login may not be all digits
      // (`LoginInput`), so this comparison tells the two spellings apart.
      const alias = ref === user.login ? String(user.id) : user.login;
      client.setQueryData(userKey(alias), user);
      return user;
    },
    staleTime: 60_000,
  });

export type UserIssuesFilters = {
  ref: string;
  role: UserIssueRole;
  state: UserIssueState;
};

/**
 * The user page's search params (T-374), so the route and anything that
 * renders it read one definition. Defaults stay out of the URL: the address
 * somebody shares says only what they changed.
 */
export function userSearchSchema(search: Record<string, unknown>): {
  role?: UserIssueRole;
  state?: UserIssueState;
} & ActivityDateSearch {
  const role = UserIssueRole.safeParse(search.role);
  const state = UserIssueState.safeParse(search.state);
  return {
    ...(role.success && role.data !== "any" ? { role: role.data } : {}),
    ...(state.success && state.data !== "open" ? { state: state.data } : {}),
    ...parseActivityDateSearch(search),
  };
}

/** Public URL fields only; the route validator also returns notice metadata. */
export function userSearchParams(search: Record<string, unknown>) {
  return activityDateSearchParams(userSearchSchema(search));
}

/**
 * Someone's cards (T-374), every page read so far in one entry. The filters
 * are in the key, so switching one lands on its own cache entry rather than
 * refetching over the old rows.
 */
export const userIssuesQuery = ({ ref, role, state }: UserIssuesFilters) =>
  queryOptions({
    queryKey: ["user-issues", ref, role, state],
    meta: pagedMeta(LIST_PAGING),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<IssuePages<UserIssueItem>> =>
      readIssuePages(context, LIST_PAGING, async (after, limit) => {
        const page = await api.listUserIssues(ref, {
          role,
          state,
          ...(limit === ISSUE_LIST_PAGE_SIZE ? {} : { limit }),
          ...(after === undefined ? {} : { after }),
        });
        // The cursor names where a page ended even when that is the end of
        // the list; whether anything follows is `has_more`'s to say.
        return {
          items: page.items,
          next_cursor: page.has_more ? page.next_cursor : null,
        };
      }),
  });

export const userProjectsQuery = (ref: string) =>
  queryOptions({
    queryKey: ["user-projects", ref],
    queryFn: () => api.listUserProjects(ref),
  });
