import { and, asc, eq, gt, isNull, lt, or, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db/driver.ts";
import {
  cliAuthRequests,
  sessions,
  tokens,
  users,
} from "../db/system-schema.ts";

export type LiveCredentials = {
  sessions: { login: string; createdAt: Date; expiresAt: Date }[];
  tokens: {
    login: string;
    name: string;
    prefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
  }[];
};

const madeBefore = (column: PgColumn, before: Date | null): SQL | undefined =>
  before === null ? undefined : lt(column, before);

/** Sessions and tokens neither ended nor expired, made before `before`; null
 *  means all of them. */
export async function listLiveCredentials(
  db: Db,
  before: Date | null,
  now: Date = new Date(),
): Promise<LiveCredentials> {
  return {
    sessions: await db
      .select({
        login: users.login,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          gt(sessions.expiresAt, now),
          madeBefore(sessions.createdAt, before),
        ),
      )
      .orderBy(asc(sessions.id)),
    tokens: await db
      .select({
        login: users.login,
        name: tokens.name,
        prefix: tokens.prefix,
        createdAt: tokens.createdAt,
        lastUsedAt: tokens.lastUsedAt,
      })
      .from(tokens)
      .innerJoin(users, eq(users.id, tokens.userId))
      .where(
        and(
          isNull(tokens.revokedAt),
          or(isNull(tokens.expiresAt), gt(tokens.expiresAt, now)),
          madeBefore(tokens.createdAt, before),
        ),
      )
      .orderBy(asc(tokens.id)),
  };
}

/**
 * Ends every session and token made before `before`, whoever holds it; null
 * means all of them. Returns what still worked until now.
 *
 * A token keeps its creation time when it is rotated, so a rotated one is
 * judged by when it was first issued.
 */
export async function endCredentials(
  db: Db,
  before: Date | null,
): Promise<LiveCredentials> {
  return db.transaction(async (tx) => {
    const ended = await listLiveCredentials(tx, before);
    await tx.delete(sessions).where(madeBefore(sessions.createdAt, before));
    await tx
      .update(tokens)
      .set({ revokedAt: new Date() })
      .where(
        and(isNull(tokens.revokedAt), madeBefore(tokens.createdAt, before)),
      );
    // An approved one is a token that has not been collected yet.
    await tx
      .delete(cliAuthRequests)
      .where(madeBefore(cliAuthRequests.createdAt, before));
    return ended;
  });
}
