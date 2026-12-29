import { describe, expect, it } from "vitest";
import {
  INVITE_ROLES,
  InviteCreateInput,
  InviteTokenInput,
} from "../src/schemas/invite.ts";
import { MEMBER_ROLES } from "../src/schemas/project.ts";

describe("invite links (T-674)", () => {
  it("can give every role below admin, in the order pickers show them", () => {
    // A role added to MEMBER_ROLES fails here: whether a link may hand it out
    // is a promise in docs/threat-model.md, so somebody has to decide it.
    expect(INVITE_ROLES).toEqual(MEMBER_ROLES.filter((r) => r !== "admin"));
  });

  it("takes 1, 7 or 30 days, and all three choices are made by the caller", () => {
    const input = { role: "reporter", single_use: true, expires_in_days: 7 };
    for (const days of [1, 7, 30]) {
      expect(
        InviteCreateInput.safeParse({ ...input, expires_in_days: days })
          .success,
        `${days}`,
      ).toBe(true);
    }
    for (const days of [0, 2, 31, 365, -1, "7", null]) {
      expect(
        InviteCreateInput.safeParse({ ...input, expires_in_days: days })
          .success,
        `${days}`,
      ).toBe(false);
    }
    for (const key of Object.keys(input)) {
      const { [key]: _, ...rest } = input as Record<string, unknown>;
      expect(InviteCreateInput.safeParse(rest).success, key).toBe(false);
    }
    expect(
      InviteCreateInput.safeParse({ ...input, role: "admin" }).success,
    ).toBe(false);
  });

  it("reads a token of any shape up to 100 characters", () => {
    expect(InviteTokenInput.safeParse({ token: "x" }).success).toBe(true);
    expect(InviteTokenInput.safeParse({ token: "x".repeat(100) }).success).toBe(
      true,
    );
    expect(InviteTokenInput.safeParse({ token: "" }).success).toBe(false);
    expect(InviteTokenInput.safeParse({ token: "x".repeat(101) }).success).toBe(
      false,
    );
  });
});
