import {
  QueryClient,
  queryOptions,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  type CapabilityId,
  can,
  type MemberRole,
  ORIGIN_HEADER,
  type Project,
  ProjectWatchers,
  TodouClient,
  TodouError,
  WatchersOverview,
} from "@todou/shared";
import { whenLetGo } from "@/api/held-lists.ts";

/**
 * This tab, as far as the server is concerned (T-275). Minted once per
 * module evaluation, so every tab gets its own, and sent on every request;
 * the writes that emit a `me` event echo it back, which is how a tab
 * recognizes its own write and skips invalidating twice.
 *
 * randomUUID needs a secure context and is missing under happy-dom, so the
 * fallback is not decoration — the value only has to be unlikely to collide
 * with another tab of the same account.
 */
export const clientOrigin =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * Same-origin client; vite dev proxies /api to the todou server.
 * Batching is off under vitest (MODE=test): the suites stub fetch with
 * per-path fake servers that must keep seeing plain GETs.
 */
export const api = new TodouClient({
  batch: import.meta.env.MODE !== "test",
  headers: { [ORIGIN_HEADER]: clientOrigin },
});

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: (failureCount, error) => {
        // Auth/permission failures never resolve by retrying.
        const status = (error as { status?: number }).status;
        if (status !== undefined && status >= 400 && status < 500) return false;
        return failureCount < 2;
      },
    },
  },
});

/**
 * Metadata queries carry a 60s staleTime: the SSE change feed invalidates
 * them per entity the moment they actually change (and reconnects run a
 * broad compensation), so remount-driven refetching buys nothing. Content
 * queries (issues, timeline, spec) stay on the 5s default.
 */
const METADATA_STALE_MS = 60_000;

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => api.me(),
  staleTime: METADATA_STALE_MS,
  retry: false,
});

// The mode is fixed for the server's lifetime; never refetch mid-session.
export const authModeQuery = queryOptions({
  queryKey: ["auth-mode"],
  queryFn: () => api.authMode(),
  staleTime: Number.POSITIVE_INFINITY,
});

export const myIdentitiesQuery = queryOptions({
  queryKey: ["my-identities"],
  queryFn: () => api.listMyIdentities(),
});

// The server's version only moves on deploy; the focus refetch (react-query's
// default) is what lets the footer settle once both halves are restarted.
export const versionQuery = queryOptions({
  queryKey: ["server-version"],
  queryFn: () => api.version(),
  staleTime: 5 * 60_000,
});

export const projectsQuery = queryOptions({
  queryKey: ["projects"],
  queryFn: () => api.listProjects(),
  staleTime: METADATA_STALE_MS,
});

/**
 * The projects the home sidebar and the project switcher list (T-909). An
 * instance admin reaches every project without a membership row, and listing
 * all of them buried the ones they work in; the rest of the app (completion,
 * references, move targets, search) still reads every project. A server that
 * predates `viewer_is_member` omits it, which keeps the project.
 */
export const listedProjectsQuery = queryOptions({
  ...projectsQuery,
  select: (projects: Project[]) =>
    projects.filter((project) => project.viewer_is_member !== false),
});

/**
 * Whether the signed-in account may create a project now (T-660). Read only
 * to decide whether New project is drawn at all, so a failed read draws it:
 * the server refuses the create anyway.
 */
export const myProjectCreationQuery = queryOptions({
  queryKey: ["me", "project-creation"],
  queryFn: () => api.getMyProjectCreation(),
  staleTime: METADATA_STALE_MS,
});

/**
 * Whether New project is drawn. Only "instance admins only" takes it away: a
 * limit reached is temporary, and the dialog then says why the create was
 * refused. Loading and a failed read draw it.
 */
export function useMayCreateProjects(): boolean {
  return useQuery(myProjectCreationQuery).data?.reason !== "admins_only";
}

/** Who may create projects, as stored: the instance admin's own page. */
export const projectCreationSettingsQuery = queryOptions({
  queryKey: ["admin", "project-creation"],
  queryFn: () => api.getProjectCreationSettings(),
});

/**
 * The instance's own name and logos (T-1203), for the page that changes them;
 * what everything else draws is what the server wrote into the page.
 */
export const adminBrandingQuery = queryOptions({
  queryKey: ["admin", "branding"],
  queryFn: () => api.getBranding(),
});

/** Every account, people and agents (T-909): Administration → Users. */
export const adminUsersQuery = queryOptions({
  queryKey: ["admin", "users"],
  queryFn: () => api.listAdminUsers(),
});

/** Every project, with its creator and member count (T-909). */
export const adminProjectsQuery = queryOptions({
  queryKey: ["admin", "projects"],
  queryFn: () => api.listAdminProjects(),
});

/** One account's own project limit (T-660), on its admin page. */
export const userProjectLimitQuery = (id: number) =>
  queryOptions({
    queryKey: ["admin", "users", id, "project-limit"],
    queryFn: () => api.getUserProjectLimit(id),
  });

export const projectQuery = (slug: string) =>
  queryOptions({
    queryKey: ["project", slug],
    queryFn: () => api.getProject(slug),
    staleTime: METADATA_STALE_MS,
  });

/**
 * Live agent watchers (T-540). Never stale by time: the feed's `watchers`
 * event and its reconnect catch-up are what invalidate them.
 *
 * Parsed, unlike most reads here: presence is decoration on pages that have
 * to stand without it, so an answer of the wrong shape becomes a failed read,
 * which every surface renders as nothing, rather than a page that throws.
 */
export const watchersQuery = queryOptions({
  queryKey: ["watchers"],
  queryFn: async () => WatchersOverview.parse(await api.watchers()),
  staleTime: Number.POSITIVE_INFINITY,
});

