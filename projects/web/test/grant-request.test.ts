import {
  type Agent,
  type AgentMemberships,
  MEMBER_ROLES,
  type Member,
  type MemberRole,
  type PublicUser,
  type ReferenceDirectory,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  aRole,
  type GrantPlace,
  type GrantProject,
  type GrantSubject,
  grantStage,
  linkedSubject,
  parseGrantSearch,
  readReason,
  strangerRef,
} from "../src/lib/grant-request.ts";
import { resolveGrantTarget } from "../src/lib/grant-target.ts";

const SINCE = "2026-01-01T00:00:00.000Z";
const NOW = "2026-06-01T00:00:00.000Z";

const account = (
  id: number,
  login: string,
  kind: "human" | "machine",
  owner: { id: number; login: string } | null = null,
) => ({ id, login, display_name: login, kind, avatar_url: null, owner });

const agent = (id: number, login: string, more: Partial<Agent> = {}): Agent =>
  ({
    ...account(id, login, "machine", { id: 1, login: "alice" }),
    email: null,
    is_instance_admin: false,
    created_at: SINCE,
    disabled_at: null,
    ...more,
  }) as Agent;

const publicUser = (user: ReturnType<typeof account>): PublicUser => ({
  ...user,
  created_at: SINCE,
});

const project = (
  id: number,
  slug: string,
  viewer_role: MemberRole,
): GrantProject => ({ id, slug, name: slug, viewer_role });

const member = (
  user: ReturnType<typeof account>,
  role: MemberRole,
): Member => ({ user, role, created_at: SINCE });

const PROJECTS = [
  { id: 7, slug: "mine" },
  { id: 8, slug: "theirs" },
];

const DIRECTORY: ReferenceDirectory = {
  entries: [
    { prefix: "MI", slug: "mine", from: SINCE, to: null },
    { prefix: "TH", slug: "theirs", from: SINCE, to: null },
  ],
  contested: [],
  slug_entries: [
    { slug: "mine", canonical: "mine", from: SINCE, to: null },
    { slug: "theirs", canonical: "theirs", from: SINCE, to: null },
    // `mine` used to be called `old-mine`, so that spelling still points here.
    { slug: "old-mine", canonical: "mine", from: SINCE, to: null },
  ],
};

describe("resolveGrantTarget", () => {
  const ctx = { projects: PROJECTS, directory: DIRECTORY, at: NOW };

  it("takes every spelling of a readable project to its slug", () => {
    for (const [target, slug] of [
      ["mine", "mine"],
      // A retired slug still points at whoever holds it now.
      ["old-mine", "mine"],
      ["7", "mine"],
      ["MI-158", "mine"],
      ["mine/158", "mine"],
      ["theirs", "theirs"],
    ] as const) {
      expect([target, resolveGrantTarget(target, ctx)]).toEqual([
        target,
        { kind: "one", slug },
      ]);
    }
  });

  it("offers both when two readable projects hold one prefix", () => {
    const both: ReferenceDirectory = {
      ...DIRECTORY,
      entries: [
        { prefix: "M", slug: "mine", from: SINCE, to: null },
        { prefix: "M", slug: "theirs", from: SINCE, to: null },
      ],
    };
    expect(resolveGrantTarget("M-1", { ...ctx, directory: both })).toEqual({
      kind: "several",
      slugs: ["mine", "theirs"],
    });
  });

  it("says nothing about a project outside the viewer's reach", () => {
    // The same answer as a name nobody holds — which is the whole point.
    for (const target of ["hidden", "HID-1", "hidden/1", "99", ""]) {
      expect([target, resolveGrantTarget(target, ctx)]).toEqual([
        target,
        { kind: "none" },
      ]);
    }
  });

  it("resolves nothing at all without a directory", () => {
    // A live slug still answers: it comes from the project list, not the
    // cross-project grammar, which stays shut exactly as it does elsewhere.
    const shut = { ...ctx, directory: null };
    expect(resolveGrantTarget("mine", shut)).toEqual({
      kind: "one",
      slug: "mine",
    });
    expect(resolveGrantTarget("MI-1", shut)).toEqual({ kind: "none" });
    expect(resolveGrantTarget("old-mine", shut)).toEqual({ kind: "none" });
  });
});

