import { describe, expect, it } from "vitest";
import { ProjectCreationSettings, UserProjectLimit } from "../src/index.ts";

describe("ProjectCreationSettings", () => {
  it.each([
    { who: "everyone", per_user_limit: null },
    { who: "everyone", per_user_limit: 1 },
    { who: "everyone", per_user_limit: 1000 },
    { who: "admins", per_user_limit: null },
  ])("accepts %o", (value) => {
    expect(ProjectCreationSettings.safeParse(value).success).toBe(true);
  });

  it("refuses a limit beside admins only, on per_user_limit", () => {
    const result = ProjectCreationSettings.safeParse({
      who: "admins",
      per_user_limit: 3,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      ["per_user_limit"],
    ]);
  });

  it.each([0, 1001, 2.5])("refuses a limit of %s", (limit) => {
    expect(
      ProjectCreationSettings.safeParse({
        who: "everyone",
        per_user_limit: limit,
      }).success,
    ).toBe(false);
  });
});

describe("UserProjectLimit", () => {
  it.each([
    { override: null },
    { override: { limit: null } },
    { override: { limit: 1 } },
    { override: { limit: 1000 } },
  ])("accepts %o", (value) => {
    expect(UserProjectLimit.safeParse(value).success).toBe(true);
  });

  it.each([0, 1001, 2.5])("refuses a limit of %s", (limit) => {
    expect(UserProjectLimit.safeParse({ override: { limit } }).success).toBe(
      false,
    );
  });

  it("refuses a body without override", () => {
    expect(UserProjectLimit.safeParse({}).success).toBe(false);
  });
});
