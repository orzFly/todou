import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { Checkbox } from "@orz/ui/components/checkbox";
import { Frame } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import type {
  Agent,
  Me,
  Member,
  MemberRole,
  ReferenceDirectory,
} from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import {
  agentsQuery,
  api,
  membersQuery,
  meQuery,
  projectsQuery,
} from "@/api/queries.ts";
import { referenceDirectoryQuery } from "@/api/references.ts";
import { PageSkeleton } from "@/components/page-skeleton.tsx";
import { RolePicker } from "@/components/settings/role-picker.tsx";
import {
  AuthTargetFieldset,
  readLastAgentId,
  type Selection,
  useTargetSelection,
} from "@/components/shared/auth-target-picker.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { RolePermissionsDialog } from "@/components/shared/role-permissions-table.tsx";
import { displayNameOf, UserChip } from "@/components/shared/user-chip.tsx";
import { detailText, toastFailure } from "@/lib/failure-toast.ts";
import { type GrantTarget, resolveGrantTarget } from "@/lib/grant-target.ts";
import {
  type ProjectRefOption,
  projectSpellings,
} from "@/lib/project-spellings.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/**
 * Where the link a failed CLI command printed lands (T-280): an agent could
 * not read some project, and somebody who can decides — a role here, or no.
 *
 * The page implements no visibility policy of its own. What the opener may
 * see comes from the projects they can already list, so a target outside
 * that reach is indistinguishable from a target naming nothing, and the
 * agent that printed the link learns nothing by opening it itself.
 */

/** Nothing in the URL is trusted except `uid`, and that only as a subject. */
export type GrantSearch = {
  /** Deduped; a link may name several projects. */
  targets: string[];
  /** A display hint only — never what a write is addressed to. */
  login?: string;
  /** Who a Decline is recorded against; the opener may not own that agent. */
  uid?: number;
};

/**
 * The router's search decoder coerces `?target=41` to a number and
 * `?target=true` to a boolean, and gives a scalar rather than an array for a
 * key that appears once — so every value is put back to the string it was on
 * the wire before anything reads it as a project ref.
 */
export function parseGrantSearch(search: Record<string, unknown>): GrantSearch {
  const raw = search.target;
  const targets = (Array.isArray(raw) ? raw : [raw])
    .filter((value) => value !== undefined && value !== null && value !== "")
    .map((value) => String(value));
  const login = search.login === undefined ? "" : String(search.login);
  const uid = Number(search.uid);
  return {
    targets: [...new Set(targets)],
    ...(login === "" ? {} : { login }),
    ...(Number.isInteger(uid) && uid > 0 ? { uid } : {}),
  };
}

/**
 * The requester's own words, carried in the fragment so they never reach the
 * server or its access log. Capped, and rendered as plain text: an agent
 * writes this, and markdown here would let it forge the page's own voice.
 */
const REASON_MAX = 500;

export function readReason(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const reason = params.get("reason")?.trim();
  return reason === undefined || reason === ""
    ? null
    : reason.slice(0, REASON_MAX);
}

/** The role a fresh grant offers, matching every other agent-adding UI. */
const DEFAULT_ROLE: MemberRole = "writer";

export type ProjectBriefRow = {
  id: number;
  slug: string;
  name: string;
  icon_url?: string | null;
};

/** One line of the page: a target, and everything decided about it so far. */
type Row = {
  raw: string;
  target: GrantTarget;
  /** Null while several candidates are still on offer. */
  slug: string | null;
  members: Member[] | undefined;
  isAdmin: boolean;
  role: MemberRole;
  included: boolean;
};

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="todou-auth-page todou-auth-page--kind-grant mx-auto max-w-2xl">
      <Card>
        <CardContent className="todou-auth-page-body flex flex-col">
          {children}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Which agent a grant would land on. Given no `me` on purpose (T-301): this
 * is the only place the page turns a selection into a user id, and with the
 * opener's id out of reach, a grant landing on them is not a case anyone has
 * to remember to exclude.
 */
function subjectOf(selection: Selection, agents: Agent[]): number | null {
  if (selection === null || selection.kind !== "agent") return null;
  return agents.some((a) => a.id === selection.id) ? selection.id : null;
}

