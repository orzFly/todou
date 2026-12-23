import { createHash, randomBytes, randomInt } from "node:crypto";
import type {
  CliAuthApproveResult,
  CliAuthGrantCreated,
  CliAuthGrantCreateInput,
  CliAuthPollInput,
  CliAuthPollResult,
  CliAuthRequestCreated,
  CliAuthRequestCreateInput,
  CliAuthRequestInfo,
  CliAuthTarget,
} from "@todou/shared";
import { normalizeCliAuthCode } from "@todou/shared";
import { and, eq, inArray, lt } from "drizzle-orm";
import { hashToken, type UserRow } from "../auth/pat.ts";
import { uniqueViolation } from "../auth/provision.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { cliAuthRequests, tokens, users } from "../db/system-schema.ts";
import { ConflictError, DomainError, NotFoundError } from "../errors.ts";
import { createAgent, loadAgentForToken } from "./agents.ts";
import { assertMayIssueOwnToken, issueToken } from "./tokens.ts";

/** Crockford base32: no I/L/O/U, so a code read aloud or retyped survives. */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const CODE_ATTEMPTS = 5;

/**
 * Short enough that a forgotten terminal cannot leave an approvable request
 * lying around, long enough to walk to another machine. The CLI's own
 * timeout (5 minutes) sits well inside it.
 */
export const CLI_AUTH_TTL_SECONDS = 900;
export const CLI_AUTH_POLL_INTERVAL_SECONDS = 3;

/** A grant is redeemed by a CLI that is waiting for it, so seconds suffice. */
export const CLI_AUTH_GRANT_TTL_SECONDS = 120;

export function generateCliAuthCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

export type CliAuthRequester = {
  ip: string | null;
  userAgent: string | null;
};

/** A header is attacker-chosen text; the page needs a line, not a payload. */
const USER_AGENT_MAX = 256;

type NewRequest = Pick<
  typeof cliAuthRequests.$inferInsert,
  "pollSecretHash" | "name" | "status" | "approvedUserId" | "approvedById"
> & { requester: CliAuthRequester; ttlSeconds: number };

async function sweepExpired(db: Db): Promise<void> {
  await db
    .delete(cliAuthRequests)
    .where(lt(cliAuthRequests.expiresAt, new Date()));
}

async function insertRequest(
  db: Db,
  { requester, ttlSeconds, ...row }: NewRequest,
): Promise<{ id: number; code: string }> {
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  for (let attempt = 1; ; attempt++) {
    const code = generateCliAuthCode();
    try {
      const inserted = await db
        .insert(cliAuthRequests)
        .values({
          ...row,
          code,
          requesterIp: requester.ip,
          requesterUserAgent:
            requester.userAgent?.slice(0, USER_AGENT_MAX) || null,
          expiresAt,
        })
        .returning({ id: cliAuthRequests.id });
      const id = inserted[0]?.id;
      if (id === undefined) throw new Error("cli auth insert returned no id");
      return { id, code };
    } catch (err) {
      const clash = uniqueViolation(err) === "cli_auth_requests_code_idx";
      if (!clash || attempt === CODE_ATTEMPTS) throw err;
    }
  }
}

/**
 * Creating a request needs no credentials — the caller is a CLI that has
 * none yet. What keeps that from being an open-ended store: rows expire
 * after 15 minutes, every create sweeps the expired ones out first, and a
 * row carries nothing but a name until someone authorizes it.
 */
export async function createCliAuthRequest(
  db: Db,
  input: CliAuthRequestCreateInput,
  requester: CliAuthRequester,
): Promise<CliAuthRequestCreated> {
  await sweepExpired(db);
  const secret = randomBytes(32).toString("base64url");
  const { id, code } = await insertRequest(db, {
    pollSecretHash: hashToken(secret),
    name: input.name,
    requester,
    ttlSeconds: CLI_AUTH_TTL_SECONDS,
  });
  return {
    id,
    code,
    poll_secret: secret,
    interval: CLI_AUTH_POLL_INTERVAL_SECONDS,
    expires_in: CLI_AUTH_TTL_SECONDS,
    enter_code: true,
  };
}

