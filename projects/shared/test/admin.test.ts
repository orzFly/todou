import { describe, expect, it } from "vitest";
import { AdminUser, IdentityBindInput, Project } from "../src/index.ts";

describe("IdentityBindInput", () => {
  it.each([1, 255])("accepts a subject of length %i", (length) => {
    expect(
      IdentityBindInput.safeParse({ subject: "s".repeat(length) }).success,
    ).toBe(true);
  });

  it.each([0, 256])("refuses a subject of length %i", (length) => {
    expect(
      IdentityBindInput.safeParse({ subject: "s".repeat(length) }).success,
    ).toBe(false);
  });

  it("keeps the subject exactly as sent, spaces included", () => {
    expect(IdentityBindInput.parse({ subject: " x " }).subject).toBe(" x ");
  });
});

describe("AdminUser", () => {
  const base = {
    email: null,
    is_instance_admin: false,
    created_at: "2026-12-03T00:00:00.000Z",
    avatar_url: null,
    disabled_at: null,
  };

  it("parses a person with two sign-ins", () => {
    const parsed = AdminUser.parse({
      ...base,
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      owner: null,
      email: "alice@example.com",
      is_instance_admin: true,
      identities: [
        {
          provider: "cloud",
          subject: "c-1",
          upstream_name: null,
          linked_at: "2026-12-03T00:00:00.000Z",
        },
        {
          provider: "oidc",
          subject: "o-1",
          upstream_name: "alice",
          linked_at: "2026-12-03T00:00:00.000Z",
        },
      ],
    });
    expect(parsed.identities.map((i) => i.provider)).toEqual(["cloud", "oidc"]);
  });

  it("parses an agent with no sign-ins", () => {
    const parsed = AdminUser.parse({
      ...base,
      id: 2,
      login: "bot-one",
      display_name: "Bot one",
      kind: "machine",
      owner: { id: 1, login: "alice" },
      disabled_at: "2026-12-03T01:00:00.000Z",
      identities: [],
    });
    expect(parsed.identities).toEqual([]);
  });
});

describe("Project.viewer_is_member", () => {
  it("is optional, for servers that predate it", () => {
    expect(
      Project.safeParse({
        id: 1,
        slug: "demo",
        name: "Demo",
        description: "",
        created_at: "2026-12-03T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});
