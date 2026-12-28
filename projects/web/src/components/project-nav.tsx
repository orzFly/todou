import { DropdownMenuItem } from "@orz/ui/components/dropdown-menu";
import {
  SplitButton,
  SplitButtonAction,
  SplitButtonMenu,
} from "@orz/ui/components/split-button";
import { TabNav, TabNavLink } from "@orz/ui/components/tab-nav";
import { Link, useRouterState } from "@tanstack/react-router";
import { type CapabilityId, can, type MemberRole } from "@todou/shared";
import { PlusIcon } from "lucide-react";
import type { IssueSearch } from "@/api/issues.ts";
import { usePrefetchMacros } from "@/api/macros.ts";
import { MacroMenuItems } from "@/components/macros/macro-menu-items.tsx";
import { BOARD_ROUTE, LIST_ROUTE } from "@/lib/layout.ts";
import { useNavCurrent } from "@/lib/nav-current.ts";

/**
 * The project's modules, in the order they give up their room on the row:
 * the last one waits in the `⋯` first.
 */
const projectTabs = [
  { to: "/projects/$slug", label: "List", exact: true },
  { to: "/projects/$slug/board", label: "Board", exact: false },
  {
    to: "/projects/$slug/insights",
    label: "Insights",
    exact: false,
    cap: "insights.read",
  },
  {
    // Gated on the member list because that is the page's reason to exist:
    // a guest, who cannot see members, would find only catalogs it already
    // meets on its own cards (T-788).
    to: "/projects/$slug/settings",
    label: "Settings",
    exact: false,
    cap: "member.list",
  },
] as const satisfies readonly {
  to: string;
  label: string;
  exact: boolean;
  cap?: CapabilityId;
}[];

type ProjectTab = (typeof projectTabs)[number];

/**
 * `undefined` is "not known yet", which shows every tab: hiding them until
 * the project answers would blink the row for everyone to spare a guest the
 * reverse.
 */
const shows = (tab: ProjectTab, role: MemberRole | null | undefined) =>
  !("cap" in tab) || role === undefined || can(role, tab.cap);

/**
 * What the tab of a project's list, or of its board, takes along from the
 * other of the two (T-1190): one set of filters is on both. Its own page's
 * tab takes nothing, which is the way out of them, and neither does the trash,
 * which is another set of cards.
 */
function useFiltersFor(slug: string): (tab: ProjectTab) => IssueSearch {
  const here = useRouterState({
    select: ({ matches }) => {
      const page = matches.at(-1);
      const { slug: at } = (page?.params ?? {}) as { slug?: string };
      return page === undefined || at !== slug
        ? null
        : { route: page.routeId, search: page.search as IssueSearch };
    },
    structuralSharing: true,
  });
  return (tab) => {
    if (here === null || here.search.deleted) return {};
    const from =
      tab.label === "List"
        ? BOARD_ROUTE
        : tab.label === "Board"
          ? LIST_ROUTE
          : null;
    return here.route === from ? here.search : {};
  };
}

/**
 * Project-level navigation (T-62), in the header: on the one row from `sm`,
 * on the project row below it. What does not fit goes into the `⋯` from the
 * end, the current module last.
 */
export function ProjectNav({
  slug,
  className,
  viewerRole,
}: {
  slug: string;
  className?: string;
  viewerRole?: MemberRole | null;
}) {
  const current = useNavCurrent();
  const filtersFor = useFiltersFor(slug);
  return (
    <TabNav aria-label="Project" className={className}>
      {projectTabs
        .filter((tab) => shows(tab, viewerRole))
        .map((tab) => (
          <TabNavLink
            key={tab.label}
            asChild
            current={current({ ...tab, params: { slug } }) || undefined}
          >
            <Link
              to={tab.to}
              params={{ slug }}
              search={filtersFor(tab)}
              activeOptions={{ exact: true, includeSearch: false }}
            >
              {tab.label}
            </Link>
          </TabNavLink>
        ))}
    </TabNav>
  );
}

/**
 * Creating an issue, one click from every project module and absent exactly
 * where there is no project to file into (T-104), or none that takes an issue
 * from this reader (T-1092): the shell decides. Labelled on the one row;
 * an icon on the phone's project row, which the tabs and the search share.
 * Its ▾ opens a new issue filled from a macro (T-1002), each one a link.
 */
export function NewIssueButton({
  slug,
  className,
  iconOnly = false,
}: {
  slug: string;
  className?: string;
  iconOnly?: boolean;
}) {
  const prefetch = usePrefetchMacros(slug);
  return (
    <SplitButton
      variant="default"
      className={className}
      onPointerEnter={prefetch}
      onFocus={prefetch}
    >
      <SplitButtonAction
        asChild
        aria-label={iconOnly ? "New issue" : undefined}
        tooltip={iconOnly ? "New issue" : undefined}
      >
        <Link to="/projects/$slug/issues/new" params={{ slug }}>
          <PlusIcon />
          {!iconOnly && "New issue"}
        </Link>
      </SplitButtonAction>
      <SplitButtonMenu triggerLabel="New issue from a macro" align="end">
        <MacroMenuItems slug={slug} kind="issue">
          <DropdownMenuItem asChild>
            <Link to="/settings/macros">Manage macros…</Link>
          </DropdownMenuItem>
        </MacroMenuItems>
      </SplitButtonMenu>
    </SplitButton>
  );
}
