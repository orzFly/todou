import { enumLookup } from "./enum-fallback.ts";
import type { MemberRole } from "./schemas/project.ts";

/**
 * The order of the roles. From reader up it is a ladder: each role holds
 * everything the one below it holds. `reporter` was added between reader and
 * writer because what it gains — opening issues, commenting, and fixing its
 * own — was already a subset of writer's, so nothing had to become a lattice.
 *
 * `guest` is not on that ladder (T-788). It ranks lowest because everything
 * it holds reaches only the cards it authored, but it can open issues, which
 * reader cannot. A rank therefore says whether a role passes a `minRole`, and
 * the capabilities that let guest in say so per entry with `guest: "own"`.
 * Whether one role allows no more than another is not a comparison of ranks;
 * ask `roleCovers`.
 */
export const ROLE_RANK: Record<MemberRole, number> = {
  guest: 0,
  reader: 1,
  reporter: 2,
  writer: 3,
  admin: 4,
};

/** Future roles have no rank: callers must refuse to compare them. */
export function roleRankOf(role: string): number | undefined {
  return enumLookup<MemberRole, number | undefined>(
    ROLE_RANK,
    role,
    () => undefined,
    "role",
  );
}

type Capability = {
  id: string;
  /** The lowest role the gate lets through. */
  minRole: MemberRole;
  /**
   * - `"gate"` — enforced by `requireCapability`; editing `minRole` here is
   *   the behaviour change, with no server code to edit alongside it.
   * - `"addressed"` — the route resolves the project without demanding a
   *   role, and visibility is decided afterwards from where the thing now
   *   lives (T-242). `minRole` is then the floor a reader needs to see
   *   anything at all, not a gate anyone can move.
   */
  enforce: "gate" | "addressed";
  /**
   * Orthogonal to the role order: reaching `minRole` still only reaches your
   * own rows, until you reach `until`. Without this flag the permission table
   * would read "writers may delete issues" where the code means "their own".
   */
  ownerOnly?: { until: MemberRole };
  /**
   * `guest` holds this, but only over cards it authored (T-788). Absent
   * means `guest` does not hold it, whatever the rank says — so a capability
   * added later stays closed to it until someone decides otherwise here.
   */
  guest?: "own";
};

/**
 * Every role check in the product, in one place, so the same field is read
 * by the gate that enforces it and by the table that documents it. Anything
 * less — a second list for the UI, prose in an OpenAPI summary — drifts,
 * which is exactly how the four copies this replaced came about.
 *
 * Two tests in the server package keep it honest: no `requireProject` call
 * may pass a role literal, and no `"gate"` entry may go unused.
 */
