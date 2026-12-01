import {
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  GoneError,
  MovedError,
  type SpecInfo,
  SpecPushedPayload,
  TodouError,
  TodouNetworkError,
} from "@todou/shared";
import { issueQuery } from "@/api/issues.ts";
import { api, meQuery } from "@/api/queries.ts";
import {
  computeVersionStats,
  type SpecFileStat,
} from "@/lib/spec-version-stats.ts";

export class SpecReadError extends Error {
  readonly status?: number;

  constructor(error: unknown) {
    super(error instanceof Error ? error.message : "Couldn't load the spec");
    this.name = "SpecReadError";
    this.cause = error;
    this.status = error instanceof TodouError ? error.status : undefined;
  }
}

/**
 * The card a spec address names is not there for this reader. `status` is
 * set so the global retry rule, which gives up on 4xx, gives up on this too.
 */
export class MissingIssueError extends Error {
  readonly status = 404;

  constructor(cause: TodouError) {
    super(cause.message);
    this.name = "MissingIssueError";
    this.cause = cause;
  }
}

async function readSpecFiles(
  slug: string,
  issueNumber: number,
  version?: number,
) {
  try {
    return await api.getSpecFiles(slug, issueNumber, version);
  } catch (error) {
    if (
      error instanceof MovedError ||
      error instanceof GoneError ||
      (error instanceof TodouError && error.status === 404)
    ) {
      throw error;
    }
    if (error instanceof TodouError || error instanceof TodouNetworkError) {
      throw new SpecReadError(error);
    }
    throw error;
  }
}

/**
 * Spec overview; resolves null (not an error) when the issue has no spec,
 * and rejects with `MissingIssueError` when there is no issue.
 */
export const specQuery = (slug: string, issueNumber: number) =>
  queryOptions({
    queryKey: ["spec", slug, issueNumber],
    queryFn: async ({ client }) => {
      try {
        return await api.getSpec(slug, issueNumber);
      } catch (error) {
        if (!(error instanceof TodouError && error.status === 404)) throw error;
      }
      // `/spec` answers the same 404 for a card with no spec and for no card
      // at all (T-876), so the card itself is asked. Through the cache: the
      // title controller reads this card on the spec route already. No retry
      // of its own, because a failure here fails this query, which retries.
      try {
        await client.fetchQuery({
          ...issueQuery(slug, issueNumber),
          retry: false,
        });
      } catch (error) {
        if (error instanceof TodouError && error.status === 404) {
          throw new MissingIssueError(error);
        }
        throw error;
      }
      return null;
    },
  });

export const specFilesQuery = (
  slug: string,
  issueNumber: number,
  version?: number,
) =>
  queryOptions({
    // Version snapshots are immutable, so old versions can cache forever;
    // "current" (undefined) must follow pushes via SSE invalidation.
    queryKey: ["spec-files", slug, issueNumber, version ?? "current"],
    queryFn: () => readSpecFiles(slug, issueNumber, version),
    staleTime: version === undefined ? 5_000 : Number.POSITIVE_INFINITY,
  });

export const specCommentsQuery = (slug: string, issueNumber: number) =>
  queryOptions({
    queryKey: ["spec", slug, issueNumber, "comments"],
    queryFn: () => api.getSpecComments(slug, issueNumber),
  });

