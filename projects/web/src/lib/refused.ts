import { IdentityRefusal, TodouError } from "@todou/shared";

export type Refused = {
  reason: IdentityRefusal;
  /** Who the proxy says it is, where an account can be given to them by it. */
  subject?: string;
};

/**
 * Whether a request failed because the server does not let this person in,
 * and why. By the code and not by the status: the proxy in front of the
 * server answers 403 too, and so does a project whose role is not enough.
 */
export function refusedBy(error: unknown): Refused | null {
  if (!(error instanceof TodouError) || error.status !== 403) return null;
  const reason = IdentityRefusal.safeParse(error.code);
  if (!reason.success) return null;
  const { subject } = (error.details ?? {}) as { subject?: unknown };
  return {
    reason: reason.data,
    ...(typeof subject === "string" ? { subject } : {}),
  };
}
