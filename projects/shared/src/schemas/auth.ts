import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Timestamp } from "./common.ts";

export const AuthProvider = lazySchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
  }),
);
export type AuthProvider = z.infer<typeof AuthProvider>;

export const RefusedSignIn = lazySchema(() =>
  z.object({
    /** The id of the provider, which `subject` means nothing without. */
    provider: z.string(),
    subject: z.string(),
  }),
);
export type RefusedSignIn = z.infer<typeof RefusedSignIn>;

/**
 * Public discovery endpoint payload: how humans sign in to this deployment.
 * The web login page branches on it; PAT/Bearer auth is mode-independent.
 */
export const AuthMode = lazySchema(() =>
  z.object({
    mode: z.enum(["single", "oidc", "forward"]),
    /** Only in oidc mode, in configuration order. */
    providers: z.array(AuthProvider).optional(),
    /**
     * Only for a browser whose own sign-in was refused with
     * `provision_denied`, and only for a while: who the provider said it was.
     */
    refused_sign_in: RefusedSignIn.optional(),
  }),
);
export type AuthMode = z.infer<typeof AuthMode>;

/**
 * The error codes of a 403 that is about whoever asks, whatever it was they
 * asked for: `forward` mode knows who that is, and does not let them in. The
 * oidc callback gives the login page the same codes, in `?error=`.
 */
export const IdentityRefusal = lazySchema(() =>
  z.enum(["provision_denied", "admission_denied", "account_disabled"]),
);
export type IdentityRefusal = z.infer<typeof IdentityRefusal>;

export const Identity = lazySchema(() =>
  z.object({
    provider: z.string(),
    subject: z.string(),
    upstream_name: z.string().nullable(),
    linked_at: Timestamp,
  }),
);
export type Identity = z.infer<typeof Identity>;

export const IdentityList = lazySchema(() =>
  z.object({ identities: z.array(Identity) }),
);
export type IdentityList = z.infer<typeof IdentityList>;
