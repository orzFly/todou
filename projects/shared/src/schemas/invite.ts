import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";
import { ProjectSlug } from "./project.ts";
import { UserRef } from "./user.ts";

/**
 * The roles an invite link can give (T-674), in the order of `MEMBER_ROLES`.
 * Listed rather than filtered out of it: whether a link may hand out a role
 * added later is decided here, and a test fails until it is.
 */
export const INVITE_ROLES = ["writer", "reporter", "reader", "guest"] as const;
export const InviteRole = lazySchema(() => z.enum(INVITE_ROLES));
export type InviteRole = z.infer<typeof InviteRole>;

/** How long a link may live; there is no link without an end. */
export const INVITE_EXPIRY_DAYS = [1, 7, 30] as const;
export type InviteExpiryDays = (typeof INVITE_EXPIRY_DAYS)[number];

/**
 * The token of a link, always in a body. An address is what a proxy logs, and
 * the page's own already holds it once.
 */
export const InviteTokenInput = lazySchema(() =>
  z.object({ token: z.string().min(1).max(100) }),
);
export type InviteTokenInput = z.infer<typeof InviteTokenInput>;

/**
 * All that a link says of itself to somebody who has not joined by it, signed
 * in or not. The words of an account and a project, and no address of either.
 */
export const InvitePreview = lazySchema(() =>
  z.object({
    project_name: z.string(),
    invited_by: z.string().describe("Display name of who made the link"),
    role: InviteRole,
  }),
);
export type InvitePreview = z.infer<typeof InvitePreview>;

/** What a link is to the account that opened it: exactly one of the two. */
export const InviteOpened = lazySchema(() =>
  z.object({
    invite: InvitePreview.nullable(),
    member: z
      .object({ slug: ProjectSlug, name: z.string() })
      .nullable()
      .describe(
        "The project, where the caller is a member of it already, whether or not the link still works",
      ),
  }),
);
export type InviteOpened = z.infer<typeof InviteOpened>;

export const InviteJoined = lazySchema(() => z.object({ slug: ProjectSlug }));
export type InviteJoined = z.infer<typeof InviteJoined>;

/** A link that works, as the project's admins see it. */
export const Invite = lazySchema(() =>
  z.object({
    id: Id,
    prefix: z.string().describe("The first six characters of the token"),
    role: InviteRole,
    single_use: z.boolean(),
    joined: z
      .number()
      .int()
      .nonnegative()
      .describe("How many accounts joined by it"),
    created_by: UserRef,
    created_at: Timestamp,
    expires_at: Timestamp,
  }),
);
export type Invite = z.infer<typeof Invite>;

export const InviteCreateInput = lazySchema(() =>
  z.object({
    role: InviteRole,
    single_use: z.boolean(),
    expires_in_days: z.literal(INVITE_EXPIRY_DAYS),
  }),
);
export type InviteCreateInput = z.infer<typeof InviteCreateInput>;

/** Returned once, at creation: the only time the token exists outside a link. */
export const InviteCreated = lazySchema(() =>
  Invite.extend({ token: z.string() }),
);
export type InviteCreated = z.infer<typeof InviteCreated>;