/**
 * The agent the link names, if the opener owns it. A preselection only:
 * `login` is whatever the CLI wrote, and picking the wrong row here is the
 * same mistake as picking it by hand. A link naming the opener themselves
 * therefore preselects nothing, exactly as one naming a stranger does.
 */
function preselect(
  login: string | undefined,
  agents: Agent[],
): Selection | undefined {
  if (login === undefined) return undefined;
  const agent = agents.find((a) => a.login === login && a.disabled_at === null);
  return agent === undefined ? undefined : { kind: "agent", id: agent.id };
}

/**
 * An agent cannot be given a role in a project its owner holds none in
 * (T-340), which is a refusal Grant can now walk into. The server's message
 * names the owner but has no idea which project was being written, and Grant
 * writes several in a row — so the slug has to be put back in, or the reader
 * is told to add somebody somewhere.
 */
export class GrantFailure extends Error {
  readonly slug: string;

  constructor(slug: string, cause: unknown) {
    const message = detailText(cause);
    const owner = /@([a-z0-9][a-z0-9-]*)/.exec(message)?.[1];
    super(
      owner !== undefined && message.includes("not a member")
        ? `Add @${owner}, this agent's owner, to ${slug} first — an agent cannot hold a role where its owner holds none.`
        : message,
    );
    this.slug = slug;
  }
}