describe("parseGrantSearch", () => {
  it("puts the router's coerced values back to strings", () => {
    // `?target=41` arrives as a number and `?target=true` as a boolean.
    expect(parseGrantSearch({ target: 41 }).targets).toEqual(["41"]);
    expect(parseGrantSearch({ target: true }).targets).toEqual(["true"]);
  });

  it("takes several targets, deduped, and ignores a broken uid", () => {
    expect(
      parseGrantSearch({ target: ["a", "b", "a"], login: "bot", uid: "x" }),
    ).toEqual({ targets: ["a", "b"], login: "bot" });
    expect(parseGrantSearch({ target: "a", uid: 41 }).uid).toBe(41);
  });

  it("takes a role it knows, and drops any other word", () => {
    expect(parseGrantSearch({ role: "writer" }).role).toBe("writer");
    for (const role of ["owner", "WRITER", "", 3, ["writer"], undefined]) {
      expect(parseGrantSearch({ role })).toEqual({ targets: [] });
    }
  });
});

describe("readReason", () => {
  it("reads the fragment, and nothing when there is none", () => {
    expect(readReason("#reason=needs%20the%20board")).toBe("needs the board");
    expect(readReason("")).toBeNull();
    expect(readReason("#reason=%20%20")).toBeNull();
  });
});

describe("whom a link is about", () => {
  const agents = [agent(5, "bot"), agent(6, "off", { disabled_at: SINCE })];
  const linked = (
    search: { uid?: number; login?: string },
    stranger?: PublicUser,
  ) => linkedSubject({ targets: [], ...search }, agents, stranger);

  it("goes by the id, and shows that account whatever login the link says", () => {
    expect(linked({ uid: 5, login: "somebody-trusted" })).toMatchObject({
      kind: "mine",
      user: { id: 5, login: "bot" },
    });
    // The login of one of mine does not make another account mine.
    expect(linked({ uid: 45, login: "bot" })).toEqual({
      kind: "unseen",
      login: "bot",
    });
  });

  it("goes by the login where there is no id, and by nothing where there is neither", () => {
    expect(linked({ login: "bot" })).toMatchObject({ kind: "mine" });
    expect(linked({})).toBeNull();
  });

  it("asks the server about anybody who is not an agent of mine", () => {
    const ref = (search: { uid?: number; login?: string }) =>
      strangerRef({ targets: [], ...search }, agents);
    expect(ref({ uid: 5 })).toBeNull();
    expect(ref({ uid: 45, login: "bot" })).toBe("45");
    expect(ref({ login: "keeper" })).toBe("keeper");
    // That would be read as an id, and find somebody else.
    expect(ref({ login: "45" })).toBeNull();
    expect(ref({})).toBeNull();
  });

  it("tells an agent of somebody else's, a person and one that is off apart", () => {
    const bob = { id: 2, login: "bob" };
    expect(
      linked({ uid: 9 }, publicUser(account(9, "helper", "machine", bob))),
    ).toMatchObject({ kind: "theirs", owner: bob });
    expect(
      linked({ uid: 2 }, publicUser(account(2, "bob", "human"))),
    ).toMatchObject({ kind: "person" });
    expect(linked({ uid: 6 })).toMatchObject({ kind: "deactivated" });
  });
});

