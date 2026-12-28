import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  useMatches,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { clsx } from "clsx";
import { FolderXIcon } from "lucide-react";
import { useEffect } from "react";
import { projectQuery } from "@/api/queries.ts";
import { useRecordProjectVisit } from "@/api/useProjectOrder.ts";
import { PageTitle } from "@/components/shared/page-title.tsx";
import { statusOf } from "@/lib/http-status.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";

// No project-name heading here: the shell's breadcrumb already carries it
// (T-88; the description stays on the projects overview). Live updates ride
// the shell's user-level stream (T-122), not a per-project subscription.
export function ProjectLayout() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Non-blocking: the page renders against the requested slug, which the
  // server resolves either way, and swaps the URL once the answer lands.
  // Errors are thrown rather than left in query state so the route's
  // errorComponent can answer for them — an unresolvable slug used to
  // render nothing at all.
  //
  // A 404 under a child route that resolves its own address is the one
  // exception: a card's old address stays valid after the reader loses
  // access to the project that once held it, and only the card's own route
  // knows where the card went. Throwing here would replace that redirect
  // with a dead end.
  const childOwnsMiss = useMatches({
    select: (matches) => matches.some((m) => m.staticData.resolvesProjectMiss),
  });
  const project = useQuery({
    ...projectQuery(slug),
    throwOnError: (error, query) => {
      // A warm-state failure (data still cached) is no reason to throw: the
      // page can keep rendering the last good answer while refetches fail,
      // and throwing here would replace the whole shell — the guard and
      // every draft under this layout with it — via ProjectRouteError's
      // non-404 rethrow. The check below is the cold-start question only:
      // has this query ever answered?
      if (query.state.data !== undefined) return false;
      return statusOf(error) !== 404 || !childOwnsMiss;
    },
  });
  const canonical = project.data?.slug;

  useEffect(() => {
    if (canonical === undefined || canonical === slug) return;
    // Only the project segment moves; deep links keep their tail. replace,
    // because the retired spelling is not a place to go back to.
    navigate({
      to: pathname.replace(
        `/projects/${encodeURIComponent(slug)}`,
        `/projects/${encodeURIComponent(canonical)}`,
      ),
      replace: true,
    });
  }, [canonical, slug, pathname, navigate]);

  // Feed the frecency ordering (T-76) — under the canonical name, so a
  // retired slug never earns its own entry in the switcher's history.
  useRecordProjectVisit(canonical);

  return <Outlet />;
}

/**
 * A slug that resolves to nothing — never used, or retired and since taken
 * by a project this viewer cannot read. Anything else is not ours to
 * explain, so it goes back up to the router's own error boundary.
 */
export function ProjectRouteError({ error }: { error: Error }) {
  // A page that fills the viewport takes `<main>` without the shell's padding
  // (T-914). This stands in for the page, and is no surface to the edges.
  const fills = useMatches({
    select: (matches) => matches.some((m) => m.staticData.fillsViewport),
  });
  if (statusOf(error) !== 404) throw error;
  return <ProjectMissing className={clsx(fills && "mx-4 mt-3")} />;
}

export function ProjectMissing({ className }: { className?: string }) {
  return (
    <EmptyState
      className={className}
      orientation="vertical"
      icon={FolderXIcon}
      title={
        <PageTitle>
          This project does not exist, or you do not have access to it
        </PageTitle>
      }
      action={
        <Button asChild size="sm">
          <Link to="/projects" activeOptions={NOT_CURRENT}>
            All projects
          </Link>
        </Button>
      }
    />
  );
}
