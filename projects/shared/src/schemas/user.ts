import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";

export const UserKind = lazySchema(() => z.enum(["human", "machine"]));
export type UserKind = z.infer<typeof UserKind>;

// "me" is the CLI's self-reference in --assignee; "ghost" stands in for
// deleted accounts in historical data. Neither may become a real login.
export const RESERVED_LOGINS = new Set(["me", "ghost"]);

export const Login = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits, and dashes")
    .refine((v) => !RESERVED_LOGINS.has(v), "this login is reserved"),
);

/**
 * The login an account may be created as or renamed to. Narrower than what
 * routes read: an all-digit login would make `/users/123` mean two things at
 * once, and the id-anchored link form rests on it meaning one (the same
 * trade `ProjectSlugInput` makes).
 */
export const LoginInput = lazySchema(() =>
  Login.refine((v) => !/^\d+$/.test(v), {
    error: "lowercase letters, digits, and dashes; not all digits",
  }),
);

/** Compact user reference embedded in issues, comments, events, chips. */
export const UserRef = lazySchema(() =>
  z.object({
    id: Id,
    login: z.string(),
    display_name: z.string(),
    kind: UserKind,
    avatar_url: z
      .string()
      .nullable()
      .describe("Versioned avatar URL; null = render the initials fallback"),
    owner: z
      .object({ id: Id, login: z.string() })
      .nullable()
      .describe("Owning human for machine users"),
    guest: z
      .literal(true)
      .optional()
      .describe(
        "Present when the reference is read inside a project where this account is a guest",
      ),
    hidden: z
      .literal(true)
      .optional()
      .describe(
        "Present when the reader may not be told who this is; every other field is then a placeholder",
      ),
  }),
);
export type UserRef = z.infer<typeof UserRef>;

export const User = lazySchema(() =>
  UserRef.extend({
    email: z.email().nullable(),
    is_instance_admin: z.boolean(),
    created_at: Timestamp,
  }),
);
export type User = z.infer<typeof User>;

export const Me = User;
export type Me = z.infer<typeof Me>;

/**
 * Another account's public identity (GET /api/users/{ref}): what a mention
 * chip or a user page may show. Deliberately narrower than `User` — `email`
 * and `is_instance_admin` belong to `/api/me` and the admin surfaces only.
 */
export const PublicUser = lazySchema(() =>
  UserRef.extend({
    created_at: Timestamp,
    /**
     * How many projects `GET /users/{ref}/projects` lists for this caller, so
     * that a page keeps the room they take before it has read them (T-1093).
     * Optional so an older server's response still parses.
     */
    project_count: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Projects this account is a member of, among those the caller can read",
      ),
  }),
);
export type PublicUser = z.infer<typeof PublicUser>;

/**
 * Self-service profile edit. Machine users may rename their display name
 * but not their login — that stays with the owner (see AgentUpdateInput).
 */
export const MeUpdateInput = lazySchema(() =>
  z.object({
    display_name: z.string().trim().min(1).max(200).optional(),
    login: LoginInput.optional(),
  }),
);
export type MeUpdateInput = z.infer<typeof MeUpdateInput>;

/**
 * Avatars are small by design — independent of the attachment upload limit.
 * Shared rather than server-local because the browser scales oversized images
 * down against this same number before uploading; two copies would drift.
 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export const AVATAR_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

const AVATAR_CONTENT_TYPE_SET: ReadonlySet<string> = new Set(
  AVATAR_CONTENT_TYPES,
);

export function isAvatarContentType(type: string): boolean {
  return AVATAR_CONTENT_TYPE_SET.has(type);
}
