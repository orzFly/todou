import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { CopyButton } from "@orz/ui/components/copy-button";
import { FilterMenu } from "@orz/ui/components/filter-menu";
import { Frame } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { Skeleton } from "@orz/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  type Agent,
  type AgentMemberships,
  can,
  type Me,
  type MemberRole,
  type PublicUser,
  type ReferenceDirectory,
  type UserRef,
} from "@todou/shared";
import { clsx } from "clsx";
import { CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  accessDenialsQuery,
  agentMembershipsQuery,
  agentsQuery,
  api,
  membersQuery,
  meQuery,
  projectsQuery,
} from "@/api/queries.ts";
import { referenceDirectoryQuery } from "@/api/references.ts";
import { userQuery } from "@/api/users.ts";
import {
  GrantCardSkeleton,
  PageSkeleton,
} from "@/components/page-skeleton.tsx";
import { RolePicker } from "@/components/settings/role-picker.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { ProjectRow } from "@/components/shared/project-row.tsx";
import { RolePermissionsDialog } from "@/components/shared/role-permissions-table.tsx";
import {
  displayNameOf,
  UserAvatar,
  UserChip,
} from "@/components/shared/user-chip.tsx";
import { UserPicker } from "@/components/shared/user-picker.tsx";
import { detailText } from "@/lib/failure-toast.ts";
import {
  aRole,
  type GrantPlace,
  type GrantProject,
  type GrantSearch,
  type GrantStage,
  type GrantSubject,
  grantStage,
  linkedSubject,
  parseGrantSearch,
  readReason,
  strangerRef,
  subjectOf,
  userIdOf,
} from "@/lib/grant-request.ts";
import { resolveGrantTarget } from "@/lib/grant-target.ts";
import { classifyReadFailure, statusOf } from "@/lib/http-status.ts";
import { matchProject } from "@/lib/project-match.ts";
import { projectSpellings } from "@/lib/project-spellings.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/**
 * Where the link a failed CLI command printed lands (T-280): an agent could
 * not read some project, and somebody who can decides — a role here, or no.
 * The title says what the page is for. Under it one card asks one question
 * about one agent and one project, and turns into its answer where it stands
 * (T-1225). Both sides can be changed, so the page opened without a link asks
 * the same question from the start.
 *
 * The page implements no visibility policy of its own. What the opener may
 * see comes from the projects they can already list, so a target outside
 * that reach is indistinguishable from a target naming nothing, and the
 * agent that printed the link learns nothing by opening it itself.
 */
function PageShell({ children }: { children: ReactNode }) {
  return (
    <div className="todou-auth-page todou-auth-page--kind-grant mx-auto flex max-w-lg flex-col">
      <h1 className="todou-grant-access-title mb-1 sm:mb-2">
        Give an agent access
      </h1>
      {children}
    </div>
  );
}

/** An answer given on this card; it stands until either side is changed. */
type Given = {
  slug: string;
  userId: number;
  role: MemberRole;
  /** What it held before, for Undo; null for not a member. */
  before: MemberRole | null;
};