export function GrantAccessCard({
  search,
  reason,
  me,
  agents,
  projects,
  directory,
  refreshFailure,
}: {
  search: GrantSearch;
  reason: string | null;
  me: Me;
  agents: Agent[];
  projects: readonly ProjectBriefRow[];
  directory: ReferenceDirectory | null;
  refreshFailure?: React.ReactNode;
}) {
  const refs: Record<string, ProjectRefOption> = Object.fromEntries(
    projectSpellings(projects, directory).map((project) => [
      project.slug,
      project,
    ]),
  );
  const found = search.targets.map((raw) => ({
    raw,
    target: resolveGrantTarget(raw, { projects, directory }),
  }));
  // A target several readable projects answer to waits on the opener; until
  // then it contributes no row to act on.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, MemberRole>>({});
  const [dropped, setDropped] = useState<Record<string, true>>({});

  const slugs = found
    .map((entry) =>
      entry.target.kind === "one"
        ? entry.target.slug
        : (chosen[entry.raw] ?? null),
    )
    .filter((slug): slug is string => slug !== null);
  const memberLists = useQueries({
    queries: slugs.map((slug) => membersQuery(slug)),
  });
  const membersOf = (slug: string): Member[] | undefined =>
    memberLists[slugs.indexOf(slug)]?.data;

  // The same predicate `useTargetSelection` applies to build `candidates`,
  // computed a second time because `initial` has to be ready before the hook
  // runs and so cannot read the hook's own answer.
  const enabled = agents.filter((a) => a.disabled_at === null);
  const picker = useTargetSelection(
    agents,
    readLastAgentId(),
    preselect(search.login, agents) ??
      // No create form here and no yourself row, so `defaultSelection`'s
      // no-agents fallback would leave a selection no row on this page can
      // render. Nothing is selected instead, and `NoTarget` says why.
      (enabled.length === 0 ? null : undefined),
  );
  const subject = subjectOf(picker.selection, agents);

  const rows: Row[] = found.map((entry) => {
    const slug =
      entry.target.kind === "one"
        ? entry.target.slug
        : (chosen[entry.raw] ?? null);
    if (slug === null) {
      return {
        ...entry,
        slug,
        members: undefined,
        isAdmin: false,
        role: DEFAULT_ROLE,
        included: false,
      };
    }
    const members = membersOf(slug);
    // An instance admin is an admin everywhere and holds no membership row,
    // so the member list alone would read them as a stranger.
    const isAdmin =
      me.is_instance_admin ||
      (members ?? []).some((m) => m.user.id === me.id && m.role === "admin");
    const current = members?.find((m) => m.user.id === subject);
    return {
      ...entry,
      slug,
      members,
      isAdmin,
      role: roles[slug] ?? current?.role ?? DEFAULT_ROLE,
      included: dropped[slug] === undefined,
    };
  });

  const grantable = rows.flatMap((row) =>
    row.slug !== null && row.isAdmin && row.included
      ? [{ slug: row.slug, role: row.role }]
      : [],
  );

  const grant = useMutation({
    mutationFn: async (userId: number) => {
      // Sequential: each is a separate decision, and a failure part-way
      // through must leave the ones already written in place rather than
      // report a single verdict for the batch.
      for (const row of grantable) {
        try {
          await api.setMember(row.slug, userId, row.role);
        } catch (cause) {
          throw new GrantFailure(row.slug, cause);
        }
      }
      return grantable.map((row) => row.slug);
    },
    onSuccess: (done) =>
      toast.success(
        done.length === 1
          ? `Added to ${done[0]}`
          : `Added to ${done.length} projects`,
      ),
    onError: (error) =>
      toastFailure(
        error instanceof GrantFailure
          ? `Couldn't add to ${error.slug}`
          : "Couldn't add to the projects",
        error,
      ),
  });

  const allow = useMutation({
    mutationFn: (vars: { slug: string; userId: number }) =>
      api.allowAccess(vars.slug, vars.userId),
    onError: (error) => toastFailure("Couldn't undo the decline", error),
  });
  const decline = useMutation({
    mutationFn: (vars: { slug: string; userId: number }) =>
      api.denyAccess(vars.slug, vars.userId),
    onSuccess: (_data, vars) =>
      toast("Declined — the CLI will stop offering this link", {
        action: { label: "Undo", onClick: () => allow.mutate(vars) },
      }),
    onError: (error) => toastFailure("Couldn't decline the request", error),
  });

  const subjectAgent = agents.find((a) => a.id === subject);
  const grantLabel =
    subjectAgent === undefined
      ? "Add to project"
      : grantable.length === 1
        ? `Add ${displayNameOf(subjectAgent)} to ${
            projects.find((p) => p.slug === grantable[0]?.slug)?.name ??
            grantable[0]?.slug
          }`
        : `Add ${displayNameOf(subjectAgent)} to ${grantable.length} projects`;

  return (
    <PageShell>
      {refreshFailure}
      <div className="todou-auth-page-head flex flex-col">
        <h1 className="todou-auth-page-title">Access request</h1>
        <p className="todou-auth-page-text todou-auth-page-text--size-sm">
          {/* Said as the link's claim, not the server's: nothing here has
              been checked, and the account a grant lands on is the one
              picked below. */}
          The link says{" "}
          <span className="todou-emphasis todou-emphasis--tone-foreground">
            {search.login ?? "an agent"}
          </span>{" "}
          could not reach the{" "}
          {search.targets.length === 1 ? "project" : "projects"} below.
        </p>
      </div>

      {reason === null ? null : (
        <Frame inset className="todou-auth-page-reason">
          <GroupHeading>Reason given by the CLI · not verified</GroupHeading>
          {/* Plain text on purpose — see REASON_MAX. */}
          <p className="todou-auth-page-reason-text whitespace-pre-wrap break-words">
            {reason}
          </p>
        </Frame>
      )}

      <List variant="collection" framed asChild>
        <ul>
          {rows.map((row) => (
            <TargetRow
              key={row.raw}
              row={row}
              project={projects.find((p) => p.slug === row.slug)}
              projects={projects}
              refs={refs}
              denyUid={search.uid}
              busy={decline.isPending || grant.isPending}
              onChoose={(slug) =>
                setChosen((prev) => ({ ...prev, [row.raw]: slug }))
              }
              onRole={(slug, role) =>
                setRoles((prev) => ({ ...prev, [slug]: role }))
              }
              onInclude={(slug, next) =>
                setDropped((prev) => {
                  const copy = { ...prev };
                  if (next) delete copy[slug];
                  else copy[slug] = true;
                  return copy;
                })
              }
              onDeny={(slug, userId) => decline.mutate({ slug, userId })}
            />
          ))}
        </ul>
      </List>

      {grantable.length === 0 ? null : (
        <>
          {picker.candidates.length === 0 ? (
            <NoTarget hasAgents={agents.length > 0} />
          ) : (
            <AuthTargetFieldset
              // No `me`: a grant here never lands on the opener (T-301).
              picker={picker}
              legend="Grant access to"
              // Creating an account here would grant a role to something that
              // is not the caller that failed.
              allowNew={false}
            />
          )}
          <div className="todou-auth-page-actions flex flex-wrap items-center justify-between">
            <RolePermissionsDialog />
            <Button
              className="ml-auto max-w-full"
              onClick={() => subject !== null && grant.mutate(subject)}
              disabled={subject === null || grant.isPending}
            >
              <span className="truncate">
                {grant.isPending ? "Adding…" : grantLabel}
              </span>
            </Button>
          </div>
        </>
      )}
    </PageShell>
  );
}

