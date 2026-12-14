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

/**
 * Public discovery endpoint payload: how humans sign in to this deployment.
 * The web login page branches on it; PAT/Bearer auth is mode-independent.
 */
export const AuthMode = lazySchema(() =>
  z.object({
    mode: z.enum(["single", "oidc", "forward"]),
    /** Only in oidc mode, in configuration order. */
    providers: z.array(AuthProvider).optional(),
  }),
);
export type AuthMode = z.infer<typeof AuthMode>;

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