type RequestRow = typeof cliAuthRequests.$inferSelect;

function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * What a grant's row stores for its secret. The prefix keeps it apart from
 * every value `hashToken` gives: a poll without a verifier is compared by the
 * hash of whatever string it sent, and the challenge is no secret.
 */
function grantHash(secret: string, challenge: string): string {
  return `grant:${hashToken(`${secret}.${challenge}`)}`;
}

/** Unknown, expired, and wrong-secret all answer alike: nothing to see. */
async function loadLive(db: Db, id: number): Promise<RequestRow> {
  const rows = await db
    .select()
    .from(cliAuthRequests)
    .where(eq(cliAuthRequests.id, id));
  const row = rows[0];
  if (!row || row.expiresAt <= new Date()) {
    throw new NotFoundError("cli auth request not found");
  }
  return row;
}

/**
 * Approval resolved the target under `loadAgentForToken`'s rules; minutes
 * may pass before the CLI collects, so the same rules are asked again of
 * the token that collection minted.
 */
async function stillEntitled(
  ctx: AppContext,
  row: RequestRow,
): Promise<boolean> {
  const { approvedUserId, approvedById } = row;
  if (approvedUserId === null || approvedById === null) return false;
  const db = ctx.router.system();
  const found = await db
    .select()
    .from(users)
    .where(inArray(users.id, [approvedUserId, approvedById]));
  const target = found.find((u) => u.id === approvedUserId);
  const approver = found.find((u) => u.id === approvedById);
  if (!target || !approver || target.disabledAt || approver.disabledAt) {
    return false;
  }
  if (target.id === approver.id) return true;
  try {
    await loadAgentForToken(ctx, approver, target.id);
    return true;
  } catch (err) {
    if (err instanceof DomainError) return false;
    throw err;
  }
}

export async function pollCliAuthRequest(
  ctx: AppContext,
  id: number,
  input: CliAuthPollInput,
): Promise<CliAuthPollResult> {
  const db = ctx.router.system();
  const row = await loadLive(db, id);
  const presented =
    input.verifier === undefined
      ? hashToken(input.poll_secret)
      : grantHash(input.poll_secret, challengeOf(input.verifier));
  if (row.pollSecretHash !== presented) {
    throw new NotFoundError("cli auth request not found");
  }
  if (row.status === "pending") return { status: "pending" };

  // Deleting first is what makes the outcome collectable exactly once: two
  // polls racing here both see "approved", and only the one whose delete
  // removed the row goes on to mint.
  const consumed = await db
    .delete(cliAuthRequests)
    .where(eq(cliAuthRequests.id, row.id))
    .returning();
  const claimed = consumed[0];
  if (!claimed) throw new NotFoundError("cli auth request not found");
  if (claimed.status === "denied") return { status: "denied" };

  const userId = claimed.approvedUserId;
  if (userId === null) throw new Error("approved cli auth request has no user");
  const minted = await issueToken(db, userId, { name: claimed.name });
  // Checked after minting, not before: disableAgent sets disabledAt before
  // its revocation sweep, so a token inserted too late for the sweep is one
  // whose check here already sees the agent disabled (T-641).
  if (!(await stillEntitled(ctx, claimed))) {
    await db
      .update(tokens)
      .set({ revokedAt: new Date() })
      .where(eq(tokens.id, minted.id));
    return { status: "denied" };
  }
  return { status: "approved", token: minted.token };
}

/**
 * The browser half finds a request only by its code: the code is the one
 * thing the page and the terminal share, so it is what proves the approver
 * is looking at this terminal. The sequential id would let anyone signed in
 * walk every pending request (T-655).
 */
async function loadLiveByCode(db: Db, rawCode: string): Promise<RequestRow> {
  const rows = await db
    .select()
    .from(cliAuthRequests)
    .where(eq(cliAuthRequests.code, normalizeCliAuthCode(rawCode)));
  const row = rows[0];
  if (!row || row.expiresAt <= new Date()) {
    throw new NotFoundError("cli auth request not found");
  }
  return row;
}

