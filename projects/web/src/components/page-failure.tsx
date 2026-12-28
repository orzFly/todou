import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { type Query, useQueryClient } from "@tanstack/react-query";
import {
  type ErrorComponentProps,
  Link,
  useMatches,
  useParams,
} from "@tanstack/react-router";
import { FileQuestionIcon, FileWarningIcon, LockIcon } from "lucide-react";
import { useEffect } from "react";
import { meQuery } from "@/api/queries.ts";
import { PageTitle } from "@/components/shared/page-title.tsx";
import { isMissing, statusOf } from "@/lib/http-status.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";

/** What a page keeps clear round it, for a notice where there is no padding. */
export const NOTICE_MARGIN = "mx-(--todou-page-side) mt-(--todou-page-top)";

/**
 * The margin a notice brings where it stands in for a page that fills the
 * viewport: `<main>` has no padding of its own there (T-914).
 */
export function useNoticeMargin(): string | undefined {
  const fills = useMatches({
    select: (matches) => matches.some((m) => m.staticData.fillsViewport),
  });
  return fills ? NOTICE_MARGIN : undefined;
}

/**
 * What stands where a page was to be, when a read it waits for failed or it
 * broke while it was drawn. Every route has it (`defaultErrorComponent`), so
 * a failure takes the page and nothing round it: the header stays, and the
 * categories beside a page of settings (T-1247).
 *
 * Under a project a read that found nothing goes up to the project's own
 * boundary, which knows whether it is the project that is not there.
 */
export function RouteFailure({ error, reset }: ErrorComponentProps<Error>) {
  const margin = useNoticeMargin();
  const { slug } = useParams({ strict: false });
  if (isMissing(error)) {
    if (slug !== undefined) throw error;
    return <PageMissing className={margin} />;
  }
  if (statusOf(error) === 403) return <PageRefused className={margin} />;
  return <PageFailure error={error} reset={reset} className={margin} />;
}

/**
 * An address nothing answers to, or not to this reader: `/admin` says the same
 * to whoever does not administer the instance (T-660).
 */
export function PageMissing({ className }: { className?: string }) {
  const { slug } = useParams({ strict: false });
  return (
    <EmptyState
      className={className}
      orientation="vertical"
      icon={FileQuestionIcon}
      title={
        <PageTitle>
          This page does not exist, or you do not have access to it
        </PageTitle>
      }
      action={<WaysOut slug={slug} />}
    />
  );
}

/** The page is there, and this reader may not read what it shows. */
export function PageRefused({ className }: { className?: string }) {
  const { slug } = useParams({ strict: false });
  return (
    <EmptyState
      className={className}
      orientation="vertical"
      icon={LockIcon}
      title={<PageTitle>You do not have access to this page</PageTitle>}
      action={<WaysOut slug={slug} />}
    />
  );
}

/** Out of a page there is nothing to show on: the nearest place first. */
export function WaysOut({ slug }: { slug: string | undefined }) {
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {slug !== undefined && (
        <Button asChild size="sm">
          <Link
            to="/projects/$slug"
            params={{ slug }}
            activeOptions={NOT_CURRENT}
          >
            Issues
          </Link>
        </Button>
      )}
      <Button
        asChild
        size="sm"
        variant={slug === undefined ? "default" : "outline"}
      >
        <Link to="/projects" activeOptions={NOT_CURRENT}>
          All projects
        </Link>
      </Button>
    </div>
  );
}

/**
 * Part of the app itself that did not load, in each browser's words. The
 * failure is kept with the page's code, so drawing the page again would only
 * repeat it.
 */
const CODE_MISSING = /dynamically imported module|module script failed/;

/** A read that failed with no answer from before it. */
const failedCold = ({ state }: Query) =>
  state.status === "error" && state.data === undefined;

/** A read that failed, and the one control that asks for it again. */
export function PageFailure({
  error,
  reset,
  className,
}: {
  error: Error;
  reset: () => void;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const sessionLost = statusOf(error) === 401;

  // A failed read with nothing from before it stays in the cache as failed,
  // and a page that suspends on it throws again without asking: the page
  // could be left and come back to long after the server answers, and still
  // say this. Put back to not asked yet, it is asked for on the next visit.
  // What is on screen beside the page keeps its own failure and its Retry.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each failure anew. The page can be asked for again and fail again with this standing hidden meanwhile, never mounted afresh.
  useEffect(() => {
    void queryClient.resetQueries({ type: "inactive", predicate: failedCold });
  }, [queryClient, error]);

  // `AuthedLayout` answers for a session that ended, once the account's own
  // read says so; a page may be the first to hear of it.
  useEffect(() => {
    if (sessionLost) {
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    }
  }, [queryClient, sessionLost]);

  return (
    <LoadFailure
      orientation="vertical"
      icon={FileWarningIcon}
      message={<PageTitle>Couldn't load this page</PageTitle>}
      detail={error.message}
      onRetry={() => {
        if (CODE_MISSING.test(error.message)) {
          window.location.reload();
          return;
        }
        // The ones the shell shows as well, which the effect above left.
        void queryClient.resetQueries({ predicate: failedCold });
        reset();
      }}
      retrying={false}
      className={className}
    />
  );
}