describe("what the card says", () => {
  const bot = account(5, "bot", "machine", { id: 1, login: "alice" });
  const helper = account(9, "helper", "machine", { id: 2, login: "bob" });
  const bob = account(2, "bob", "human");
  const mine: GrantSubject = { kind: "mine", user: bot };
  const theirs: GrantSubject = {
    kind: "theirs",
    user: helper,
    owner: { id: 2, login: "bob" },
  };
  const at = (role: MemberRole): GrantPlace => ({
    kind: "project",
    project: project(7, "mine", role),
  });
  /** I am `my` there, and my agent `held`. */
  const memberships = (
    my: MemberRole | undefined,
    held?: MemberRole,
  ): AgentMemberships => ({
    memberships:
      held === undefined
        ? []
        : [
            {
              agent_id: 5,
              project: { id: 7, slug: "mine", name: "mine" },
              role: held,
              created_at: SINCE,
            },
          ],
    manageable_projects: [{ id: 7, slug: "mine", name: "mine", my_role: my }],
  });
  const stage = (over: Partial<Parameters<typeof grantStage>[0]>) =>
    grantStage({
      subject: mine,
      place: at("admin"),
      instanceAdmin: false,
      memberships: memberships("admin"),
      members: undefined,
      declined: false,
      asked: null,
      ...over,
    });

  it("lets an owner add their own agent at any role from reader up, and no higher than their own", () => {
    for (const [my, offered] of [
      ["admin", "writer"],
      ["writer", "writer"],
      ["reporter", "reporter"],
      ["reader", "reader"],
    ] as const) {
      expect([
        my,
        stage({ place: at(my), memberships: memberships(my) }),
      ]).toEqual([
        my,
        { kind: "ready", held: null, ceiling: my, role: offered, asked: null },
      ]);
    }
    expect(
      stage({ place: at("guest"), memberships: memberships("guest") }).kind,
    ).toBe("refused");
    // A server from before the field: no known ceiling, nothing offered.
    expect(stage({ memberships: memberships(undefined) }).kind).toBe("refused");
  });

  it("never starts at the role a link asks for", () => {
    for (const asked of MEMBER_ROLES) {
      expect(stage({ asked })).toMatchObject({ role: "writer", asked });
      const reader = stage({
        asked,
        memberships: memberships("admin", "reader"),
      });
      if (asked === "reader") {
        expect(reader).toEqual({ kind: "granted", role: "reader" });
      } else {
        expect(reader).toMatchObject({ kind: "ready", role: "reader", asked });
      }
    }
  });

  it("starts at what the agent holds, and is done where that is enough", () => {
    expect(
      stage({ memberships: memberships("admin", "reporter") }),
    ).toMatchObject({ kind: "ready", held: "reporter", role: "reporter" });
    expect(
      stage({ memberships: memberships("admin", "writer"), asked: "reporter" }),
    ).toEqual({ kind: "granted", role: "writer" });
  });

  it("lets an admin place somebody else's agent, under its owner's role", () => {
    const members = [member(bob, "reporter")];
    expect(stage({ subject: theirs, members })).toMatchObject({
      kind: "ready",
      held: null,
      ceiling: "reporter",
      role: "reporter",
    });
    expect(
      stage({
        subject: theirs,
        members: [...members, member(helper, "reader")],
      }),
    ).toMatchObject({ held: "reader", role: "reader" });
    expect(stage({ subject: theirs, members: [] })).toEqual({
      kind: "ownerless",
      owner: "bob",
    });
    expect(stage({ subject: theirs }).kind).toBe("loading");
  });

  it("names whom to ask where somebody else's agent is not mine to place", () => {
    const members = [member(bob, "admin"), member(helper, "reader")];
    for (const my of ["writer", "reporter", "reader"] as const) {
      expect(stage({ subject: theirs, place: at(my), members })).toEqual({
        kind: "refused",
        admins: [bob],
      });
    }
  });

  it("says one thing of a project that is hidden and one that does not exist", () => {
    // A subject of any kind, since the answer must not depend on anything.
    for (const subject of [mine, theirs, null]) {
      expect(
        stage({ subject, place: { kind: "unread", raw: "hidden" } }),
      ).toEqual({ kind: "unread", raw: "hidden" });
    }
  });

  it("waits until both sides are chosen", () => {
    for (const over of [
      { subject: null },
      { place: null },
      { subject: null, place: null },
      { subject: theirs, place: null },
    ]) {
      expect(stage(over)).toEqual({ kind: "choose" });
    }
  });

  it("offers nothing on a person, an agent out of sight, or one that is off", () => {
    expect(stage({ subject: { kind: "person", user: bob } }).kind).toBe(
      "person",
    );
    expect(stage({ subject: { kind: "unseen", login: "x" } }).kind).toBe(
      "unseen",
    );
    expect(stage({ subject: { kind: "deactivated", user: bot } }).kind).toBe(
      "deactivated",
    );
  });

  it("says a request was declined, unless the agent is in the project all the same", () => {
    for (const subject of [mine, { kind: "unseen", login: "x" }] as const) {
      expect(stage({ subject, declined: true }).kind).toBe("declined");
    }
    expect(
      stage({ declined: true, memberships: memberships("admin", "reader") })
        .kind,
    ).toBe("ready");
  });
});

describe("aRole", () => {
  it("has the article each role takes", () => {
    expect(MEMBER_ROLES.map(aRole).sort()).toEqual([
      "a guest",
      "a reader",
      "a reporter",
      "a writer",
      "an admin",
    ]);
  });
});
