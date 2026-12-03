import { cn } from "@orz/ui";
import { LoadFailure } from "@orz/ui/components/load-failure";
import {
  NavList,
  NavListCount,
  NavListFrame,
  NavListHeading,
  NavListItem,
  NavListLink,
} from "@orz/ui/components/nav-list";
import { Skeleton } from "@orz/ui/components/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Project, ProjectWatchers } from "@todou/shared";
import {
  BellOffIcon,
  FolderIcon,
  InboxIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import {
  cloneElement,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { inboxQuery, unreadCounts, unreadTotal } from "@/api/inbox.ts";
import { mutesQuery } from "@/api/mutes.ts";
import {
  listedProjectsQuery,
  projectWatchersQuery,
  useMayCreateProjects,
} from "@/api/queries.ts";
import { useProjectOrder } from "@/api/useProjectOrder.ts";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { UnreadBadge } from "@/components/unread-badge.tsx";
import { useProjectRefs } from "@/lib/use-project-refs.ts";

/**
 * The home page's left column (T-904): the places outside every project,
 * then the projects, then a new one.
 *
 * `full` is the column with words; `strip` keeps each row's icon and moves
 * its words into the link's name and a tooltip, for a window with room for
 * the inbox and a card but not for the words as well. Both are the same
 * links over the same data, so a row never means one thing in one and
 * another in the other.
 */
export type HomeSidebarVariant = "full" | "strip";

export function HomeSidebar({
  variant,
  inboxCurrent,
  onNavigate,
  className,
  scrollerClassName,
}: {
  variant: HomeSidebarVariant;
  /** The inbox is what the screen shows: on home, and beside a card. */
  inboxCurrent: boolean;
  /** Every link's click, for a host that closes around them (the sheet). */
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  className?: string;
  /**
   * The column scrolls on its own, in a box drawn with this: the dock's
   * column. Absent in a sheet, which scrolls and frames it itself.
   */
  scrollerClassName?: string;
}) {
  const inbox = useQuery(inboxQuery);
  const { data: mutes } = useQuery(mutesQuery);
  const mutedCount =
    (mutes?.issues.length ?? 0) + (mutes?.projects.length ?? 0);
  // A failed inbox read counts as nothing here, as it does on the header's
  // button: the column's job is to go somewhere, not to report the inbox.
  const unread = unreadTotal(inbox.data);
  const strip = variant === "strip";
  const mayCreate = useMayCreateProjects();

  const places = (
    <NavList>
      <Place
        strip={strip}
        name="Inbox"
        icon={<InboxIcon />}
        current={inboxCurrent}
        count={unread}
        badge
        onNavigate={onNavigate}
        link={
          <Link
            to="/"
            // Only home itself: every address starts with `/`.
            activeOptions={{ exact: true, includeSearch: false }}
          />
        }
      />
      <Place
        strip={strip}
        name="Muted"
        icon={<BellOffIcon />}
        count={mutedCount}
        onNavigate={onNavigate}
        link={<Link to="/inbox/muted" />}
      />
      <Place
        strip={strip}
        name="Settings"
        icon={<SettingsIcon />}
        onNavigate={onNavigate}
        link={<Link to="/settings" />}
      />
      <NavListItem className={cn(strip && "mt-2 border-t pt-2")}>
        <NavListHeading asChild className={cn(strip && "sr-only")}>
          <h2>Projects</h2>
        </NavListHeading>
        <Projects strip={strip} onNavigate={onNavigate} />
      </NavListItem>
      {mayCreate && (
        <Place
          strip={strip}
          name="New project"
          icon={<PlusIcon />}
          onNavigate={onNavigate}
          link={
            <Link
              to="/"
              search={{ new: true }}
              activeOptions={{ exact: true }}
            />
          }
        />
      )}
    </NavList>
  );
  // A column of the app's frame stands in a frame of its own, round the
  // scroller rather than inside it: a style that draws the frame as a well
  // bevels it with an inset shadow, which a scroller's rows would paint over.
  // In a sheet the sheet is the frame.
  if (scrollerClassName === undefined) {
    return (
      <nav aria-label="Home" className={className}>
        {places}
      </nav>
    );
  }
  return (
    <NavListFrame asChild>
      <nav aria-label="Home" className={className}>
        <div className={scrollerClassName}>{places}</div>
      </nav>
    </NavListFrame>
  );
}

/**
 * One row. In the strip its words are the link's name, read by a screen
 * reader and shown by the tooltip, and its count rides the icon's corner;
 * in the column they are on the row, the count at its end.
 */
function Place({
  strip,
  name,
  icon,
  current = false,
  count = 0,
  badge = false,
  muted = false,
  online = false,
  accessibleSuffix,
  onNavigate,
  link,
}: {
  strip: boolean;
  name: string;
  icon: ReactNode;
  current?: boolean;
  count?: number;
  /** The count is unread, drawn as the header's inbox badge draws it. */
  badge?: boolean;
  /** Never visited: dimmed, as the project switcher dims it. */
  muted?: boolean;
  /** An agent is watching this project. */
  online?: boolean;
  /** Read after the name and never drawn: a project's REF. */
  accessibleSuffix?: string | null;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** The router's link to the place, given everything but its children. */
  link: ReactElement<{ children?: ReactNode }>;
}) {
  // In the strip both stay off the icon, whose box a project's REF fills
  // edge to edge: the dot in the room to its left, the count on a line of its
  // own under it, kept on every row so the icons stay evenly spaced.
  const dot = online && (
    <span
      aria-hidden
      data-online-dot=""
      className={cn(
        "size-2 shrink-0 rounded-full bg-success",
        strip && "absolute top-1/2 right-full mr-1.5 -translate-y-1/2",
      )}
    />
  );
  const shownCount =
    count > 0 &&
    (badge ? (
      <UnreadBadge
        count={count}
        className={cn("shrink-0", !strip && "ml-auto")}
      />
    ) : (
      !strip && <NavListCount>{count}</NavListCount>
    ));
  // The badge is hidden from a screen reader, which hears the count here.
  const spokenCount = badge && count > 0 && (
    <span className="sr-only"> {count} unread</span>
  );
  const body = strip ? (
    <>
      <span className="flex flex-col items-center gap-0.5">
        <span data-strip-icon="" className="relative flex">
          {icon}
          {dot}
        </span>
        <span data-strip-count="" className="flex h-4 items-center">
          {shownCount}
        </span>
      </span>
      <span className="sr-only">
        {name}
        {accessibleSuffix ? ` ${accessibleSuffix}` : ""}
      </span>
      {spokenCount}
    </>
  ) : (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {accessibleSuffix && <span className="sr-only"> {accessibleSuffix}</span>}
      {dot}
      {shownCount}
      {spokenCount}
    </>
  );
  const row = (
    <NavListLink
      asChild
      current={current}
      aria-label={strip ? name : undefined}
      className={cn(strip && "justify-center px-0 py-1", muted && "opacity-60")}
      onClick={onNavigate}
    >
      {cloneElement(link, undefined, body)}
    </NavListLink>
  );
  return (
    <NavListItem>
      {strip ? (
        <Tooltip>
          <TooltipTrigger asChild>{row}</TooltipTrigger>
          <TooltipContent side="right">{name}</TooltipContent>
        </Tooltip>
      ) : (
        row
      )}
    </NavListItem>
  );
}

/**
 * Whether anyone is watching this project for an agent, at the project or at
 * one of its cards. A session watching every project (`--all-projects`) is
 * listed under each of them, and lit on every row it would say nothing about
 * where anybody is working.
 */
function watched(watchers: ProjectWatchers | undefined): boolean {
  if (watchers === undefined) return false;
  return (
    watchers.project.some((watcher) => watcher.scope !== "all_projects") ||
    Object.values(watchers.issues).some((list) => list.length > 0)
  );
}

function Projects({
  strip,
  onNavigate,
}: {
  strip: boolean;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const projects = useQuery(listedProjectsQuery);
  const inbox = useQuery(inboxQuery);
  const counts = unreadCounts(inbox.data);
  const list = projects.data ?? NO_PROJECTS;
  // The switcher's order, so a project sits at the same place in both.
  const ordered = useProjectOrder(list);
  const refs = useProjectRefs(list);
  // One read per project, the card-level watchers included: the overview the
  // header could read holds only the project-level ones.
  const watchers = useQueries({
    queries: ordered.map(({ project }) => projectWatchersQuery(project.slug)),
  });

  if (projects.data === undefined) {
    if (projects.isError) {
      return (
        <LoadFailure
          size="xs"
          icon={FolderIcon}
          message="Couldn't load projects"
          detail={strip ? undefined : projects.error.message}
          onRetry={() => projects.refetch()}
          retrying={projects.isFetching}
          className={cn("py-4", strip && "px-0")}
        />
      );
    }
    return (
      <ul aria-hidden className="space-y-2 px-3 py-1">
        {SKELETON_ROWS.map((id) => (
          <li key={id} className="flex h-5 items-center gap-2">
            <Skeleton className="size-5 shrink-0" />
            {!strip && <Skeleton className="h-4 flex-1" />}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <NavList>
      {ordered.map(({ project, neverVisited }, index) => {
        const prefix = refs.get(project.slug)?.prefix ?? null;
        return (
          <Place
            key={project.id}
            strip={strip}
            name={project.name}
            icon={
              <ProjectIcon
                aria-hidden="true"
                project={{
                  slug: project.slug,
                  name: project.name,
                  prefix,
                  icon_url: project.icon_url,
                }}
                className="size-5 shrink-0"
              />
            }
            count={counts[project.slug] ?? 0}
            badge
            muted={neverVisited}
            online={watched(watchers[index]?.data)}
            accessibleSuffix={prefix}
            onNavigate={onNavigate}
            link={
              <Link
                to="/projects/$slug"
                params={{ slug: project.slug }}
                // The project's own list only, not the card beside the dock.
                activeOptions={{ exact: true }}
              />
            }
          />
        );
      })}
    </NavList>
  );
}

const NO_PROJECTS: Project[] = [];
const SKELETON_ROWS = ["s1", "s2", "s3", "s4"];
