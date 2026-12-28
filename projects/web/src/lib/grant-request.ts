import {
  type Agent,
  type AgentMemberships,
  can,
  type Member,
  MemberRole,
  type Project,
  type PublicUser,
  roleCovers,
  type UserRef,
} from "@todou/shared";
import { cappedRole } from "@/lib/roles.ts";

/**
 * What a `/grant-access` link asks for (T-280), and what the page may say and
 * do about it (T-1225). Pure, so that every state is testable by itself.
 *
 * A link is written by whoever sends it. It suggests an agent, a project and
 * a role and settles none of them: the names shown are the server's own, the
 * role stays where it would have been without the link, and nothing is written
 * before a button that names all three.
 */
export type GrantSearch = {
  /** Deduped; a link may name several projects. */
  targets: string[];
  /** Shown only where the server has no account to show in its place. */
  login?: string;
  /** Which account the link is about. */
  uid?: number;
  /** What the refused command needed. Said, never picked. */
  role?: MemberRole;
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
  const role = MemberRole.safeParse(search.role);
  return {
    targets: [...new Set(targets)],
    ...(login === "" ? {} : { login }),
    ...(Number.isInteger(uid) && uid > 0 ? { uid } : {}),
    ...(role.success ? { role: role.data } : {}),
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

type Account = Pick<
  UserRef,
  "id" | "login" | "display_name" | "avatar_url" | "kind"
>;

/** The account on the left of the card. */
export type GrantSubject =
  /** An active agent of the viewer's. */
  | { kind: "mine"; user: Account }
  /** Somebody else's agent, which the viewer can see for other reasons. */
  | { kind: "theirs"; user: Account; owner: { id: number; login: string } }
  | { kind: "deactivated"; user: Account }
  /** A grant here never lands on a person, the viewer included (T-301). */
  | { kind: "person"; user: Account }
  /** No account the viewer can see; all there is to show is the link's word. */
  | { kind: "unseen"; login: string | undefined };

/**
 * Whom to ask the server about: an account the link names that is not one of
 * the viewer's agents. An all-digit login would read as an id.
 */
export function strangerRef(
  search: GrantSearch,
  agents: readonly Agent[],
): string | null {
  if (ownAgent(search, agents) !== undefined) return null;
  if (search.uid !== undefined) return String(search.uid);
  return search.login === undefined || /^\d+$/.test(search.login)
    ? null
    : search.login;
}

/** By id where the link has one: a login can be changed, and given on. */
const ownAgent = (search: GrantSearch, agents: readonly Agent[]) =>
  agents.find((agent) =>
    search.uid === undefined
      ? agent.login === search.login
      : agent.id === search.uid,
  );

/** Null where the link names nobody and the viewer has to say who. */
export function linkedSubject(
  search: GrantSearch,
  agents: readonly Agent[],
  /** What `strangerRef` came back as; undefined for "no such account". */
  stranger: PublicUser | undefined,
): GrantSubject | null {
  if (search.uid === undefined && search.login === undefined) return null;
  const own = ownAgent(search, agents);
  if (own !== undefined) return subjectOf(own);
  if (stranger === undefined) return { kind: "unseen", login: search.login };
  if (stranger.kind !== "machine") return { kind: "person", user: stranger };
  return stranger.owner === null
    ? { kind: "unseen", login: stranger.login }
    : { kind: "theirs", user: stranger, owner: stranger.owner };
}

export const subjectOf = (agent: Agent): GrantSubject => ({
  kind: agent.disabled_at === null ? "mine" : "deactivated",
  user: agent,
});

/** What of a project the card draws and decides by. */
export type GrantProject = Pick<
  Project,
  "id" | "slug" | "name" | "icon_url" | "viewer_role" | "viewer_is_member"
>;

/** The project on the right of the card. */
export type GrantPlace =
  | { kind: "project"; project: GrantProject }
  /** Several readable projects answer to the link's spelling. */
  | { kind: "several"; raw: string; slugs: string[] }
  /** None does, which is all that may be said of it. */
  | { kind: "unread"; raw: string };

/** What the card is about to say, and with it what can be done there. */
export type GrantStage =
  | { kind: "choose" }
  | { kind: "unread"; raw: string }
  | { kind: "several"; slugs: string[] }
  | { kind: "unseen" }
  | { kind: "person" }
  | { kind: "deactivated" }
  | { kind: "declined" }
  /** Not the viewer's to add; who else could. */
  | { kind: "refused"; admins: UserRef[] }
  /** An agent is in a project only while its owner is (T-340). */
  | { kind: "ownerless"; owner: string }
  | { kind: "loading" }
  | {
      kind: "ready";
      /** What it is there already; null for not a member. */
      held: MemberRole | null;
      /** The highest role it may be given. */
      ceiling: MemberRole;
      /** Selected until the viewer picks another. */
      role: MemberRole;
      /** What the link asks for, where it does not hold that already. */
      asked: MemberRole | null;
    }
  /** It holds what the link asks for. */
  | { kind: "granted"; role: MemberRole };

/** The role a fresh grant offers, as every other agent-adding UI does. */
const FRESH_ROLE: MemberRole = "writer";

export function grantStage({
  subject,
  place,
  instanceAdmin,
  memberships,
  members,
  declined,
  asked,
}: {
  subject: GrantSubject | null;
  place: GrantPlace | null;
  instanceAdmin: boolean;
  /** Where the viewer's agents are, and what the viewer may give them. */
  memberships: AgentMemberships;
  /** The project's, read for `theirs` and for whom to ask; else undefined. */
  members: readonly Member[] | undefined;
  /** The link's own request was turned down. */
  declined: boolean;
  /** The link's role; null once either side is not the link's any more. */
  asked: MemberRole | null;
}): GrantStage {
  if (place?.kind === "unread") return { kind: "unread", raw: place.raw };
  if (place?.kind === "several") return { kind: "several", slugs: place.slugs };
  const project = place?.project;

  const ready = (held: MemberRole | null, ceiling: MemberRole): GrantStage => {
    if (held !== null && asked !== null && roleCovers(held, asked)) {
      return { kind: "granted", role: held };
    }
    if (held === null && declined) return { kind: "declined" };
    return {
      kind: "ready",
      held,
      ceiling,
      role: held ?? cappedRole(FRESH_ROLE, ceiling) ?? ceiling,
      asked,
    };
  };
  const refused = (): GrantStage =>
    declined
      ? { kind: "declined" }
      : {
          kind: "refused",
          admins: (members ?? [])
            .filter((member) => member.role === "admin")
            .map((member) => member.user),
        };

  if (subject?.kind === "mine") {
    if (project === undefined) return { kind: "choose" };
    const mine = memberships.manageable_projects.find(
      (candidate) => candidate.slug === project.slug,
    )?.my_role;
    // The owner's own to do at any role from reader up, no admin needed
    // (T-340). What they may give is what their own role covers.
    if (mine === undefined || !can(mine, "member.set_own_agent")) {
      return refused();
    }
    const held = memberships.memberships.find(
      (row) =>
        row.agent_id === subject.user.id && row.project.slug === project.slug,
    )?.role;
    return ready(held ?? null, instanceAdmin ? "admin" : mine);
  }

  if (project !== undefined && declined) {
    const held = members?.find((m) => m.user.id === userIdOf(subject));
    if (held === undefined) return { kind: "declined" };
  }
  if (subject === null) return { kind: "choose" };
  if (subject.kind !== "theirs") return { kind: subject.kind };
  if (project === undefined) return { kind: "choose" };
  if (!can(project.viewer_role ?? null, "member.set")) return refused();
  if (members === undefined) return { kind: "loading" };
  const roleOf = (id: number) =>
    members.find((member) => member.user.id === id)?.role;
  const ceiling = roleOf(subject.owner.id);
  if (ceiling === undefined) {
    return { kind: "ownerless", owner: subject.owner.login };
  }
  return ready(roleOf(subject.user.id) ?? null, ceiling);
}

export const userIdOf = (subject: GrantSubject | null): number | undefined =>
  subject === null || subject.kind === "unseen" ? undefined : subject.user.id;

/** "a writer", "an admin". */
export const aRole = (role: string): string =>
  `${/^[aeiou]/.test(role) ? "an" : "a"} ${role}`;