/**
 * Stands where the fieldset would be when the opener owns no account a grant
 * could land on. The two causes need different instructions, so they are told
 * apart here rather than folded into one sentence (as on AddAgentPicker).
 */
function NoTarget({ hasAgents }: { hasAgents: boolean }) {
  const linkClass =
    "todou-emphasis todou-emphasis--tone-foreground todou-plain-link";
  return (
    <div className="todou-auth-target-picker flex flex-col">
      <GroupHeading asChild>
        <h2>Grant access to</h2>
      </GroupHeading>
      <p className="todou-auth-page-text todou-auth-page-text--size-sm">
        A grant here lands on an agent you own — never on your own account.{" "}
        {hasAgents ? (
          <>
            Every agent you own is deactivated:{" "}
            <Link
              to="/settings/agents"
              search={{ state: "deactivated" }}
              className={linkClass}
            >
              reactivate one
            </Link>
            , then come back to this page.
          </>
        ) : (
          <>
            You own none yet:{" "}
            <Link to="/settings/agents" className={linkClass}>
              create an agent
            </Link>
            , then come back to this page.
          </>
        )}
      </p>
    </div>
  );
}

function TargetRow({
  row,
  project,
  projects,
  refs,
  denyUid,
  busy,
  onChoose,
  onRole,
  onInclude,
  onDeny,
}: {
  row: Row;
  project: ProjectBriefRow | undefined;
  projects: readonly ProjectBriefRow[];
  refs: Record<string, ProjectRefOption>;
  denyUid: number | undefined;
  busy: boolean;
  onChoose: (slug: string) => void;
  onRole: (slug: string, role: MemberRole) => void;
  onInclude: (slug: string, next: boolean) => void;
  onDeny: (slug: string, userId: number) => void;
}) {
  const { raw, target, slug, members, isAdmin, role, included } = row;
  if (target.kind === "none") {
    return (
      <ListItem asChild>
        <li className="todou-auth-target todou-auth-target--kind-unknown">
          <p className="todou-auth-target-ref">{raw}</p>
          {/* The one sentence this page may say about a project it cannot see,
            and therefore the same sentence it says about one that does not
            exist. No Decline either: declining names a project. */}
          <p className="todou-auth-target-note todou-auth-target-note--size-sm">
            No project you can read answers to this. If such a project does
            exist, only someone who can see it can act on this request.
          </p>
        </li>
      </ListItem>
    );
  }

  if (slug === null) {
    return (
      <ListItem asChild>
        <li className="todou-auth-target todou-auth-target--kind-ambiguous">
          <p className="todou-auth-target-ref">{raw}</p>
          <p className="todou-auth-target-note todou-auth-target-note--size-sm">
            Several projects you can read answer to this — pick the one it
            means.
          </p>
          <div className="todou-auth-target-choices flex flex-wrap">
            {(target.kind === "several" ? target.slugs : []).map(
              (candidate) => {
                const candidateProject = projects.find(
                  (project) => project.slug === candidate,
                );
                return (
                  <Button
                    key={candidate}
                    size="sm"
                    variant="outline"
                    onClick={() => onChoose(candidate)}
                  >
                    <ProjectIcon
                      project={{
                        slug: candidate,
                        name: candidateProject?.name ?? candidate,
                        prefix: refs[candidate]?.prefix ?? null,
                        icon_url: candidateProject?.icon_url,
                      }}
                      className="todou-project-icon"
                      aria-hidden
                    />
                    {candidate}
                  </Button>
                );
              },
            )}
          </div>
        </li>
      </ListItem>
    );
  }

  const admins = (members ?? []).filter((m) => m.role === "admin");
  const name = project?.name ?? slug;

  return (
    <ListItem asChild>
      <li className="todou-auth-target todou-auth-target--kind-project flex flex-wrap items-center">
        {isAdmin ? (
          <Checkbox
            aria-label={`include ${slug}`}
            checked={included}
            onCheckedChange={(checked) => onInclude(slug, checked === true)}
          />
        ) : null}
        <div className="todou-auth-target-identity flex min-w-40 flex-1 items-center">
          <ProjectIcon
            project={{
              slug,
              name,
              prefix: refs[slug]?.prefix ?? null,
              icon_url: project?.icon_url,
            }}
            className="todou-project-icon"
            aria-hidden
          />
          <div>
            <p className="todou-auth-target-name">{name}</p>
            <p className="todou-auth-target-slug">{slug}</p>
          </div>
        </div>
        {isAdmin ? (
          <RolePicker
            value={role}
            onValueChange={(next) => onRole(slug, next)}
            aria-label={`Role in ${name}`}
          />
        ) : (
          <p className="todou-auth-target-note todou-auth-target-note--size-sm todou-auth-target-note--with-admins flex flex-wrap items-center">
            {/* Naming the project is no disclosure: reading it is what got the
              opener this far, and saying nothing would read as a broken
              link. Same wording as the read-only member row elsewhere. */}
            <span>You are not an admin of {name}</span>
            {admins.length === 0 ? null : (
              <>
                <span>— ask</span>
                {admins.map((admin) => (
                  <UserChip key={admin.user.id} user={admin.user} />
                ))}
              </>
            )}
          </p>
        )}
        {denyUid === undefined ? null : (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onDeny(slug, denyUid)}
          >
            Decline
          </Button>
        )}
      </li>
    </ListItem>
  );
}

