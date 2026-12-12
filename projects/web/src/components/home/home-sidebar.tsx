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
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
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
import { isCardRoute, parseCardFrom } from "@/lib/card-from.ts";
import { HOME_ROUTE, MUTED_ROUTE } from "@/lib/layout.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";

/**
 * The sidebar (T-904, T-936): the places outside every project, then the
 * projects, then a new one. It stands beside the collections and the pages
 * outside a card, and a sheet away where a card has taken its room.
 */
export function HomeSidebar({
  onNavigate,
  className,
  scrollerClassName,
}: {
  /** Every link's click, for a host that closes around them (the sheet). */
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
  className?: string;
  /**
   * The column scrolls on its own, in a box drawn with this: the pane's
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
  const mayCreate = useMayCreateProjects();
  const place = useCurrentPlace();

  const places = (
    <NavList>
      <Place
        name="Inbox"
        icon={<InboxIcon />}
        current={place === "inbox"}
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
        name="Muted"
        icon={<BellOffIcon />}
        current={place === "muted"}
        count={mutedCount}
        onNavigate={onNavigate}
        link={<Link to="/inbox/muted" />}
      />
      <Place
        name="Settings"
        icon={<SettingsIcon />}
        onNavigate={onNavigate}
        link={<Link to="/settings" />}
      />
      <NavListItem>
        {/* The group's own page is every project at once (T-936). */}
        <NavListHeading asChild>
          <h2>
            <Link
              to="/projects"
              activeOptions={{ exact: true, includeSearch: false }}
              onClick={onNavigate}
            >
              Projects
            </Link>
          </h2>
        </NavListHeading>
        <Projects current={place} onNavigate={onNavigate} />
      </NavListItem>
      {mayCreate && (
        <Place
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
 * Which of the sidebar's places the screen is: the inbox beside a card
 * opened from it as well as on home, and a project on every page of its
 * own and beside a card opened from its list or its board.
 */
function useCurrentPlace(): string {
  return useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined) return "";
      const id = deepest.routeId;
      if (id === HOME_ROUTE) return "inbox";
      if (id === MUTED_ROUTE) return "muted";
      const slug = (deepest.params as { slug?: string }).slug;
      if (isCardRoute(id)) {
        const from = parseCardFrom((deepest.search as { from?: unknown }).from);
        if (from === "inbox") return "inbox";
        return from === undefined || slug === undefined
          ? ""
          : projectPlace(slug);
      }
      return slug === undefined ? "" : projectPlace(slug);
    },
  });
}

const projectPlace = (slug: string) => `project:${slug}`;

/** One row: its icon, its name, and its count at the end. */
function Place({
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
  const dot = online && (
    <span
      aria-hidden
      data-online-dot=""
      className="size-2 shrink-0 rounded-full bg-success"
    />
  );
  const shownCount =
    count > 0 &&
    (badge ? (
      <UnreadBadge count={count} className="ml-auto shrink-0" />
    ) : (
      <NavListCount>{count}</NavListCount>
    ));
  // The badge is hidden from a screen reader, which hears the count here.
  const spokenCount = badge && count > 0 && (
    <span className="sr-only"> {count} unread</span>
  );
  return (
    <NavListItem>
      <NavListLink
        asChild
        current={current}
        className={cn(muted && "opacity-60")}
        onClick={onNavigate}
      >
        {cloneElement(
          link,
          undefined,
          <>
            {icon}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {accessibleSuffix && (
              <span className="sr-only"> {accessibleSuffix}</span>
            )}
            {dot}
            {shownCount}
            {spokenCount}
          </>,
        )}
      </NavListLink>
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
  current,
  onNavigate,
}: {
  /** The current place, as `useCurrentPlace` spells it. */
  current: string;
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
          detail={projects.error.message}
          onRetry={() => projects.refetch()}
          retrying={projects.isFetching}
          className="py-4"
        />
      );
    }
    return (
      <ul aria-hidden className="space-y-2 px-3 py-1">
        {SKELETON_ROWS.map((id) => (
          <li key={id} className="flex h-5 items-center gap-2">
            <Skeleton className="size-5 shrink-0" />
            <Skeleton className="h-4 flex-1" />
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
            current={current === projectPlace(project.slug)}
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
                // The project's own list only, not a card beside it.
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
