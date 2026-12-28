import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Identity } from "./auth.ts";
import { Timestamp } from "./common.ts";
import { ProjectBrief } from "./project.ts";
import { MeUpdateInput, User, UserRef } from "./user.ts";

/** An account as Administration → Users sees it (T-909). */
export const AdminUser = lazySchema(() =>
  User.extend({
    disabled_at: Timestamp.nullable().describe(
      "When the account itself was deactivated. An agent whose owner is deactivated cannot sign in either, but carries null here: read the owner's row",
    ),
    identities: z
      .array(Identity)
      .describe(
        "Every sign-in the account holds, by provider; empty for agents",
      ),
  }),
);
export type AdminUser = z.infer<typeof AdminUser>;

export const AdminUserUpdateInput = MeUpdateInput;
export type AdminUserUpdateInput = z.infer<typeof AdminUserUpdateInput>;

export const InstanceAdminInput = lazySchema(() =>
  z.object({ instance_admin: z.boolean() }),
);
export type InstanceAdminInput = z.infer<typeof InstanceAdminInput>;

export const IdentityBindInput = lazySchema(() =>
  z.object({
    subject: z
      .string()
      .min(1)
      .max(255)
      .describe("Compared exactly, like an oidc sub; not trimmed"),
  }),
);
export type IdentityBindInput = z.infer<typeof IdentityBindInput>;

export const AdminProject = lazySchema(() =>
  ProjectBrief.extend({
    created_at: Timestamp,
    created_by: UserRef.nullable().describe(
      "Whom the project counts against (T-660); null when nobody",
    ),
    member_count: z
      .number()
      .int()
      .describe("Membership rows, people and agents alike"),
  }),
);
export type AdminProject = z.infer<typeof AdminProject>;