export async function readCliAuthRequestByCode(
  db: Db,
  rawCode: string,
): Promise<CliAuthRequestInfo> {
  const row = await loadLiveByCode(db, rawCode);
  if (row.status !== "pending") {
    throw new NotFoundError("cli auth request not found");
  }
  return {
    name: row.name,
    code: row.code,
    requester_ip: row.requesterIp,
    requester_user_agent: row.requesterUserAgent,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
  };
}

async function loadPending(db: Db, rawCode: string): Promise<RequestRow> {
  const row = await loadLiveByCode(db, rawCode);
  if (row.status !== "pending") {
    throw new ConflictError("cli auth request is no longer pending");
  }
  return row;
}

/** The account a token is approved for, created here when it is a new agent. */
async function resolveTarget(
  ctx: AppContext,
  actor: UserRow,
  target: CliAuthTarget,
): Promise<{ userId: number; agentId: number | null }> {
  switch (target.kind) {
    case "me":
      assertMayIssueOwnToken(actor);
      return { userId: actor.id, agentId: null };
    case "agent": {
      const agent = await loadAgentForToken(ctx, actor, target.id);
      return { userId: agent.id, agentId: agent.id };
    }
    case "new": {
      const agent = await createAgent(ctx, actor, {
        login: target.login,
        display_name: target.login,
      });
      return { userId: agent.id, agentId: agent.id };
    }
  }
}

/**
 * Records who the token will belong to; the PAT itself is minted later, when
 * the CLI polls for it. Resolving the target before claiming the row keeps a
 * doomed approval (a taken login, a disabled agent) from marking it used.
 */
export async function approveCliAuthRequest(
  ctx: AppContext,
  actor: UserRow,
  code: string,
  target: CliAuthTarget,
): Promise<CliAuthApproveResult> {
  const db = ctx.router.system();
  const { id } = await loadPending(db, code);

  const { userId, agentId } = await resolveTarget(ctx, actor, target);

  const updated = await db
    .update(cliAuthRequests)
    .set({ status: "approved", approvedUserId: userId, approvedById: actor.id })
    .where(
      and(eq(cliAuthRequests.id, id), eq(cliAuthRequests.status, "pending")),
    )
    .returning({ id: cliAuthRequests.id });
  if (updated.length === 0) {
    throw new ConflictError("cli auth request is no longer pending");
  }
  return { agent_id: agentId };
}

/**
 * A request that is approved from the start, for a browser login: the page
 * delivers its id and secret to the CLI, which redeems them by polling. No
 * token exists until then, and only the CLI whose challenge this is can
 * redeem it. The row's code is given to nobody.
 */
export async function createCliAuthGrant(
  ctx: AppContext,
  actor: UserRow,
  input: CliAuthGrantCreateInput,
  requester: CliAuthRequester,
): Promise<CliAuthGrantCreated> {
  const db = ctx.router.system();
  await sweepExpired(db);
  const { userId, agentId } = await resolveTarget(ctx, actor, input.target);
  const secret = randomBytes(32).toString("base64url");
  const { id } = await insertRequest(db, {
    pollSecretHash: grantHash(secret, input.challenge),
    name: input.name,
    status: "approved",
    approvedUserId: userId,
    approvedById: actor.id,
    requester,
    ttlSeconds: CLI_AUTH_GRANT_TTL_SECONDS,
  });
  return {
    id,
    secret,
    expires_in: CLI_AUTH_GRANT_TTL_SECONDS,
    agent_id: agentId,
  };
}

export async function denyCliAuthRequest(db: Db, code: string): Promise<void> {
  const { id } = await loadPending(db, code);
  const updated = await db
    .update(cliAuthRequests)
    .set({ status: "denied" })
    .where(
      and(eq(cliAuthRequests.id, id), eq(cliAuthRequests.status, "pending")),
    )
    .returning({ id: cliAuthRequests.id });
  if (updated.length === 0) {
    throw new ConflictError("cli auth request is no longer pending");
  }
}
