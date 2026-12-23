import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";
import { LoginInput } from "./user.ts";

/**
 * Crockford base32 minus the ambiguous letters, so a code read off one
 * screen and typed on another cannot be misread. Stored and compared
 * without dashes and uppercased; only the display form carries a dash.
 */
export const CliAuthCode = lazySchema(() =>
  z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/),
);
export type CliAuthCode = z.infer<typeof CliAuthCode>;

/** Whatever the user pasted or typed, back to the stored form. */
export function normalizeCliAuthCode(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** Display form: the terminal, the URL, and the page all show `XXXX-XXXX`. */
export function formatCliAuthCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export const CliAuthRequestCreateInput = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(100),
  }),
);
export type CliAuthRequestCreateInput = z.infer<
  typeof CliAuthRequestCreateInput
>;

/** `poll_secret` is returned exactly once — only its hash is stored. */
export const CliAuthRequestCreated = lazySchema(() =>
  z.object({
    id: Id,
    code: CliAuthCode,
    poll_secret: z.string(),
    interval: z.number().int().positive(),
    expires_in: z.number().int().positive(),
    /**
     * The authorization page asks for the code and reads none from its
     * address. Absent from a server whose page still takes it from the link.
     */
    enter_code: z.literal(true).optional(),
  }),
);
export type CliAuthRequestCreated = z.infer<typeof CliAuthRequestCreated>;

export const CliAuthPollInput = lazySchema(() =>
  z.object({
    poll_secret: z.string().min(1),
    /** What the `challenge` of a grant was made from; a request takes none. */
    verifier: z.string().min(1).max(128).optional(),
  }),
);
export type CliAuthPollInput = z.infer<typeof CliAuthPollInput>;

/** The token exists only in the `approved` reply; it is never stored. */
export const CliAuthPollResult = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("pending") }),
    z.object({ status: z.literal("denied") }),
    z.object({ status: z.literal("approved"), token: z.string() }),
  ]),
);
export type CliAuthPollResult = z.infer<typeof CliAuthPollResult>;

/**
 * What the authorization page shows so the user can check it against their
 * terminal. No id: the page approves by code, and the id is the CLI's poll
 * handle (T-655).
 */
export const CliAuthRequestInfo = lazySchema(() =>
  z.object({
    name: z.string(),
    code: CliAuthCode,
    /** Null where the server could not tell, never a guess. */
    requester_ip: z.string().nullable(),
    requester_user_agent: z.string().nullable(),
    created_at: Timestamp,
    expires_at: Timestamp,
  }),
);
export type CliAuthRequestInfo = z.infer<typeof CliAuthRequestInfo>;

/** Who the token will belong to; mirrors the loopback page's AuthTarget. */
export const CliAuthTarget = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("me") }),
    z.object({ kind: z.literal("agent"), id: Id }),
    z.object({ kind: z.literal("new"), login: LoginInput }),
  ]),
);
export type CliAuthTarget = z.infer<typeof CliAuthTarget>;

export const CliAuthApproveInput = lazySchema(() =>
  z.object({ target: CliAuthTarget }),
);
export type CliAuthApproveInput = z.infer<typeof CliAuthApproveInput>;

/** null when authorizing yourself; otherwise the agent to preselect next time. */
export const CliAuthApproveResult = lazySchema(() =>
  z.object({ agent_id: Id.nullable() }),
);
export type CliAuthApproveResult = z.infer<typeof CliAuthApproveResult>;

/** The SHA-256 of a CLI's `verifier`, in base64url: 32 bytes, 43 characters. */
export const CliAuthChallenge = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{43}$/),
);
export type CliAuthChallenge = z.infer<typeof CliAuthChallenge>;

/**
 * A browser login approved before the CLI has anything to collect it with:
 * the page hands `id` and `secret` to the loopback listener, and the CLI
 * redeems them, with its `verifier`, through the poll route.
 */
export const CliAuthGrantCreateInput = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(100),
    target: CliAuthTarget,
    challenge: CliAuthChallenge,
  }),
);
export type CliAuthGrantCreateInput = z.infer<typeof CliAuthGrantCreateInput>;

/** `secret` is returned exactly once — only its hash is stored. */
export const CliAuthGrantCreated = lazySchema(() =>
  z.object({
    id: Id,
    secret: z.string(),
    expires_in: z.number().int().positive(),
    /** As in `CliAuthApproveResult`. */
    agent_id: Id.nullable(),
  }),
);
export type CliAuthGrantCreated = z.infer<typeof CliAuthGrantCreated>;
