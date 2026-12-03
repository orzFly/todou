import { z } from "zod";

export const PROJECT_CREATION_LIMIT_MAX = 1000;

const ProjectLimit = z.number().int().min(1).max(PROJECT_CREATION_LIMIT_MAX);

/**
 * Who may create projects, deployment-wide (T-660). No stored row reads as
 * `{ who: "everyone", per_user_limit: null }`, which is how every deployment
 * behaved before the setting existed.
 */
export const ProjectCreationSettings = z
  .object({
    who: z.enum(["everyone", "admins"]),
    per_user_limit: ProjectLimit.nullable(),
  })
  // Instance admins are never limited, so a number beside `admins` would be
  // stored without meaning anything, and the next reader would have to guess.
  .refine((s) => s.who === "everyone" || s.per_user_limit === null, {
    path: ["per_user_limit"],
    error: "instance admins are not limited; leave per_user_limit null",
  });
export type ProjectCreationSettings = z.infer<typeof ProjectCreationSettings>;

/**
 * One account's own limit. Three states, hence the nesting: no override at
 * all, an override of M, and an override of "no limit".
 */
export const UserProjectLimit = z.object({
  override: z
    .object({
      limit: ProjectLimit.nullable().describe(
        "This account's limit; null = no limit",
      ),
    })
    .nullable()
    .describe("null = follows the deployment-wide setting"),
});
export type UserProjectLimit = z.infer<typeof UserProjectLimit>;

export const ProjectCreationRefusal = z.enum(["admins_only", "limit_reached"]);
export type ProjectCreationRefusal = z.infer<typeof ProjectCreationRefusal>;

export const MyProjectCreation = z.object({
  allowed: z.boolean(),
  reason: ProjectCreationRefusal.nullable().describe(
    "Why allowed is false; null when it is true",
  ),
  limit: z
    .number()
    .int()
    .nullable()
    .describe(
      "The limit that applies to you, your own override if you have one; null = none",
    ),
  used: z
    .number()
    .int()
    .nullable()
    .describe(
      "Projects counted against you and your agents; null when no limit applies",
    ),
});
export type MyProjectCreation = z.infer<typeof MyProjectCreation>;