export function GrantAccessCard({
  search,
  target,
  reason,
  me,
  agents,
  stranger,
  projects,
  directory,
  memberships,
}: {
  search: GrantSearch;
  /** The project as the link spells it; undefined where it names none. */
  target: string | undefined;
  reason: string | null;
  me: Me;
  agents: Agent[];
  /** The account the link names, where it is not one of `agents`. */
  stranger: PublicUser | undefined;
  projects: readonly GrantProject[];
  directory: ReferenceDirectory | null;
  memberships: AgentMemberships;
}) {
  const queryClient = useQueryClient();
  // Undefined for as long as the link's own stands.
  const [pickedAgent, setPickedAgent] = useState<number>();
  const [pickedSlug, setPickedSlug] = useState<string>();
  const [pickedRole, setPickedRole] = useState<{
    pair: string;
    role: MemberRole;
  }>();
  const [given, setGiven] = useState<Given | null>(null);
  // Ahead of the list of declines, which is read again behind it.
  const [turnedDown, setTurnedDown] = useState<boolean>();

  const linked = linkedSubject(search, agents, stranger);
  const picked = agents.find((agent) => agent.id === pickedAgent);
  const subject = picked === undefined ? linked : subjectOf(picked);
  const userId = userIdOf(subject);
  const asLinkedAgent = picked === undefined && linked !== null;

  const answers =
    target === undefined
      ? null
      : resolveGrantTarget(target, { projects, directory });
  const place = placeOf(target, answers, pickedSlug, projects);
  const project = place?.kind === "project" ? place.project : undefined;
  const slug = project?.slug;
  const asLinkedPlace =
    slug !== undefined &&
    (answers?.kind === "one"
      ? answers.slug === slug
      : answers?.kind === "several" && answers.slugs.includes(slug));
  // Decline, and what the command needed, are about the request the link
  // made. They say nothing of another agent or another project.
  const asLinked = asLinkedAgent && asLinkedPlace;
  /** Whom a Decline is recorded against, who may be nobody the opener sees. */
  const requester = asLinked ? (userId ?? search.uid) : undefined;

  const role = project?.viewer_role ?? null;
  const members = useQuery({
    ...membersQuery(slug ?? ""),
    enabled:
      slug !== undefined &&
      (subject?.kind === "theirs" || subject?.kind === "person") &&
      can(role, "member.list"),
  });
  const denials = useQuery({
    ...accessDenialsQuery(slug ?? ""),
    enabled: slug !== undefined && can(role, "access_denial.list"),
  });
  const denied = (id: number | undefined) =>
    denials.data?.some((denial) => denial.user.id === id) ?? false;
  const waiting =
    members.isLoading || (requester !== undefined && denials.isLoading);

  const stage: GrantStage = waiting
    ? { kind: "loading" }
    : grantStage({
        subject,
        place,
        instanceAdmin: me.is_instance_admin,
        memberships,
        members: members.data,
        declined: requester !== undefined && (turnedDown ?? denied(requester)),
        asked: asLinked ? (search.role ?? null) : null,
      });

  // Not returned to a mutation unless its answer has to be drawn from them.
  const refresh = (at: string) =>
    Promise.all(
      [
        ["members", at],
        ["access-denials", at],
        agentMembershipsQuery.queryKey,
        projectsQuery.queryKey,
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );

  const add = useMutation({
    mutationFn: async (next: Given) => {
      // Somebody's earlier no would go on silencing this agent's CLI here.
      if (denied(next.userId)) {
        await api
          .allowAccess(next.slug, next.userId)
          .catch((error: unknown) => {
            if (statusOf(error) !== 404) throw error;
          });
      }
      await api.setMember(next.slug, next.userId, next.role);
    },
    onSuccess: (_data, next) => setGiven(next),
    onSettled: (_data, _error, next) => void refresh(next.slug),
  });
  const undo = useMutation({
    mutationFn: async (was: Given) => {
      if (was.before === null) await api.removeMember(was.slug, was.userId);
      else await api.setMember(was.slug, was.userId, was.before);
      await refresh(was.slug);
    },
    onSuccess: () => setGiven(null),
  });
  const decline = useMutation({
    mutationFn: (vars: { slug: string; userId: number; denied: boolean }) =>
      vars.denied
        ? api.denyAccess(vars.slug, vars.userId)
        : api.allowAccess(vars.slug, vars.userId),
    onSuccess: (_data, vars) => setTurnedDown(vars.denied),
    onSettled: (_data, _error, vars) => void refresh(vars.slug),
  });
  const busy = add.isPending || undo.isPending || decline.isPending;
  /** Another agent or another project is another question. */
  const change = (apply: () => void) => {
    add.reset();
    undo.reset();
    decline.reset();
    apply();
  };

  if (
    stage.kind === "loading" &&
    !members.isError &&
    pickedAgent === undefined &&
    pickedSlug === undefined
  ) {
    return <GrantCardSkeleton />;
  }

  const answer =
    given !== null && given.slug === slug && given.userId === userId
      ? given
      : null;
  const projectName = project?.name ?? "";
  const who = subject === null || subject.kind === "unseen" ? null : subject;
  const agentName = who === null ? "" : displayNameOf(who.user);
  const pair = `${userId}:${slug}`;
  const nextRole =
    stage.kind !== "ready"
      ? null
      : pickedRole?.pair === pair
        ? pickedRole.role
        : stage.role;
  const mayDecline =
    answer === null &&
    slug !== undefined &&
    requester !== undefined &&
    subject?.kind !== "person" &&
    can(role, "access_denial.set");

  const openProject = (
    <Button asChild variant="outline">
      <Link to="/projects/$slug" params={{ slug: slug ?? "" }}>
        <span className="truncate">Open {projectName}</span>
      </Link>
    </Button>
  );
  const openMembers = (
    <Button asChild variant="outline" className="w-full">
      <Link to="/projects/$slug/settings/members" params={{ slug: slug ?? "" }}>
        Open members
      </Link>
    </Button>
  );
  const nowHolds = (held: string) =>
    `${agentName} is ${aRole(held)} in ${projectName}`;
  const tellIt = (held: string) =>
    // An agent the opener put here themselves has no command to run again.
    asLinkedAgent ? (
      <Frame
        inset
        className="todou-grant-access-next flex flex-wrap items-center justify-between"
      >
        <p>Tell it to run the command again.</p>
        <CopyButton
          variant="outline"
          size="sm"
          text={`You now have ${held} access to ${slug}. Run the command again.`}
        >
          Copy for the agent
        </CopyButton>
      </Frame>
    ) : null;

  const rolePicker = (at: GrantStage & { kind: "ready" }) => (
    <RolePicker
      value={nextRole ?? at.role}
      onValueChange={(to) => setPickedRole({ pair, role: to })}
      ceiling={at.ceiling}
      ceilingSuffix={
        subject?.kind === "theirs" ? "— above the owner" : "— above your role"
      }
      disabled={busy}
      size="default"
      className="todou-grant-access-role shrink"
      aria-label={`Role in ${projectName}`}
    />
  );

  const said = ((): {
    title: string;
    mark?: "done" | "no";
    /** What it goes over as, set into the arrow. */
    as?: ReactNode;
    /** More about the title, right under it. */
    notes?: string[];
    body?: ReactNode;
  } => {
    if (answer !== null) {
      return {
        title: nowHolds(answer.role),
        mark: "done",
        body: (
          <>
            {tellIt(answer.role)}
            {undo.isError ? (
              <ActionFailure
                className="todou-grant-access-failure"
                message="Couldn't undo it."
                detail={undo.error}
              />
            ) : null}
            <div className="todou-auth-page-actions flex flex-wrap justify-between">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => undo.mutate(answer)}
              >
                Undo
              </Button>
              {openProject}
            </div>
          </>
        ),
      };
    }
    switch (stage.kind) {
      case "choose":
        return {
          title: "Add an agent to a project",
          body: (
            <Button size="lg" className="w-full" disabled>
              Add to project
            </Button>
          ),
        };
      case "unread":
        return {
          title: "You can’t see this project",
          // The one thing this page may say about a project it cannot see, and
          // therefore the same thing it says about one that does not exist.
          // No Decline either: declining names a project.
          body: (
            <p className="todou-grant-access-says">
              No project you can read is called{" "}
              <span className="todou-grant-access-raw">{stage.raw}</span>. If it
              exists, someone in it has to open this link.
            </p>
          ),
        };
      case "several":
        return {
          title: "Which project?",
          body: (
            <>
              <p className="todou-grant-access-says">
                Several projects you can read answer to this — pick the one it
                means.
              </p>
              <div className="todou-grant-access-choices flex flex-wrap justify-center">
                {stage.slugs.map((candidate) => (
                  <Button
                    key={candidate}
                    size="sm"
                    variant="outline"
                    onClick={() => change(() => setPickedSlug(candidate))}
                  >
                    <PlaceIcon
                      project={projects.find((p) => p.slug === candidate)}
                      directory={directory}
                    />
                    {candidate}
                  </Button>
                ))}
              </div>
            </>
          ),
        };
      case "unseen":
        return {
          title: "This is not one of your agents",
          body: (
            <>
              <p className="todou-grant-access-says">
                Only its owner can add it. Send them this link.
              </p>
              <CopyButton
                variant="outline"
                className="w-full"
                text={() => window.location.href}
              >
                Copy link
              </CopyButton>
            </>
          ),
        };
      case "deactivated":
        return {
          title: "This agent is deactivated",
          body: (
            <Button asChild variant="outline" className="w-full">
              <Link
                to="/settings/agents/$login"
                params={{ login: who?.user.login ?? "" }}
              >
                Open its settings
              </Link>
            </Button>
          ),
        };
      case "person":
        return {
          title: "This account is not an agent",
          body:
            slug === undefined ? null : userId !== me.id &&
              can(role, "member.set") ? (
              openMembers
            ) : (
              <WhomToAsk
                name={projectName}
                admins={(members.data ?? [])
                  .filter((member) => member.role === "admin")
                  .map((member) => member.user)}
              />
            ),
        };
      case "refused":
        return {
          title: `You can’t add this agent to ${projectName}`,
          body: <WhomToAsk name={projectName} admins={stage.admins} />,
        };
      case "ownerless":
        return {
          title: `@${stage.owner}, its owner, is not in ${projectName}`,
          body: openMembers,
        };
      case "declined":
        return {
          title: "Declined",
          mark: "no",
          body: (
            <>
              <p className="todou-grant-access-says">
                Its CLI will stop offering this link.
              </p>
              {decline.isError ? (
                <ActionFailure
                  className="todou-grant-access-failure"
                  message="Couldn't undo it."
                  detail={decline.error}
                />
              ) : null}
              <Button
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={() =>
                  slug !== undefined &&
                  requester !== undefined &&
                  decline.mutate({ slug, userId: requester, denied: false })
                }
              >
                Undo
              </Button>
            </>
          ),
        };
      case "granted":
        return {
          title: nowHolds(stage.role),
          mark: "done",
          body: (
            <>
              {tellIt(stage.role)}
              <div className="todou-auth-page-actions flex justify-end">
                {openProject}
              </div>
            </>
          ),
        };
      case "loading":
        return {
          title: `Add this agent to ${projectName}?`,
          // What the owner may give there is in the list of members alone.
          as: members.isError ? undefined : (
            <Skeleton className="h-control-lg w-28 shrink" />
          ),
          body: members.isError ? (
            <LoadFailure
              orientation="horizontal"
              message="Couldn't load the members"
              detail={detailText(members.error)}
              onRetry={() => void members.refetch()}
              retrying={members.isFetching}
            />
          ) : (
            <Skeleton className="h-10 w-full" />
          ),
        };
      case "ready": {
        const next = nextRole ?? stage.role;
        const joins =
          stage.held === null &&
          subject?.kind === "mine" &&
          me.is_instance_admin &&
          project?.viewer_is_member === false;
        return {
          title:
            stage.held === null
              ? `Add this agent to ${projectName}?`
              : nowHolds(stage.held),
          as: rolePicker(stage),
          notes: [
            // The link's word, and no more than that: the role in the arrow is
            // what it would be without the link.
            ...(stage.asked === null
              ? []
              : [`The link asks for ${stage.asked}.`]),
            ...(joins
              ? [`This also adds you to ${projectName} as ${next}.`]
              : []),
          ],
          body: (
            <>
              {add.isError ? (
                <ActionFailure
                  className="todou-grant-access-failure"
                  message={
                    stage.held === null
                      ? "Couldn't add the agent."
                      : "Couldn't change the role."
                  }
                  detail={add.error}
                />
              ) : decline.isError ? (
                <ActionFailure
                  className="todou-grant-access-failure"
                  message="Couldn't decline the request."
                  detail={decline.error}
                />
              ) : null}
              <Button
                size="lg"
                className="todou-grant-access-add w-full"
                disabled={busy || next === stage.held}
                onClick={() =>
                  slug !== undefined &&
                  userId !== undefined &&
                  add.mutate({ slug, userId, role: next, before: stage.held })
                }
              >
                {stage.held === null
                  ? `Add to ${projectName} as ${next}`
                  : next === stage.held
                    ? "Change role"
                    : `Change to ${next}`}
              </Button>
            </>
          ),
        };
      }
    }
  })();

  return (
    <Card>
      <CardContent className="todou-auth-page-body flex flex-col">
        <div
          className="todou-grant-access-pair grid grid-cols-2"
          data-way={said.mark ?? (said.as === undefined ? "open" : "role")}
        >
          <AgentSide
            subject={subject}
            agents={agents}
            linked={linked}
            busy={busy}
            onPick={(id) =>
              change(() =>
                setPickedAgent(id === userIdOf(linked) ? undefined : id),
              )
            }
          />
          <Way mark={said.mark} as={said.as} />
          <ProjectSide
            place={place}
            projects={projects}
            directory={directory}
            busy={busy}
            onPick={(to) => change(() => setPickedSlug(to))}
          />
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
        {/* The question becomes its answer in place, and a screen reader hears
            it. Said round the title: on it, it would be more than a heading. */}
        <div
          aria-live="polite"
          className="todou-auth-page-head flex flex-col text-center text-balance"
        >
          <h2 className="todou-auth-page-title">{said.title}</h2>
        </div>
        {said.notes?.map((note) => (
          <p key={note} className="todou-grant-access-note">
            {note}
          </p>
        ))}
        {said.body}
        {mayDecline &&
        (stage.kind === "ready" ||
          stage.kind === "refused" ||
          stage.kind === "unseen" ||
          stage.kind === "ownerless") ? (
          <Button
            variant="ghost"
            className="todou-grant-access-decline w-full"
            disabled={busy}
            onClick={() =>
              slug !== undefined &&
              requester !== undefined &&
              decline.mutate({ slug, userId: requester, denied: true })
            }
          >
            Decline
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function placeOf(
  target: string | undefined,
  answers: ReturnType<typeof resolveGrantTarget> | null,
  pickedSlug: string | undefined,
  projects: readonly GrantProject[],
): GrantPlace | null {
  const slug =
    pickedSlug ?? (answers?.kind === "one" ? answers.slug : undefined);
  const project = projects.find((candidate) => candidate.slug === slug);
  if (project !== undefined) return { kind: "project", project };
  if (target === undefined || answers === null) return null;
  return answers.kind === "several"
    ? { kind: "several", raw: target, slugs: answers.slugs }
    : { kind: "unread", raw: target };
}

/** Naming the project is no disclosure: reading it is what got them here. */
function WhomToAsk({ name, admins }: { name: string; admins: UserRef[] }) {
  return (
    <p className="todou-grant-access-says todou-grant-access-ask flex flex-wrap items-center justify-center">
      <span>You are not an admin of {name}</span>
      {admins.length === 0 ? null : (
        <>
          <span>— ask</span>
          {admins.map((admin) => (
            <UserChip key={admin.id} user={admin} />
          ))}
        </>
      )}
    </p>
  );
}

const SIDE =
  "todou-grant-access-side row-start-1 flex min-w-0 flex-col items-center";
const NAMES =
  "todou-grant-access-names flex flex-col items-center self-stretch";

/** As long as its room: what does not fit is cut at the end without a point. */
function Arrow({ point }: { point: boolean }) {
  return (
    <svg
      viewBox="0 0 240 20"
      preserveAspectRatio={point ? "xMaxYMid slice" : "xMinYMid slice"}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className="todou-grant-access-arrow flex-1"
      aria-hidden="true"
    >
      <path d={point ? "M0 10H239M233 4l6 6-6 6" : "M0 10H240"} />
    </svg>
  );
}

/**
 * The way from the agent to the project: an arrow, with the role it goes over
 * as set into it (T-1225), and the answer's mark in its place once there is
 * one. In the first row with the two faces, over the room between them.
 */
function Way({ mark, as }: { mark?: "done" | "no"; as?: ReactNode }) {
  return (
    <div
      className="todou-grant-access-way col-span-full row-start-1 flex flex-col items-center justify-self-center"
      data-mark={mark}
    >
      <div className="todou-grant-access-road flex items-center justify-center self-stretch">
        {mark === "done" ? (
          <CheckIcon aria-hidden />
        ) : mark === "no" ? (
          <XIcon aria-hidden />
        ) : as === undefined ? (
          <Arrow point />
        ) : (
          <>
            <Arrow point={false} />
            {as}
            <Arrow point />
          </>
        )}
      </div>
      {mark === undefined && as !== undefined ? (
        <RolePermissionsDialog />
      ) : null}
    </div>
  );
}

/** What a side is changed with, or filled with where it is empty. */
function PickButton({
  chosen,
  noun,
  busy,
  ...props
}: {
  chosen: boolean;
  noun: "agent" | "project";
  busy: boolean;
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      variant={chosen ? "ghost" : "outline"}
      size="sm"
      // Chosen, it stands level with the other side's; empty, under its face.
      className={clsx("todou-grant-access-change", chosen ? "mt-auto" : "mt-2")}
      disabled={busy}
      aria-label={chosen ? `Change ${noun}` : undefined}
      {...props}
    >
      <span className="truncate">
        {chosen
          ? "Change"
          : noun === "agent"
            ? "Choose an agent"
            : "Choose a project"}
      </span>
      <ChevronDownIcon />
    </Button>
  );
}

/**
 * The account a grant would land on. The names come from the server's own
 * record, never from the link, with the login and the owner under them: two
 * agents may well carry one display name.
 */
function AgentSide({
  subject,
  linked,
  agents,
  busy,
  onPick,
}: {
  subject: GrantSubject | null;
  linked: GrantSubject | null;
  agents: Agent[];
  busy: boolean;
  onPick: (id: number) => void;
}) {
  const active = agents
    .filter((agent) => agent.disabled_at === null)
    .sort((a, b) => displayNameOf(a).localeCompare(displayNameOf(b)));
  // The link's own stays on offer, to come back to.
  const users = [
    ...(linked?.kind === "theirs" ? [linked.user] : []),
    ...active,
  ];
  const id = userIdOf(subject);
  const nobodyElse = users.every((user) => user.id === id);
  return (
    <div className={clsx(SIDE, "col-start-1")}>
      {subject === null || subject.kind === "unseen" ? (
        <>
          <span
            className="todou-grant-access-slot todou-grant-access-slot--of-agent grid place-items-center"
            aria-hidden
          >
            {subject === null ? null : "?"}
          </span>
          {subject?.login === undefined ? null : (
            <span className={NAMES}>
              <span className="todou-grant-access-raw">@{subject.login}</span>
            </span>
          )}
        </>
      ) : (
        <>
          <UserAvatar
            user={subject.user}
            className="todou-grant-access-face"
            aria-hidden
          />
          <span className={NAMES}>
            <span className="todou-grant-access-name">
              {displayNameOf(subject.user)}
            </span>
            <span className="todou-grant-access-login">
              @{subject.user.login}
            </span>
            {subject.kind === "person" ? null : (
              <span className="todou-grant-access-owner">
                {subject.kind === "theirs"
                  ? `@${subject.owner.login}’s agent`
                  : "your agent"}
              </span>
            )}
          </span>
        </>
      )}
      {active.length === 0 && subject === null ? (
        <Button asChild variant="outline" size="sm" className="mt-auto">
          <Link
            to="/settings/agents"
            search={agents.length > 0 ? { state: "deactivated" } : {}}
          >
            {agents.length > 0 ? "Reactivate an agent" : "Create an agent"}
          </Link>
        </Button>
      ) : nobodyElse ? null : (
        <UserPicker
          users={users}
          selectedIds={id === undefined ? [] : [id]}
          onPick={(user) => user !== null && onPick(user.id)}
          noun="agents"
          badge={false}
          trigger={
            <PickButton chosen={subject !== null} noun="agent" busy={busy} />
          }
        />
      )}
    </div>
  );
}

function PlaceIcon({
  project,
  directory,
  className = "todou-project-icon",
}: {
  project: GrantProject | undefined;
  directory: ReferenceDirectory | null;
  className?: `todou-${string}`;
}) {
  if (project === undefined) return null;
  return (
    <ProjectIcon
      project={{ ...project, prefix: prefixOf(project, directory) }}
      className={className}
      aria-hidden
    />
  );
}

const prefixOf = (
  project: GrantProject,
  directory: ReferenceDirectory | null,
): string | null => projectSpellings([project], directory)[0]?.prefix ?? null;

function ProjectSide({
  place,
  projects,
  directory,
  busy,
  onPick,
}: {
  place: GrantPlace | null;
  projects: readonly GrantProject[];
  directory: ReferenceDirectory | null;
  busy: boolean;
  onPick: (slug: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const project = place?.kind === "project" ? place.project : undefined;
  // Nobody can put an agent where they may not even bring their own.
  const candidates = projects.filter((candidate) =>
    can(candidate.viewer_role ?? null, "member.set_own_agent"),
  );
  const rows = candidates.flatMap((candidate) => {
    const prefix = prefixOf(candidate, directory);
    const match = q === "" ? null : matchProject({ ...candidate, prefix }, q);
    return q !== "" && match === null
      ? []
      : [{ id: candidate.slug, project: candidate, prefix, match }];
  });
  return (
    <div className={clsx(SIDE, "col-start-2")}>
      {project === undefined ? (
        <>
          <span
            className="todou-grant-access-slot grid place-items-center"
            aria-hidden
          >
            {place === null ? null : "?"}
          </span>
          {place === null || place.kind === "project" ? null : (
            <span className={NAMES}>
              <span className="todou-grant-access-raw">{place.raw}</span>
            </span>
          )}
        </>
      ) : (
        <>
          <PlaceIcon
            project={project}
            directory={directory}
            className="todou-grant-access-face"
          />
          <span className={NAMES}>
            <span className="todou-grant-access-name">{project.name}</span>
            <span className="todou-grant-access-raw">{project.slug}</span>
          </span>
        </>
      )}
      {candidates.every(
        (candidate) => candidate.slug === project?.slug,
      ) ? null : (
        <FilterMenu
          open={open}
          onOpenChange={setOpen}
          query={query}
          onQueryChange={setQuery}
          selection="single"
          selectedId={project?.slug}
          sections={[{ id: "projects", rows }]}
          onSelect={(row) => onPick(row.id)}
          renderRow={(row) => (
            <ProjectRow
              project={{ ...row.project, prefix: row.prefix }}
              match={row.match}
              icon={<PlaceIcon project={row.project} directory={directory} />}
            />
          )}
          placeholder="Search projects…"
          inputLabel="Search projects"
          listLabel="Projects"
          empty={() => "No projects match"}
          align="end"
          className="w-75 max-w-[calc(100vw-2rem)]"
        >
          <PickButton chosen={place !== null} noun="project" busy={busy} />
        </FilterMenu>
      )}
    </div>
  );
}

/** "No such account, or none you can see", as against a read that failed. */
const isGone = (error: unknown) =>
  error !== null && classifyReadFailure(error) === "refused";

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
  const memberships = useQuery(agentMembershipsQuery);
  const directory = useQuery(referenceDirectoryQuery);
  const ref =
    agents.data === undefined ? null : strangerRef(search, agents.data);
  const stranger = useQuery({
    ...userQuery(ref ?? ""),
    enabled: ref !== null,
    retry: false,
  });
  const strangerGone = isGone(stranger.error);
  const reads = [me, agents, projects, memberships];
  const hasContent =
    me.data !== undefined &&
    agents.data !== undefined &&
    projects.data !== undefined &&
    memberships.data !== undefined &&
    (ref === null || stranger.data !== undefined || strangerGone);
  const { replace, notice } = useReadFailure(
    [
      ...reads.map((read) => read.error),
      strangerGone ? null : (stranger.error as Error | null),
    ],
    hasContent,
    [
      meQuery.queryKey,
      agentsQuery.queryKey,
      projectsQuery.queryKey,
      agentMembershipsQuery.queryKey,
      ref,
    ],
  );
  const retry = () =>
    void Promise.all([
      ...reads.map((read) => read.refetch()),
      ...(ref === null ? [] : [stranger.refetch()]),
    ]);
  const retrying = reads.some((read) => read.isFetching) || stranger.isFetching;

  if (replace) {
    return (
      <PageShell>
        <Card>
          <CardContent className="todou-auth-page-body flex flex-col">
            <LoadFailure
              orientation="vertical"
              message="Couldn't load your agents and projects"
              detail={replace}
              onRetry={retry}
              retrying={retrying}
            />
          </CardContent>
        </Card>
      </PageShell>
    );
  }
  if (!hasContent || directory.isPending) {
    return <PageSkeleton kind="grant-access" />;
  }
  // A link may name several projects; each is a decision of its own.
  const targets = search.targets.length === 0 ? [undefined] : search.targets;
  return (
    <PageShell>
      {notice ? (
        <RefreshFailure
          what="your agents and projects"
          detail={notice}
          onRetry={retry}
          retrying={retrying}
        />
      ) : null}
      {targets.map((target, index) => (
        <GrantAccessCard
          key={target ?? ""}
          search={search}
          target={target}
          reason={index === 0 ? reason : null}
          me={me.data as Me}
          agents={agents.data as Agent[]}
          stranger={strangerGone ? undefined : stranger.data}
          projects={projects.data ?? []}
          directory={directory.data ?? null}
          memberships={memberships.data as AgentMemberships}
        />
      ))}
    </PageShell>
  );
}
