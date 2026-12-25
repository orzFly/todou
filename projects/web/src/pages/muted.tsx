import { Button } from "@orz/ui/components/button";
import { Card, CardHeader, CardTitle } from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { MutedIssue, MutedProject } from "@todou/shared";
import { clsx } from "clsx";
import { ArrowLeftIcon, BellOffIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  muteLabelOf,
  mutesQuery,
  useUnmuteIssue,
  useUnmuteProject,
} from "@/api/mutes.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import { useRefPrefix } from "@/api/references.ts";
import { PageSkeleton } from "@/components/page-skeleton.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { IssueRef } from "@/components/shared/issue-ref.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";

export function MutedPage() {
  const {
    data: mutes,
    isPending,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery(mutesQuery);

  if (isPending) return <PageSkeleton kind="muted" />;

  return (
    <div className="space-y-4">
      <div className="flex h-11 items-center justify-between gap-2">
        <h1 className="todou-page-title">Muted</h1>
        <Button variant="ghost" asChild>
          {/* Exact: the inbox's path is a prefix of this page's, and a way
              back is not where the reader already is. */}
          <Link to="/" activeOptions={{ exact: true }}>
            <ArrowLeftIcon />
            Inbox
          </Link>
        </Button>
      </div>
      {isError ? (
        <LoadFailure
          orientation="vertical"
          icon={BellOffIcon}
          message="Couldn't load the muted list"
          detail={error.message}
          onRetry={() => refetch()}
          retrying={isFetching}
          className="py-16"
        />
      ) : mutes.projects.length === 0 && mutes.issues.length === 0 ? (
        <EmptyState
          icon={BellOffIcon}
          title="Nothing is muted"
          className="py-16"
        >
          A muted card or project stays out of the Inbox and its unread markers
          go grey.
        </EmptyState>
      ) : (
        <>
          {mutes.projects.length > 0 && (
            <MutedSection title="Projects">
              {mutes.projects.map((project) => (
                <MutedProjectRow key={project.slug} project={project} />
              ))}
            </MutedSection>
          )}
          {mutes.issues.length > 0 && (
            <MutedSection title="Issues">
              {mutes.issues.map((issue) => (
                <MutedIssueRow
                  key={`${issue.project.slug}-${issue.number}`}
                  issue={issue}
                />
              ))}
            </MutedSection>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A section of the page's rows, standing on its ground as an orz `Card` under
 * its title: a framed `List` is a frame, which never stands there alone
 * (orz's Surfaces, T-884).
 */
function MutedSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="todou-muted-rows">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <List variant="collection">
        <ul>{children}</ul>
      </List>
    </Card>
  );
}

const ROW = "todou-muted-row flex items-center justify-between";

export function MutedProjectRow({ project }: { project: MutedProject }) {
  const unmute = useUnmuteProject();
  const prefix = useRefPrefix(project.slug, project.ref_prefix);
  return (
    <ListItem asChild>
      <li className={clsx(ROW, "todou-muted-row--kind-project")}>
        <div className="todou-muted-row-body min-w-0">
          <Link
            to="/projects/$slug"
            params={{ slug: project.slug }}
            className="todou-muted-row-name flex min-w-0 items-center"
          >
            <ProjectIcon
              project={{
                slug: project.slug,
                name: project.name,
                prefix,
                icon_url: project.icon_url,
              }}
              aria-hidden="true"
              className="todou-project-icon shrink-0"
            />
            <span className="truncate">{project.name}</span>
          </Link>
          <Timestamp
            value={project.muted_at}
            className="todou-muted-row-note block"
          />
        </div>
        <Button
          variant="ghost"
          className="todou-quiet-button shrink-0"
          disabled={unmute.isPending}
          onClick={() => unmute.mutate({ slug: project.slug })}
        >
          Unmute
        </Button>
      </li>
    </ListItem>
  );
}

/**
 * A muted card: its ref and its title, the title alone the link (T-797), the
 * ref where the reader's list puts it; under them the project, how it was
 * muted and when.
 */
export function MutedIssueRow({ issue }: { issue: MutedIssue }) {
  const unmute = useUnmuteIssue();
  const refLeads = useRefPlacement("list") === "before";
  // Always `undefined` today, and deliberately so: this page registers no
  // collection of its own, and the one link that reaches it — the inbox's
  // Muted control — passes no origin, because the entry matrix does not infer
  // one for a page like this. A card opened from here therefore falls back to
  // its own project's list, which is the wanted behaviour (T-407).
  //
  // The call stays because every link into a detail page makes it, and an
  // exception is what a later reader would have to notice: the day this page
  // registers itself, or is arrived at carrying an origin, these rows carry it
  // with no further change.
  const returnState = useReturnLinkState();
  const ref = (
    <IssueRef
      slug={issue.project.slug}
      number={issue.number}
      refPrefix={issue.project.ref_prefix}
      className="shrink-0"
    />
  );
  return (
    <ListItem asChild>
      <li className={clsx(ROW, "todou-muted-row--kind-issue")}>
        <div className="todou-muted-row-body min-w-0">
          <div className="todou-muted-row-line flex min-w-0 items-baseline">
            {refLeads && ref}
            <CardLink
              slug={issue.project.slug}
              number={issue.number}
              state={returnState}
              className="todou-muted-row-name min-w-0 truncate"
            >
              <IssueTitle item={issue} />
            </CardLink>
            {!refLeads && ref}
          </div>
          <div className="todou-muted-row-note flex flex-wrap">
            <span>{issue.project.name}</span>
            <span>{muteLabelOf(issue.mode)}</span>
            <Timestamp value={issue.muted_at} />
          </div>
        </div>
        <Button
          variant="ghost"
          className="todou-quiet-button shrink-0"
          disabled={unmute.isPending}
          onClick={() =>
            unmute.mutate({ slug: issue.project.slug, number: issue.number })
          }
        >
          Unmute
        </Button>
      </li>
    </ListItem>
  );
}