export const projectWatchersQuery = (slug: string) =>
  queryOptions({
    queryKey: ["watchers", slug],
    queryFn: whenLetGo(async () =>
      ProjectWatchers.parse(await api.projectWatchers(slug)),
    ),
    staleTime: Number.POSITIVE_INFINITY,
  });

export const statusesQuery = (slug: string) =>
  queryOptions({
    queryKey: ["statuses", slug],
    queryFn: whenLetGo(() => api.listStatuses(slug)),
    staleTime: METADATA_STALE_MS,
  });

export const statusUsageQuery = (slug: string) =>
  queryOptions({
    queryKey: ["statuses", slug, "usage"],
    queryFn: () => api.statusUsage(slug),
  });

export const labelsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["labels", slug],
    queryFn: () => api.listLabels(slug),
    staleTime: METADATA_STALE_MS,
  });

/**
 * Under `labels` so a label event refetches it too. Content staleness, not
 * metadata's: the counts move with every issue write, and no issue event
 * reaches this key.
 */
export const labelUsageQuery = (slug: string) =>
  queryOptions({
    queryKey: ["labels", slug, "usage"],
    queryFn: () => api.labelUsage(slug),
  });

export const membersQuery = (slug: string) =>
  queryOptions({
    queryKey: ["members", slug],
    // A guest is refused the list (T-788), and the list, board, card and
    // new-issue pages all suspend on it to name assignees and authors. An
    // empty list is the honest reading for that viewer: every page still
    // renders, people fall back to the refs the payloads already carry.
    queryFn: () =>
      api.listMembers(slug).catch((err: unknown) => {
        if (err instanceof TodouError && err.status === 403) return [];
        throw err;
      }),
    staleTime: METADATA_STALE_MS,
  });

// Agents told to stop asking for access here (T-280). Invalidated by the
// `member` branch of the change feed, which is the entity these writes
// announce themselves as.
export const accessDenialsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["access-denials", slug],
    queryFn: () => api.listAccessDenials(slug),
    staleTime: METADATA_STALE_MS,
  });

/**
 * The invite links into a project that still work (T-674). Any member change
 * may end one or use it up, so the change feed reads it again with those.
 */
export const invitesQuery = (slug: string) =>
  queryOptions({
    queryKey: ["invites", slug],
    queryFn: () => api.listInvites(slug),
    staleTime: METADATA_STALE_MS,
  });

/**
 * Whether the viewer holds a capability here, answered by the same catalog
 * the server gates on. Hiding is cosmetic — the server decides either way —
 * but an affordance that 403s on click is worse than no affordance.
 *
 * Reads `viewer_role` rather than the member list, so an instance admin
 * (admin everywhere, with no membership row) is not mistaken for a stranger.
 */
export function useCan(slug: string, cap: CapabilityId): boolean {
  return can(useViewerRole(slug), cap);
}

/**
 * What the viewer is here, for a page that asks about more than one
 * capability, or about rows of the viewer's own (`canOver`). Null is nobody.
 */
export function useViewerRole(slug: string): MemberRole | null {
  return useSuspenseQuery(projectQuery(slug)).data.viewer_role ?? null;
}

/**
 * `useCan` for a component that must not suspend — a list body under a
 * boundary kept for the focus in the search box (T-381), a board that a
 * project failing to load must not take away. Until the project answers it
 * goes by `known`, a role some other read already gave, and reads false
 * without one. Nothing above has waited for the project, so what is drawn on
 * a false of that kind can change under the reader (T-1088).
 */
export function useCanIfLoaded(
  slug: string,
  cap: CapabilityId,
  known?: MemberRole,
): boolean {
  const project = useQuery(projectQuery(slug));
  return can(project.data?.viewer_role ?? known ?? null, cap);
}

/**
 * `useCan` for a read that should be sent unless the project has already
 * said it would be refused — a guest's usage counts (T-788). Never fetches
 * the project itself: where it is not cached yet, the request going out and
 * failing costs less than holding it back for everyone.
 */
export function useNotRefused(slug: string, cap: CapabilityId): boolean {
  const project = useQuery({ ...projectQuery(slug), enabled: false });
  const role = project.data?.viewer_role;
  return role === undefined || can(role, cap);
}

/**
 * Whether the viewer administers this project — the gate behind every
 * admin-only affordance the UI hides. Hiding is cosmetic: the server decides,
 * and an instance admin (who is an admin everywhere without a membership row)
 * reads false here and is still allowed through.
 */
export function useIsProjectAdmin(slug: string): boolean {
  const me = useSuspenseQuery(meQuery);
  const members = useSuspenseQuery(membersQuery(slug));
  return members.data.some(
    (m) => m.user.id === me.data.id && m.role === "admin",
  );
}

export const agentsQuery = queryOptions({
  queryKey: ["agents"],
  queryFn: () => api.listAgents(),
});

// Always `all`: the User / Agents / All segments each show a count, so the
// page needs every row whichever segment is open, and filters locally.
export const myTokensQuery = queryOptions({
  queryKey: ["my-tokens"],
  queryFn: () => api.listMyTokens("all"),
});

// One call covers every agent, so the Projects column shares a single cache
// entry across all the rows instead of a query per agent.
export const agentMembershipsQuery = queryOptions({
  queryKey: ["agent-memberships"],
  queryFn: () => api.listAgentMemberships(),
  staleTime: METADATA_STALE_MS,
});

// A pending CLI authorization expires in 15 minutes and disappears the
// moment it is answered, so nothing here is worth caching or retrying.
export const cliAuthRequestQuery = (code: string) =>
  queryOptions({
    queryKey: ["cli-auth-request", code],
    queryFn: () => api.getCliAuthRequestByCode(code),
    staleTime: 0,
    retry: false,
  });
