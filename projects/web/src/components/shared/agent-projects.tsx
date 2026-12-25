import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { FilterMenu } from "@orz/ui/components/filter-menu";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Agent,
  type AgentMembership,
  type ManageableProject,
  type MemberRole,
  roleRankOf,
} from "@todou/shared";
import { FolderIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { agentMembershipsQuery, api } from "@/api/queries.ts";
import { RolePicker } from "@/components/settings/role-picker.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { ProjectRow } from "@/components/shared/project-row.tsx";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";
import { matchProject, type ProjectMatch } from "@/lib/project-match.ts";
import { cappedRole } from "@/lib/roles.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/** As many icons as the list cell draws before the count speaks for the rest. */
const MAX_ICONS = 4;

/**
 * A membership row, and its placeholder while the memberships are on the
 * way: 48px, the project's 28px icon, its name, its role (measured
 * 2026-11-30).
 */
const MEMBERSHIP_ROW =
  "todou-account-row todou-account-row--list-membership flex items-center";

const SKELETON_ROWS = ["m1", "m2"];

/**
 * The projects part of an agents-list row. Reads the shared memberships
 * query itself rather than taking rows as props, so every row on the page
 * answers from one cache entry.
 *
 * `useQuery`, not `useSuspenseQuery`: this is one supplementary part of the
 * row, and a failing endpoint should not drop the whole page into an error
 * boundary.
 *
 * Nothing here may be interactive: it sits inside the row's link.
 */
export function AgentProjectsSummary({ agent }: { agent: Agent }) {
  const memberships = useQuery(agentMembershipsQuery);
  const { replace } = useReadFailure(
    [memberships.isError ? memberships.error : null],
    memberships.data !== undefined,
    agentMembershipsQuery.queryKey,
  );
  const mine = useMemo(
    () =>
      (memberships.data?.memberships ?? []).filter(
        (m) => m.agent_id === agent.id,
      ),
    [memberships.data, agent.id],
  );
  // `useProjectRefs` memoizes on the array's identity.
  const projects = useMemo(() => mine.map((m) => m.project), [mine]);
  const refs = useProjectRefs(projects);

  if (replace !== null) {
    return (
      <span
        className="todou-agent-projects-summary-note"
        title={`Couldn't load projects: ${replace}`}
      >
        —
      </span>
    );
  }
  if (memberships.data === undefined) {
    return (
      <DelayedSkeleton>
        <Skeleton className="h-5 w-28" />
      </DelayedSkeleton>
    );
  }
  if (mine.length === 0) {
    return (
      <span className="todou-agent-projects-summary-note truncate">
        Not in any project
      </span>
    );
  }
  return (
    <span className="todou-agent-projects-summary flex min-w-0 items-center">
      <span className="todou-agent-projects-summary-icons flex shrink-0 items-center">
        {mine.slice(0, MAX_ICONS).map((m, i) => (
          <ProjectIcon
            key={m.project.id}
            aria-hidden="true"
            project={{
              slug: m.project.slug,
              name: m.project.name,
              prefix: refs.get(m.project.slug)?.prefix ?? null,
              icon_url: m.project.icon_url,
            }}
            // A phone-width column holds one icon and the count; the rest
            // would push the count under the chevron.
            className={i > 0 ? "todou-project-icon @max-lg:hidden" : undefined}
          />
        ))}
      </span>
      {mine.length === 1 ? (
        <span className="todou-agent-projects-summary-text truncate">
          {mine[0].project.name}
        </span>
      ) : (
        <span className="todou-agent-projects-summary-text shrink-0">
          {mine.length} projects
        </span>
      )}
    </span>
  );
}

export function AgentProjectsNotice() {
  const memberships = useQuery(agentMembershipsQuery);
  const { notice } = useReadFailure(
    [memberships.isError ? memberships.error : null],
    memberships.data !== undefined,
    agentMembershipsQuery.queryKey,
  );

  if (notice === null) return null;

  return (
    <RefreshFailure
      what="agent projects"
      detail={notice}
      onRetry={() => memberships.refetch()}
      retrying={memberships.isFetching}
    />
  );
}

/** The agent page's Projects section: every membership, editable in place. */
export function AgentProjectsSection({ agent }: { agent: Agent }) {
  return (
    <section
      aria-label={`Projects for ${agent.login}`}
      className="todou-settings-group"
    >
      <GroupHeading asChild>
        <h2>Projects</h2>
      </GroupHeading>
      <AgentProjectsBody key={agent.id} agent={agent} />
    </section>
  );
}

function AgentProjectsBody({ agent }: { agent: Agent }) {
  const memberships = useQuery(agentMembershipsQuery);
  const queryClient = useQueryClient();
  const { replace, notice } = useReadFailure(
    [memberships.isError ? memberships.error : null],
    memberships.data !== undefined,
    agentMembershipsQuery.queryKey,
  );

  // Both caches, always: the project settings page shows the same rows from
  // the other side. Settled rather than success — a rejected write may still
  // have landed, and the server's answer is what the UI must return to.
  const invalidate = (slug: string) => {
    queryClient.invalidateQueries({ queryKey: ["agent-memberships"] });
    queryClient.invalidateQueries({ queryKey: ["members", slug] });
  };

  const setRole = useMutation({
    mutationFn: (vars: { slug: string; role: MemberRole }) =>
      api.setMember(vars.slug, agent.id, vars.role),
    onError: (error) => toastFailure("Couldn't change the role", error),
    onSettled: (_data, _error, vars) => invalidate(vars.slug),
  });
  const remove = useMutation({
    mutationFn: (vars: { slug: string; name: string; role: MemberRole }) =>
      api.removeMember(vars.slug, agent.id),
    onSuccess: (_data, vars) =>
      toast(`Removed from ${vars.name}`, {
        action: {
          label: "Undo",
          onClick: () => setRole.mutate({ slug: vars.slug, role: vars.role }),
        },
      }),
    onError: (error, vars) =>
      toastFailure(`Couldn't remove from ${vars.name}`, error),
    onSettled: (_data, _error, vars) => invalidate(vars.slug),
  });

  // Above the early returns, as a hook must be. Briefs carry slug and name,
  // which is all a prefix lookup needs.
  const known = useMemo(
    () => [
      ...(memberships.data?.memberships ?? []).map((m) => m.project),
      ...(memberships.data?.manageable_projects ?? []),
    ],
    [memberships.data],
  );
  const refs = useProjectRefs(known);

  if (replace !== null) {
    return (
      <LoadFailure
        orientation="horizontal"
        icon={FolderIcon}
        message="Couldn't load the projects"
        detail={replace}
        onRetry={() => memberships.refetch()}
        retrying={memberships.isFetching}
      />
    );
  }
  if (memberships.data === undefined) {
    return (
      <DelayedSkeleton>
        <List
          variant="collection"
          framed
          aria-hidden
          data-testid="agent-projects-skeleton"
        >
          <ul>
            {SKELETON_ROWS.map((row) => (
              <ListItem key={row} asChild>
                <li className={MEMBERSHIP_ROW} data-loading="">
                  <Skeleton className="size-7 shrink-0" />
                  <Skeleton className="h-4 w-32 min-w-0" />
                  <Skeleton className="ms-auto h-7 w-24 shrink-0" />
                </li>
              </ListItem>
            ))}
          </ul>
        </List>
      </DelayedSkeleton>
    );
  }

  const mine = memberships.data.memberships.filter(
    (m) => m.agent_id === agent.id,
  );
  const manageable = memberships.data.manageable_projects;
  const ceilingOf = new Map(manageable.map((p) => [p.id, p.my_role]));
  const joined = new Set(mine.map((m) => m.project.id));
  const candidates = manageable.filter((p) => !joined.has(p.id));
  const name = displayNameOf(agent);

  return (
    <div className="space-y-3">
      {notice !== null && (
        <RefreshFailure
          what={`projects for ${agent.login}`}
          detail={notice}
          onRetry={() => memberships.refetch()}
          retrying={memberships.isFetching}
        />
      )}
      {mine.length === 0 ? (
        <EmptyState
          orientation="horizontal"
          icon={FolderIcon}
          title="Not a member of any project yet"
        />
      ) : (
        <List variant="collection" framed>
          <ul>
            {mine.map((m) => (
              <MembershipRow
                key={m.project.id}
                agentName={name}
                membership={m}
                prefix={refs.get(m.project.slug)?.prefix ?? null}
                manageable={ceilingOf.has(m.project.id)}
                ceiling={ceilingOf.get(m.project.id)}
                onRole={(role) =>
                  setRole.mutate({ slug: m.project.slug, role })
                }
                onRemove={() =>
                  remove.mutate({
                    slug: m.project.slug,
                    name: m.project.name,
                    role: m.role,
                  })
                }
              />
            ))}
          </ul>
        </List>
      )}

      {/* A disabled agent cannot act anywhere, so a new project would hold
          it for nothing. */}
      {manageable.length > 0 &&
        agent.disabled_at === null &&
        (candidates.length === 0 ? (
          <p className="todou-note todou-note--size-ui">
            No more projects to add.
          </p>
        ) : (
          <AddToProject
            candidates={candidates}
            prefixOf={(slug) => refs.get(slug)?.prefix ?? null}
            busy={setRole.isPending}
            onAdd={(slug, role) => setRole.mutate({ slug, role })}
          />
        ))}
    </div>
  );
}

interface CandidateRow {
  /** The slug: unique, and what the write names. */
  id: string;
  project: ManageableProject;
  prefix: string | null;
  match: ProjectMatch | null;
  /** `cappedRole("writer", my role there)`; null when no ceiling is known. */
  role: MemberRole | null;
  disabled: boolean;
}

/**
 * Picking a project adds the agent to it, as Members' Add agent adds one
 * to a project: the row is the decision, at `min(writer, my role there)`.
 */
function AddToProject({
  candidates,
  prefixOf,
  busy,
  onAdd,
}: {
  candidates: ManageableProject[];
  prefixOf: (slug: string) => string | null;
  busy: boolean;
  onAdd: (slug: string, role: MemberRole) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows: CandidateRow[] = [];
  for (const project of candidates) {
    const prefix = prefixOf(project.slug);
    const match =
      q === ""
        ? null
        : matchProject({ name: project.name, slug: project.slug, prefix }, q);
    if (q !== "" && match === null) continue;
    // A reporter adding their own agent as a writer would only find out at
    // the 409. A missing `my_role` — a server from before the field — means
    // no known ceiling, so nothing is offered; the client parses no schema at
    // runtime, so this is the only thing between an undefined and a ceiling
    // computed from it.
    const role = cappedRole("writer", project.my_role);
    rows.push({
      id: project.slug,
      project,
      prefix,
      match,
      role,
      disabled: role === null,
    });
  }

  return (
    <FilterMenu
      open={open}
      onOpenChange={setOpen}
      query={query}
      onQueryChange={setQuery}
      sections={[{ id: "projects", rows }]}
      onSelect={(row) => {
        if (row.role !== null) onAdd(row.project.slug, row.role);
      }}
      renderRow={(row) => (
        <ProjectRow
          project={{
            name: row.project.name,
            slug: row.project.slug,
            prefix: row.prefix,
          }}
          match={row.match}
          icon={
            <ProjectIcon
              aria-hidden="true"
              project={{
                slug: row.project.slug,
                name: row.project.name,
                prefix: row.prefix,
                icon_url: row.project.icon_url,
              }}
              className="todou-project-icon"
            />
          }
        />
      )}
      placeholder="Search projects…"
      inputLabel="Search projects"
      listLabel="Projects"
      empty={() => "No projects match"}
      align="start"
      className="w-75 max-w-[calc(100vw-2rem)]"
    >
      <Button variant="outline" size="sm" disabled={busy}>
        <PlusIcon /> Add to project
      </Button>
    </FilterMenu>
  );
}

function MembershipRow({
  agentName,
  membership,
  prefix,
  manageable,
  ceiling,
  onRole,
  onRemove,
}: {
  agentName: string;
  membership: AgentMembership;
  /** The project's REF, which the icon falls back to before initials. */
  prefix: string | null;
  manageable: boolean;
  /** My role in this project, which has to cover the agent's role here. */
  ceiling: MemberRole | undefined;
  onRole: (role: MemberRole) => void;
  onRemove: () => void;
}) {
  const { project, role } = membership;
  // The clamp has to land here as well as on Add. Widening `manageable` past
  // admins means a reader owner now sees their own agent's row — and left
  // unclamped it would still offer admin, so the ordinary path would walk
  // into the 409 the ceiling exists to keep off the screen. A role or a
  // ceiling this client does not know cannot be clamped, so it is locked.
  const locked =
    roleRankOf(role) === undefined ||
    ceiling === undefined ||
    roleRankOf(ceiling) === undefined;
  return (
    <ListItem asChild>
      <li className={MEMBERSHIP_ROW}>
        <ProjectIcon
          aria-hidden="true"
          project={{
            slug: project.slug,
            name: project.name,
            prefix,
            icon_url: project.icon_url,
          }}
          className="size-7 shrink-0"
        />
        <div className="todou-account-row-name min-w-0 flex-1 truncate">
          {project.name}
        </div>
        {manageable ? (
          <>
            <RolePicker
              value={role}
              onValueChange={onRole}
              ceiling={locked ? undefined : ceiling}
              ceilingSuffix="— above your role"
              disabled={locked}
              aria-label={`Role in ${project.name}`}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${agentName} from ${project.name}`}
              onClick={onRemove}
            >
              <Trash2Icon />
            </Button>
          </>
        ) : (
          <span className="todou-account-row-note flex items-center">
            {role}
            <Badge variant="outline">read-only</Badge>
          </span>
        )}
      </li>
    </ListItem>
  );
}
