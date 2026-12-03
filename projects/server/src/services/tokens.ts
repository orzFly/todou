import {
  TOKEN_SCOPES,
  type TokenCreated,
  type TokenCreateInput,
  type TokenListItem,
  type TokenListQuery,
  type TokenScope,
} from "@todou/shared";
import { and, asc, eq, isNull, or, type SQL } from "drizzle-orm";
import { generatePat, type PresentedToken } from "../auth/pat.ts";
import type { Db } from "../db/driver.ts";
import { tokens, users } from "../db/system-schema.ts";
import {
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationFailedError,
} from "../errors.ts";
import { getUserRefs } from "./users.ts";

/**
 * An agent's tokens come only from its owner or an instance admin. Letting an
 * agent mint its own would let an act-as request (T-693) turn a human's
 * revocable delegation into a long-lived token the human cannot revoke.
 */
export function assertMayIssueOwnToken(actor: { kind: string }): void {
  if (actor.kind === "machine") {
    throw new ForbiddenError(
      "agents cannot issue tokens; their owner issues them",
    );
  }
}

/**
 * Deduplicated, in `TOKEN_SCOPES` order, so equal grants store and print the
 * same way. Creating agents without acting as them grants nothing usable.
 */
export function normalizeScopes(
  scopes: readonly TokenScope[] | undefined,
): TokenScope[] {
  const set = new Set(scopes);
  if (set.has("agents:create") && !set.has("agents:act")) {
    throw new ValidationFailedError("agents:create requires agents:act");
  }
  return TOKEN_SCOPES.filter((scope) => set.has(scope));
}

export async function issueToken(
  db: Db,
  userId: number,
  input: TokenCreateInput,
): Promise<TokenCreated> {
  const { token, hash, prefix } = generatePat();
  const expiresAt = input.expires_at ? new Date(input.expires_at) : null;
  const scopes = normalizeScopes(input.scopes);
  const inserted = await db
    .insert(tokens)
    .values({
      userId,
      name: input.name,
      tokenHash: hash,
      prefix,
      expiresAt,
      scopes,
    })
    .returning({ id: tokens.id });
  const id = inserted[0]?.id;
  if (id === undefined) throw new Error("token insert returned no id");
  return {
    id,
    token,
    prefix,
    name: input.name,
    expires_at: expiresAt?.toISOString() ?? null,
    scopes,
  };
}

/**
 * Active tokens matching `filter`, oldest first, each with its holder
 * attached. The filter is the whole authorization: callers decide which
 * tokens may be listed and express it as a predicate on `users` or `tokens`.
 */
async function listTokensWhere(
  db: Db,
  filter: SQL | undefined,
): Promise<TokenListItem[]> {
  const rows = await db
    .select({ token: tokens })
    .from(tokens)
    .innerJoin(users, eq(users.id, tokens.userId))
    .where(and(filter, isNull(tokens.revokedAt)))
    .orderBy(asc(tokens.id));
  const holders = await getUserRefs(
    db,
    rows.map((r) => r.token.userId),
  );
  return rows.map(({ token: row }) => {
    const holder = holders.get(row.userId);
    if (!holder) throw new Error(`token ${row.id} has no holder ref`);
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      created_at: row.createdAt.toISOString(),
      expires_at: row.expiresAt?.toISOString() ?? null,
      revoked_at: row.revokedAt?.toISOString() ?? null,
      last_used_at: row.lastUsedAt?.toISOString() ?? null,
      scopes: row.scopes,
      holder,
    };
  });
}

export function listTokens(db: Db, userId: number): Promise<TokenListItem[]> {
  return listTokensWhere(db, eq(users.id, userId));
}

/**
 * `GET /me/tokens?holder=…`. "agents" means machine users whose owner is
 * the caller — deliberately not widened for instance admins, so this page
 * never shows a token its viewer could not already list one agent at a time.
 */
export function listHeldTokens(
  db: Db,
  actorId: number,
  holder: TokenListQuery["holder"],
): Promise<TokenListItem[]> {
  const mine = eq(users.id, actorId);
  const myAgents = and(eq(users.kind, "machine"), eq(users.ownerId, actorId));
  return listTokensWhere(
    db,
    holder === "me"
      ? mine
      : holder === "agents"
        ? myAgents
        : or(mine, myAgents),
  );
}

export async function revokeToken(
  db: Db,
  userId: number,
  tokenId: number,
): Promise<void> {
  const updated = await db
    .update(tokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(tokens.id, tokenId),
        eq(tokens.userId, userId),
        isNull(tokens.revokedAt),
      ),
    )
    .returning({ id: tokens.id });
  if (updated.length === 0) throw new NotFoundError("token not found");
}

/** One active token with its holder, whoever holds it. */
export async function getToken(
  db: Db,
  tokenId: number,
): Promise<TokenListItem> {
  const [token] = await listTokensWhere(db, eq(tokens.id, tokenId));
  if (token === undefined) throw new NotFoundError("token not found");
  return token;
}

/**
 * Replaces the scopes of one of `userId`'s active tokens. Expired ones are
 * included, as for revoking: the row is still theirs to tidy.
 */
export async function updateTokenScopes(
  db: Db,
  userId: number,
  tokenId: number,
  scopes: readonly TokenScope[],
): Promise<TokenListItem> {
  const updated = await db
    .update(tokens)
    .set({ scopes: normalizeScopes(scopes) })
    .where(
      and(
        eq(tokens.id, tokenId),
        eq(tokens.userId, userId),
        isNull(tokens.revokedAt),
      ),
    )
    .returning({ id: tokens.id });
  if (updated.length === 0) throw new NotFoundError("token not found");
  return getToken(db, tokenId);
}

/**
 * A new secret for the presented token, in place: the id, name, scopes and
 * expiry stay, so rotating can neither outlive the original expiry nor dodge
 * a revocation of the row the holder already sees. Matching on the presented
 * hash makes the second of two concurrent rotations miss, since the secret
 * it presented no longer exists.
 */
export async function rotateToken(
  db: Db,
  presented: PresentedToken,
): Promise<TokenCreated> {
  const { token, hash, prefix } = generatePat();
  const [row] = await db
    .update(tokens)
    .set({ tokenHash: hash, prefix })
    .where(
      and(
        eq(tokens.id, presented.id),
        eq(tokens.tokenHash, presented.hash),
        isNull(tokens.revokedAt),
      ),
    )
    .returning();
  if (row === undefined) throw new UnauthorizedError("invalid token");
  return {
    id: row.id,
    token,
    prefix,
    name: row.name,
    expires_at: row.expiresAt?.toISOString() ?? null,
    scopes: row.scopes,
  };
}
