import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { useQueries, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Project } from "@todou/shared";
import { FolderIcon, PlusIcon } from "lucide-react";
import { inboxQuery, unreadCounts } from "@/api/inbox.ts";
import {
  listedProjectsQuery,
  projectWatchersQuery,
  useMayCreateProjects,
} from "@/api/queries.ts";
import { useProjectOrder } from "@/api/useProjectOrder.ts";
import { CreateProjectDialog } from "@/components/create-project-dialog.tsx";
import {
  ProjectCard,
  ProjectCardGrid,
} from "@/components/shared/project-card.tsx";
import { projectWatched } from "@/components/shared/project-watchers.tsx";
import { UnreadBadge } from "@/components/unread-badge.tsx";
import { useProjectRefs } from "@/lib/use-project-refs.ts";

/**
 * All projects (T-936): every project the sidebar lists, in its order, as a
 * card each. The sidebar's `Projects` heading and the project switcher's last
 * item lead here; `?new=1` opens New project over it.
 */
export function AllProjectsPage() {
  const projects = useSuspenseQuery(listedProjectsQuery);
  const inbox = useQuery(inboxQuery);
  const counts = unreadCounts(inbox.data);
  // The sidebar's and the switcher's order, so a project sits at the same
  // place in all three.
  const ordered = useProjectOrder(projects.data);
  const refs = useProjectRefs(projects.data);
  // One read per project, as the sidebar makes for its own dot.
  const watchers = useQueries({
    queries: ordered.map(({ project }) => projectWatchersQuery(project.slug)),
  });
  const mayCreate = useMayCreateProjects();
  const empty = projects.data.length === 0;

  const create = mayCreate ? (
    <Button size="sm" asChild>
      <Link to="/projects" search={{ new: true }}>
        <PlusIcon /> New project
      </Link>
    </Button>
  ) : undefined;

  return (
    <>
      <div className="space-y-6">
        <div className="flex min-h-11 items-center justify-between gap-2">
          <h1 className="font-heading text-title font-semibold">Projects</h1>
          {!empty && create}
        </div>
        {empty ? (
          <EmptyState
            icon={FolderIcon}
            title="No projects yet"
            action={create}
          />
        ) : (
          <ProjectCardGrid>
            {ordered.map(({ project, neverVisited }, index) => (
              <AllProjectsCard
                key={project.id}
                project={project}
                prefix={refs.get(project.slug)?.prefix ?? null}
                muted={neverVisited}
                online={projectWatched(watchers[index]?.data)}
                count={counts[project.slug] ?? 0}
              />
            ))}
          </ProjectCardGrid>
        )}
      </div>
      <CreateProjectDialog at="/projects" />
    </>
  );
}

function AllProjectsCard({
  project,
  prefix,
  muted,
  online,
  count,
}: {
  project: Project;
  prefix: string | null;
  muted: boolean;
  online: boolean;
  count: number;
}) {
  return (
    <ProjectCard
      project={{
        slug: project.slug,
        name: project.name,
        prefix,
        icon_url: project.icon_url,
      }}
      muted={muted}
      online={online}
      action={
        count > 0 ? (
          <>
            <UnreadBadge count={count} />
            <span className="sr-only">{count} unread</span>
          </>
        ) : undefined
      }
    >
      {project.description}
    </ProjectCard>
  );
}
