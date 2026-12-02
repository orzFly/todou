import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FolderIcon } from "lucide-react";
import { useId, useMemo } from "react";
import { userProjectsQuery } from "@/api/users.ts";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/** Rows to occupy the list while the seats load, at the height one holds. */
const SKELETONS = [0, 1, 2];

/**
 * Where this person holds a seat, and at what role (T-374) — narrowed to the
 * projects the reader can see.
 *
 * A row rather than the projects home's card (T-390): this list stands in the
 * user page's sidebar, which is a single narrow column, and the card carries a
 * three-line description built for a three-across grid. The seats are here to
 * say *where* this person works, and the reader is one click from the project
 * itself for everything else.
 */
export function UserProjectsSection({ login }: { login: string }) {
  const query = userProjectsQuery(login);
  const projects = useQuery(query);
  const data = projects.data;
  const items = data?.items;
  const hasContent = data !== undefined;
  const { replace, notice } = useReadFailure(
    [projects.isError ? projects.error : null],
    hasContent,
    query.queryKey,
  );
  // `useProjectRefs` memoizes on the array's identity, so a `map` taken fresh
  // per render would rematch the whole directory on every one of them.
  const seats = useMemo(() => items?.map((item) => item.project), [items]);
  const refs = useProjectRefs(seats);
  const headingId = useId();

  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId}>Their projects</h2>
        </CardTitle>
      </CardHeader>
      {notice && (
        <CardContent>
          <RefreshFailure
            what="these projects"
            detail={notice}
            onRetry={() => projects.refetch()}
            retrying={projects.isFetching}
          />
        </CardContent>
      )}

      {replace ? (
        <CardContent>
          <LoadFailure
            orientation="horizontal"
            icon={FolderIcon}
            message="Couldn't load these projects"
            detail={replace}
            onRetry={() => projects.refetch()}
            retrying={projects.isFetching}
          />
        </CardContent>
      ) : !hasContent ? (
        <CardContent>
          <DelayedSkeleton className="space-y-2">
            {SKELETONS.map((i) => (
              <Skeleton key={i} className="h-11" />
            ))}
          </DelayedSkeleton>
        </CardContent>
      ) : data.items.length === 0 ? (
        <CardContent>
          <EmptyState
            orientation="horizontal"
            icon={FolderIcon}
            title="No projects you are both in"
          />
        </CardContent>
      ) : (
        <List purpose="collection">
          <ul>
            {data.items.map((item) => (
              <ListItem key={item.project.id} asChild>
                <li>
                  <Link
                    to="/projects/$slug"
                    params={{ slug: item.project.slug }}
                    className="flex items-center gap-2.5 px-3 py-2 transition-colors hover:bg-accent/50"
                  >
                    <ProjectIcon
                      aria-hidden="true"
                      project={{
                        slug: item.project.slug,
                        name: item.project.name,
                        prefix: refs.get(item.project.slug)?.prefix ?? null,
                        icon_url: item.project.icon_url,
                      }}
                      className="size-7 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {item.project.name}
                    </span>
                    <span
                      data-slot="role"
                      className="shrink-0 text-ui-sm text-muted-foreground"
                    >
                      {item.role}
                    </span>
                  </Link>
                </li>
              </ListItem>
            ))}
          </ul>
        </List>
      )}
    </Card>
  );
}
