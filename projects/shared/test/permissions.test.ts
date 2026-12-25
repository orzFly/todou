import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  type CapabilityId,
  can,
  canOver,
  capabilityOf,
  cardScoped,
  minRoleOf,
  ownOnly,
  ROLE_RANK,
  roleCovers,
  roleRankOf,
} from "../src/permissions.ts";
import { MEMBER_ROLES, type MemberRole } from "../src/schemas/project.ts";

describe("ROLE_RANK", () => {
  it("covers every value of the MemberRole enum", () => {
    expect(Object.keys(ROLE_RANK).sort()).toEqual([...MEMBER_ROLES].sort());
  });

  it("is strictly increasing along the enum read backwards", () => {
    // `MEMBER_ROLES` is descending authority, so reversing it must
    // produce ascending ranks with no ties — a tie would make two roles
    // silently interchangeable at every gate.
    const ascending = [...MEMBER_ROLES].reverse();
    const ranks = ascending.map((role) => ROLE_RANK[role]);
    for (let i = 1; i < ranks.length; i++) {
      expect(ranks[i]).toBeGreaterThan(ranks[i - 1]);
    }
  });

  it("places reporter between reader and writer", () => {
    expect(ROLE_RANK.reader).toBeLessThan(ROLE_RANK.reporter);
    expect(ROLE_RANK.reporter).toBeLessThan(ROLE_RANK.writer);
  });

  it("does not assign future or inherited names a comparable rank", () => {
    for (const role of [
      "future-role",
      "constructor",
      "__proto__",
      "toString",
    ]) {
      expect(roleRankOf(role)).toBeUndefined();
    }
    for (const role of MEMBER_ROLES) {
      expect(roleRankOf(role)).toBe(ROLE_RANK[role]);
    }
  });

  it("does not hide missing required role data as an unknown role", () => {
    for (const role of [undefined, null, "", 0]) {
      expect(() => roleRankOf(role as string)).toThrow(TypeError);
    }
  });
});