export function GrantAccessPage() {
  const routerSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = parseGrantSearch(routerSearch);
  // Read once, and from `window.location`: the router never sees a fragment,
  // which is exactly why the reason travels in one.
  const [reason] = useState(() =>
    readReason(typeof window === "undefined" ? "" : window.location.hash),
  );

  const me = useQuery(meQuery);
  const agents = useQuery(agentsQuery);
  const projects = useQuery(projectsQuery);
  const directory = useQuery(referenceDirectoryQuery);
  const meData = me.data;
  const agentsData = agents.data;
  const projectsData = projects.data;
  const hasContent =
    meData !== undefined &&
    agentsData !== undefined &&
    projectsData !== undefined;
  const { replace, notice } = useReadFailure(
    [me.error, agents.error, projects.error],
    hasContent,
    [meQuery.queryKey, agentsQuery.queryKey, projectsQuery.queryKey],
  );
  const retry = () =>
    void Promise.all([me.refetch(), agents.refetch(), projects.refetch()]);
  const retrying = me.isFetching || agents.isFetching || projects.isFetching;

  if (search.targets.length === 0) {
    return (
      <PageShell>
        <h1 className="sr-only">Access request</h1>
        <p className="todou-auth-page-error todou-auth-page-error--size-sm">
          This access link names no project. Re-run the command that printed it.
        </p>
      </PageShell>
    );
  }
  if (replace) {
    return (
      <PageShell>
        <LoadFailure
          orientation="vertical"
          message="Couldn't load your projects"
          detail={replace}
          onRetry={retry}
          retrying={retrying}
        />
      </PageShell>
    );
  }
  if (!hasContent || directory.isPending) {
    return <PageSkeleton kind="grant-access" />;
  }
  return (
    <GrantAccessCard
      search={search}
      reason={reason}
      me={meData}
      agents={agentsData}
      projects={projectsData}
      directory={directory.data ?? null}
      refreshFailure={
        notice ? (
          <RefreshFailure
            what="your projects"
            detail={notice}
            onRetry={retry}
            retrying={retrying}
          />
        ) : null
      }
    />
  );
}