export const CAPABILITIES = [
  {
    id: "project.read",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "project.stream",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  { id: "project.update", minRole: "admin", enforce: "gate" },
  { id: "project.delete", minRole: "admin", enforce: "gate" },
  {
    id: "project.mute",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },

  { id: "member.list", minRole: "reader", enforce: "gate" },
  { id: "member.set", minRole: "admin", enforce: "gate" },
  { id: "member.remove", minRole: "admin", enforce: "gate" },

  // Arranging your own machines' membership is yours at any role (T-340), so
  // that a reporter who owns an agent is not left asking an admin to run its
  // automation. It grants nothing new: a machine's role has to be one its
  // owner's covers (`roleCovers`), so a reader can only ever make a reader.
  //
  // Deliberately not `ownerOnly` on `member.set`. That flag means "your own
  // rows", and in this table your own row is your own membership — the one
  // thing SELF_MEMBERSHIP forbids touching. Two ids put the scope in the
  // name instead of overloading a word into its opposite.
  { id: "member.set_own_agent", minRole: "reader", enforce: "gate" },
  { id: "member.remove_own_agent", minRole: "reader", enforce: "gate" },

  // A link brings in whoever presses Join, so making one is `member.set` by
  // another way (T-674). Two entries because a list of them is a read, which
  // an admin's agent may make, while making and revoking is a person's alone:
  // `requireAuthScope` on those routes, a gate no role can lift.
  { id: "invite.list", minRole: "admin", enforce: "gate" },
  { id: "invite.manage", minRole: "admin", enforce: "gate" },

  // Denying an agent access is a reader's to do (T-280): the requirement is
  // that anyone who can see the project can turn its access links off, and a
  // denial grants nothing — an admin may still add that agent by hand.
  // Removal sits at the same role deliberately: putting it higher would let
  // one reader permanently lower the project's automation and leave nobody
  // below admin able to undo it.
  { id: "access_denial.list", minRole: "reader", enforce: "gate" },
  { id: "access_denial.set", minRole: "reader", enforce: "gate" },
  { id: "access_denial.remove", minRole: "reader", enforce: "gate" },

  {
    id: "issue.list",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "issue.count",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "issue.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  {
    id: "issue.mark_read",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "issue.mute",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "issue.create",
    minRole: "reporter",
    enforce: "gate",
    guest: "own",
  },
  // `PATCH issue` carries five fields behind one gate, so it takes two
  // entries: `issue.update` opens the endpoint, `issue.triage` is what the
  // three fields a reporter must not touch are checked against. Whoever may
  // triage may also retitle anyone's card — fixing a placeholder title is
  // part of triage — so the author gate lifts at `issue.triage`'s role
  // (T-650).
  {
    id: "issue.update",
    minRole: "reporter",
    enforce: "gate",
    ownerOnly: { until: "writer" },
    guest: "own",
  },
  { id: "issue.triage", minRole: "writer", enforce: "gate" },
  {
    id: "issue.trash",
    minRole: "reporter",
    enforce: "gate",
    ownerOnly: { until: "admin" },
    guest: "own",
  },
  // Admin at both ends (T-626). A move carries everyone's comments along, and
  // whether you may rewrite someone else's comment is judged by your role
  // where the card now is — so a writer able to move could take a card to a
  // project of their own, rewrite it there, and bring it home onto its old
  // number. Either end left at writer reopens that round trip.
  { id: "issue.move", minRole: "admin", enforce: "gate" },
  // Deliberately not shared with `issue.create`: this is the gate on the
  // destination project, so borrowing the create gate would let someone who
  // is merely a reporter in B drag other people's cards into B.
  { id: "issue.move_in", minRole: "admin", enforce: "gate" },
  // Declaring what a card waits for (T-377). At `issue.triage`'s level and
  // deliberately not `ownerOnly`: saying "this one waits for that one" is an
  // orchestrator's move over other people's cards, so a gate scoped to your
  // own rows would refuse exactly the caller it exists for. Judged on the
  // card the route names, and on the blocked card's project as well when
  // that is the far end (T-663) — a far blocker only has to be readable.
  { id: "issue.block", minRole: "writer", enforce: "gate" },

  {
    id: "comment.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  {
    id: "comment.create",
    minRole: "reporter",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "comment.modify",
    minRole: "reporter",
    enforce: "gate",
    ownerOnly: { until: "admin" },
    guest: "own",
  },
  { id: "comment.commands", minRole: "writer", enforce: "gate" },
  // Hiding settled discussion (T-281). Deliberately not `ownerOnly`: tidying
  // up a card means hiding other people's exploration, which is the whole
  // scenario — so `comment.modify`, a reporter's own-rows-only gate, could
  // not be borrowed for it.
  { id: "comment.hide", minRole: "writer", enforce: "gate" },

  {
    id: "question.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  { id: "question.answer", minRole: "writer", enforce: "gate" },
  // Withdrawing questions takes two entries, the way deleting an attachment
  // does: `question.withdraw` opens the endpoint to whoever asked, and
  // `question.withdraw_any` is what withdrawing someone else's is checked
  // against. A writer, like answering: settling other people's questions is
  // the same job.
  {
    id: "question.withdraw",
    minRole: "reporter",
    enforce: "gate",
    ownerOnly: { until: "writer" },
    guest: "own",
  },
  { id: "question.withdraw_any", minRole: "writer", enforce: "gate" },

  {
    id: "revision.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },

  {
    id: "attachment.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  // A screenshot is part of the bug report, not a separate privilege.
  {
    id: "attachment.upload",
    minRole: "reporter",
    enforce: "gate",
    guest: "own",
  },
  // Deleting a file (T-567) takes two entries, the way `PATCH issue` does:
  // `attachment.delete` opens the endpoint to whoever uploaded the file, and
  // `attachment.delete_any` is what deleting someone else's is checked
  // against. A writer rather than an admin, because tidying other people's
  // files off a card is the same job `comment.hide` is a writer's for.
  {
    id: "attachment.delete",
    minRole: "reporter",
    enforce: "gate",
    ownerOnly: { until: "admin" },
    guest: "own",
  },
  { id: "attachment.delete_any", minRole: "writer", enforce: "gate" },

  {
    id: "spec.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  { id: "spec.push", minRole: "writer", enforce: "gate" },
  { id: "spec.withdraw", minRole: "writer", enforce: "gate" },
  { id: "spec.review", minRole: "writer", enforce: "gate" },
  { id: "spec.resolve", minRole: "writer", enforce: "gate" },

  // Machine-written state on a card (T-282). Two entries of their own rather
  // than borrowing `issue.read` / `issue.update`, because the whole point of
  // this catalog is that moving a `minRole` is itself the behaviour change —
  // raising the bar later should be one line here and nothing else.
  //
  // Reading is a reader's: "written by tools, hidden by default" means it is
  // absent from output unless asked for, not that it is confidential, and the
  // web page shows all of it to whoever can see the card. Writing is a
  // writer's: an orchestrator is usually exactly a writer, and `ownerOnly`
  // would be plainly wrong — other people's cards are what it writes to.
  {
    id: "metadata.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  { id: "metadata.write", minRole: "writer", enforce: "gate" },

  {
    id: "label.list",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  // Putting a label on a card has always been a writer's to do; keeping the
  // catalog it draws from at admin only meant asking someone else to type
  // the name first.
  // The whole project's counts, split off `label.list` so that a guest
  // reading its own card's labels is not also handed them (T-788).
  { id: "label.usage", minRole: "reader", enforce: "gate" },
  { id: "label.create", minRole: "writer", enforce: "gate" },
  { id: "label.update", minRole: "writer", enforce: "gate" },
  { id: "label.delete", minRole: "writer", enforce: "gate" },

  // A project's shared macros (T-1002). Managing them is a writer's, as the
  // labels are: whoever writes cards maintains the stock replies for them.
  { id: "macro.list", minRole: "reader", enforce: "gate" },
  { id: "macro.manage", minRole: "writer", enforce: "gate" },

  {
    id: "status.list",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  { id: "status.usage", minRole: "reader", enforce: "gate" },
  { id: "status.manage", minRole: "admin", enforce: "gate" },

  {
    id: "reference.read",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  { id: "reference.manage", minRole: "admin", enforce: "gate" },

  { id: "search.run", minRole: "reader", enforce: "gate" },

  {
    id: "timeline.read",
    minRole: "reader",
    enforce: "addressed",
    guest: "own",
  },
  // Split off `activity.read` for the same reason as `label.usage`: a
  // guest's activity is its own cards', insights summarise everyone's.
  { id: "insights.read", minRole: "reader", enforce: "gate" },
  {
    id: "activity.read",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
  {
    id: "inbox.read",
    minRole: "reader",
    enforce: "gate",
    guest: "own",
  },
] as const satisfies readonly Capability[];

export type CapabilityId = (typeof CAPABILITIES)[number]["id"];

const BY_ID = Object.fromEntries(
  CAPABILITIES.map((cap) => [cap.id, cap]),
) as Record<CapabilityId, Capability>;

export function capabilityOf(id: CapabilityId): Capability {
  return BY_ID[id];
}

export function minRoleOf(id: CapabilityId): MemberRole {
  const role = BY_ID[id].minRole;
  if (roleRankOf(role) === undefined) {
    throw new TypeError(`Unknown minimum role for capability "${id}": ${role}`);
  }
  return role;
}

/**
 * Whether `role` sees a project only through the cards it authored (T-788).
 * The server branches on this, never on the role's name, so that a second
 * such role would be one line here.
 */
export function cardScoped(role: string | null): boolean {
  return role === "guest";
}

/** Whether `role` holds `id` only over the rows it authored. */
export function ownOnly(role: string | null, id: CapabilityId): boolean {
  if (cardScoped(role)) return can(role, id);
  const scope = capabilityOf(id).ownerOnly;
  if (scope === undefined || !can(role, id)) return false;
  const until = roleRankOf(scope.until);
  if (until === undefined) {
    throw new TypeError(`Unknown owner scope for capability "${id}"`);
  }
  // `can` just vouched for the role, so its rank exists.
  return (roleRankOf(role as string) as number) < until;
}

/** Null is a non-member, who holds nothing — not even the reader floor. */
export function can(role: string | null, id: CapabilityId): boolean {
  if (role === null) return false;
  const rank = roleRankOf(role);
  const min = minRoleOf(id);
  if (cardScoped(role)) return capabilityOf(id).guest === "own";
  return rank !== undefined && rank >= ROLE_RANK[min];
}

/**
 * Whether `role` holds `id` over one row, `own` saying whether its holder
 * authored that row. What a page asks before it draws a control on a row
 * (T-1090): `can` alone says yes to a reporter over everybody's cards, and
 * authorship alone says yes to an author since made a reader.
 */
export function canOver(
  role: string | null,
  id: CapabilityId,
  own: boolean,
): boolean {
  return can(role, id) && (own || !ownOnly(role, id));
}

/**
 * Whether `holder` allows everything `role` allows, over at least the same
 * rows. This is the ceiling on a machine: its role has to be one its owner's
 * covers (T-1043).
 *
 * Read off the catalog, so a capability given to guest alone moves the
 * ceiling with it. A role this version does not know covers nothing and is
 * covered by nothing.
 */
export function roleCovers(holder: string, role: string): boolean {
  if (roleRankOf(holder) === undefined || roleRankOf(role) === undefined) {
    return false;
  }
  return CAPABILITIES.every(
    ({ id }) =>
      !can(role, id) ||
      (can(holder, id) && (ownOnly(role, id) || !ownOnly(holder, id))),
  );
}