/** Refresh mutable projections; versioned file snapshots stay valid. */
export function invalidateSpecState(
  queryClient: QueryClient,
  slug: string,
  issueNumber: number,
) {
  return Promise.all(
    [
      ["spec", slug, issueNumber],
      ["issue", slug, issueNumber],
      ["issues", slug],
      ["timeline", slug, issueNumber],
      ["inbox"],
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}

/**
 * The spec surfaces of the issue page, gated on the denormalized
 * `spec_version` the issue payload already carries (T-23): the page has
 * the issue in cache by the time these mount, so spec-less issues (the
 * common case) skip both the 404 probe and the spec_pushed timeline
 * query entirely. An SSE spec push invalidates the issue alongside the
 * spec keys, so the queries wake up on their own.
 */
export function useIssueSpec(slug: string, issueNumber: number) {
  const issue = useQuery(issueQuery(slug, issueNumber));
  const hasSpec = issue.data?.spec_version != null;
  const spec = useQuery({
    ...specQuery(slug, issueNumber),
    enabled: hasSpec,
  });
  const latest = useQuery({
    ...latestSpecPushQuery(slug, issueNumber),
    enabled: hasSpec,
  });
  return { spec, latest };
}
export function viewerApprovedCurrentRound(
  info: SpecInfo | null | undefined,
  viewerId: number | undefined,
  version: number,
): boolean {
  return (
    viewerId !== undefined &&
    info?.current_version === version &&
    info.viewer_review?.user_id === viewerId &&
    info.viewer_review?.approved_in_current_round === true
  );
}

export function useViewerApprovedCurrentRound(
  slug: string,
  issueNumber: number,
  version: number,
): boolean {
  const info = useQuery(specQuery(slug, issueNumber)).data;
  const me = useQuery(meQuery).data;
  return viewerApprovedCurrentRound(info, me?.id, version);
}

/**
 * Whether the reader is the account that pushed `version`. Two surfaces
 * turn on it and must agree: the version card hides its review CTA, and the
 * submit dialog disables the two verdicts — the server refuses a verdict
 * from this account (`comment` excepted, T-277), and a button that only
 * produces a 403 toast should say so before the click.
 */
export function useIsVersionPusher(
  slug: string,
  issueNumber: number,
  version: number,
): boolean {
  const info = useQuery(specQuery(slug, issueNumber)).data;
  const me = useQuery(meQuery).data;
  const pushedBy = info?.versions.find((v) => v.number === version)?.author.id;
  return me !== undefined && pushedBy === me.id;
}

/** Newest spec_pushed timeline event — the anchor target of the issue-page
 *  spec entry (T-63) and the payload source for its stats. */
export const latestSpecPushQuery = (slug: string, issueNumber: number) =>
  queryOptions({
    queryKey: ["spec", slug, issueNumber, "latest-push"],
    queryFn: async () => {
      const page = await api.getTimeline(slug, issueNumber, {
        types: "spec_pushed",
        last: true,
        limit: 100,
      });
      const event = page.items.findLast((item) => item.type === "event");
      if (event === undefined || event.type !== "event") return null;
      const payload = SpecPushedPayload.safeParse(event.payload);
      return payload.success
        ? { eventId: event.id, payload: payload.data }
        : null;
    },
  });

/**
 * Per-file git stats of one push, computed from the immutable version
 * snapshots with lazily-loaded jsdiff (T-59). Shared between the timeline
 * version card and the issue-page spec surfaces — one cache entry per
 * version.
 */
export const specVersionStatsQuery = (
  slug: string,
  issueNumber: number,
  payload: SpecPushedPayload,
) =>
  queryOptions({
    queryKey: ["spec-version-stats", slug, issueNumber, payload.version],
    staleTime: Number.POSITIVE_INFINITY,
    // Version snapshots go through the query cache (they are immutable,
    // specFilesQuery caches them forever): adjacent stats queries share
    // the versions they have in common — v2's "before" is v1's "after".
    queryFn: async ({ client }): Promise<SpecFileStat[]> => {
      const [{ diffLines }, after, before] = await Promise.all([
        import("diff"),
        client.fetchQuery(specFilesQuery(slug, issueNumber, payload.version)),
        payload.version > 1
          ? client.fetchQuery(
              specFilesQuery(slug, issueNumber, payload.version - 1),
            )
          : Promise.resolve(null),
      ]);
      return computeVersionStats(
        payload,
        new Map(before?.files.map((f) => [f.path, f.body]) ?? []),
        new Map(after.files.map((f) => [f.path, f.body])),
        diffLines,
      );
    },
  });