describe("CAPABILITIES", () => {
  it("has no duplicate ids", () => {
    const ids = CAPABILITIES.map((cap) => cap.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names a real role in every minRole", () => {
    for (const cap of CAPABILITIES) {
      expect(MEMBER_ROLES).toContain(cap.minRole);
    }
  });
});

describe("ownOnly", () => {
  it("lifts the author gate on title and body exactly where triage begins", () => {
    // `assertMayEditFields` lets anyone who may triage through before it
    // looks at the author, so the table must not say otherwise (T-650).
    for (const role of MEMBER_ROLES) {
      expect(ownOnly(role, "issue.update"), role).toBe(
        can(role, "issue.update") && !can(role, "issue.triage"),
      );
    }
  });

  it("lifts the asker gate on withdrawing exactly where withdrawing anyone's begins", () => {
    for (const role of MEMBER_ROLES) {
      expect(ownOnly(role, "question.withdraw"), role).toBe(
        can(role, "question.withdraw") && !can(role, "question.withdraw_any"),
      );
    }
  });

  it("keeps everyone short of an admin to their own trash", () => {
    expect(ownOnly("reporter", "issue.trash")).toBe(true);
    expect(ownOnly("writer", "issue.trash")).toBe(true);
    expect(ownOnly("admin", "issue.trash")).toBe(false);
  });

  it("is never true where the role is not granted at all", () => {
    for (const cap of CAPABILITIES) {
      for (const role of MEMBER_ROLES) {
        if (!can(role, cap.id)) expect(ownOnly(role, cap.id)).toBe(false);
      }
    }
  });
});

describe("canOver", () => {
  it("is the capability over one's own row, and less than it over another's", () => {
    for (const cap of CAPABILITIES) {
      for (const role of [...MEMBER_ROLES, null]) {
        const at = `${role} ${cap.id}`;
        expect(canOver(role, cap.id, true), at).toBe(can(role, cap.id));
        expect(canOver(role, cap.id, false), at).toBe(
          can(role, cap.id) && !ownOnly(role, cap.id),
        );
      }
    }
  });

  it("leaves an author made a reader nothing to do to their own cards", () => {
    for (const id of ["issue.update", "issue.trash", "comment.modify"] as const)
      expect(canOver("reader", id, true), id).toBe(false);
  });

  it("gives a guest and a reporter their own cards alone", () => {
    for (const role of ["guest", "reporter"]) {
      expect(canOver(role, "issue.update", true), role).toBe(true);
      expect(canOver(role, "issue.update", false), role).toBe(false);
      expect(canOver(role, "issue.triage", true), role).toBe(false);
    }
    expect(canOver("writer", "issue.update", false)).toBe(true);
    expect(canOver("writer", "issue.trash", false)).toBe(false);
    expect(canOver("admin", "issue.trash", false)).toBe(true);
  });
});

describe("spec.withdraw", () => {
  it("is a writer gate independent of ownership", () => {
    expect(capabilityOf("spec.withdraw")).toEqual({
      id: "spec.withdraw",
      minRole: "writer",
      enforce: "gate",
    });
    expect(can(null, "spec.withdraw")).toBe(false);
    expect(can("reader", "spec.withdraw")).toBe(false);
    expect(can("reporter", "spec.withdraw")).toBe(false);
    expect(can("writer", "spec.withdraw")).toBe(true);
    expect(can("admin", "spec.withdraw")).toBe(true);
  });
});

describe("can", () => {
  it("refuses an unknown existing role every capability", () => {
    for (const role of [
      "future-role",
      "constructor",
      "__proto__",
      "toString",
    ]) {
      for (const cap of CAPABILITIES) {
        expect(can(role, cap.id)).toBe(false);
      }
    }
  });

  it("does not hide a missing required role or capability", () => {
    expect(() => can(undefined as unknown as string, "project.read")).toThrow(
      TypeError,
    );
    expect(() =>
      can("future-role", undefined as unknown as CapabilityId),
    ).toThrow(TypeError);
  });

  it("rejects an invalid local minimum instead of making it the lowest role", () => {
    const capability = capabilityOf("project.read");
    const original = capability.minRole;
    try {
      for (const invalid of ["future-role", "constructor", undefined]) {
        capability.minRole = invalid as MemberRole;
        expect(() => minRoleOf(capability.id as CapabilityId)).toThrow(
          TypeError,
        );
        for (const role of ["reader", "admin", "future-role"]) {
          expect(() => can(role, "project.read")).toThrow(TypeError);
        }
      }
    } finally {
      capability.minRole = original;
    }
  });

  it("refuses a non-member everything", () => {
    for (const cap of CAPABILITIES) {
      expect(can(null, cap.id)).toBe(false);
    }
  });

  it("grants an admin everything", () => {
    for (const cap of CAPABILITIES) {
      expect(can("admin", cap.id)).toBe(true);
    }
  });

  it("keeps a reader out of opening issues and commenting", () => {
    expect(can("reader", "issue.create")).toBe(false);
    expect(can("reader", "comment.create")).toBe(false);
  });

  it("lets a reporter report and maintain what it posted", () => {
    expect(can("reporter", "issue.create")).toBe(true);
    expect(can("reporter", "comment.create")).toBe(true);
    expect(can("reporter", "comment.modify")).toBe(true);
    expect(can("reporter", "issue.update")).toBe(true);
    expect(can("reporter", "issue.trash")).toBe(true);
    expect(can("reporter", "attachment.upload")).toBe(true);
  });

  it("keeps triage, specs and moves above the reporter", () => {
    expect(can("reporter", "issue.triage")).toBe(false);
    expect(can("reporter", "issue.move")).toBe(false);
    expect(can("reporter", "issue.move_in")).toBe(false);
    expect(can("reporter", "comment.commands")).toBe(false);
    expect(can("reporter", "question.answer")).toBe(false);
    expect(can("reporter", "spec.push")).toBe(false);
    expect(can("reporter", "label.create")).toBe(false);
  });

  it("shows a project's shared macros to its readers and lets writers keep them (T-1002)", () => {
    expect(can("reader", "macro.list")).toBe(true);
    expect(can("reader", "macro.manage")).toBe(false);
    expect(can("reporter", "macro.manage")).toBe(false);
    expect(can("writer", "macro.manage")).toBe(true);
    expect(can("guest", "macro.list")).toBe(false);
  });

  it("gives a writer the label catalog but not the project", () => {
    expect(can("writer", "label.create")).toBe(true);
    expect(can("writer", "label.update")).toBe(true);
    expect(can("writer", "label.delete")).toBe(true);
    expect(can("writer", "macro.manage")).toBe(true);

    // Either end at writer lets a card be rewritten abroad and brought
    // home (T-626).
    expect(can("writer", "issue.move")).toBe(false);
    expect(can("writer", "issue.move_in")).toBe(false);
    expect(can("writer", "project.update")).toBe(false);
    expect(can("writer", "member.set")).toBe(false);
    expect(can("writer", "status.manage")).toBe(false);
  });

  it("agrees with minRoleOf at the boundary of every capability", () => {
    for (const cap of CAPABILITIES) {
      const id: CapabilityId = cap.id;
      const min = minRoleOf(id);
      expect(can(min, id)).toBe(true);
      // `guest` is let in by its own field, not the rank (T-788); the
      // "guest" describe below holds it to that.
      for (const role of MEMBER_ROLES.filter((r) => !cardScoped(r))) {
        expect(can(role, id)).toBe(ROLE_RANK[role] >= ROLE_RANK[min]);
      }
    }
  });
});

describe("roleCovers", () => {
  it("covers guest from reporter up, and every other role by rank", () => {
    const covered = Object.fromEntries(
      MEMBER_ROLES.map((holder) => [
        holder,
        MEMBER_ROLES.filter((role) => roleCovers(holder, role)),
      ]),
    );
    expect(covered).toEqual({
      admin: ["admin", "writer", "reporter", "reader", "guest"],
      writer: ["writer", "reporter", "reader", "guest"],
      reporter: ["reporter", "reader", "guest"],
      reader: ["reader"],
      guest: ["guest"],
    });
  });

  it("leaves nothing a covered role reaches that its holder does not", () => {
    for (const holder of MEMBER_ROLES) {
      for (const role of MEMBER_ROLES) {
        const beyond = CAPABILITIES.filter(
          ({ id }) =>
            can(role, id) &&
            (!can(holder, id) || (ownOnly(holder, id) && !ownOnly(role, id))),
        );
        expect(roleCovers(holder, role), `${holder} over ${role}`).toBe(
          beyond.length === 0,
        );
      }
    }
  });

  it("neither covers nor is covered by a role it does not know", () => {
    for (const unknown of ["future-role", "constructor", "__proto__"]) {
      for (const role of MEMBER_ROLES) {
        expect(roleCovers(role, unknown)).toBe(false);
        expect(roleCovers(unknown, role)).toBe(false);
      }
      expect(roleCovers(unknown, unknown)).toBe(false);
    }
  });
});

describe("guest", () => {
  const OWN: readonly CapabilityId[] = CAPABILITIES.filter(
    (cap) => (cap as { guest?: "own" }).guest === "own",
  ).map((cap) => cap.id);

  it("ranks below reader and is the only card-scoped role", () => {
    expect(ROLE_RANK.guest).toBeLessThan(ROLE_RANK.reader);
    expect(roleRankOf("guest")).toBe(ROLE_RANK.guest);
    expect(cardScoped(null)).toBe(false);
    for (const role of MEMBER_ROLES) {
      expect(cardScoped(role), role).toBe(role === "guest");
    }
  });

  it("holds exactly the entries marked own, and each only over its own cards", () => {
    for (const cap of CAPABILITIES) {
      const held = OWN.includes(cap.id);
      expect(can("guest", cap.id), cap.id).toBe(held);
      expect(ownOnly("guest", cap.id), cap.id).toBe(held);
    }
  });

  it("opens issues and comments, but never searches, lists members or reads usage", () => {
    expect(can("guest", "issue.create")).toBe(true);
    expect(can("guest", "comment.create")).toBe(true);
    for (const id of [
      "search.run",
      "member.list",
      "issue.triage",
      "label.usage",
      "status.usage",
      "insights.read",
    ] as const) {
      expect(can("guest", id), id).toBe(false);
    }
  });

  it("leaves the usage and insights splits at reader for everyone else", () => {
    for (const id of [
      "label.usage",
      "status.usage",
      "insights.read",
    ] as const) {
      expect(minRoleOf(id)).toBe("reader");
      expect(capabilityOf(id).enforce).toBe("gate");
    }
  });
});
