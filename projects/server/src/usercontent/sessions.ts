import { randomBytes } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { hashToken, type UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import { usercontentSessions } from "../db/system-schema.ts";
import {
  recheckStreamCredential,
  type StreamCredential,
} from "../events/stream-credential.ts";

/**
 * Tickets and sessions on the user content site (T-873, design 4.3).
 *
 * Long enough for a frame to follow one redirect, short enough that a ticket
 * left in a proxy's access log or the history is dead before anyone reads it.
 */
export const TICKET_TTL_MS = 60_000;
/** A ceiling only: the todou credential behind it can end it sooner. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;

/** Which card a ticket or a session is for: the subdomain's. */
export type UsercontentCard = { projectId: number; number: number };

function secret(): string {
  return randomBytes(32).toString("base64url");
}

function cardIs(card: UsercontentCard) {
  return and(
    eq(usercontentSessions.projectId, card.projectId),
    eq(usercontentSessions.issueNumber, card.number),
  );
}

/**
 * A one-time ticket for `userId` onto `card`'s subdomain, landing on
 * `landingPath` once redeemed. `credential` is what authenticated the
 * request minting it; the session it becomes lasts no longer than that.
 */
export async function mintTicket(
  ctx: AppContext,
  credential: StreamCredential,
  ticket: UsercontentCard & { userId: number; landingPath: string },
  now = Date.now(),
): Promise<string> {
  const system = ctx.router.system();
  await system
    .delete(usercontentSessions)
    .where(lt(usercontentSessions.expiresAt, new Date(now)));
  const value = secret();
  await system.insert(usercontentSessions).values({
    ticketHash: hashToken(value),
    userId: ticket.userId,
    projectId: ticket.projectId,
    issueNumber: ticket.number,
    landingPath: ticket.landingPath,
    credentialKind: credential.kind,
    credentialHash: credential.kind === "identity" ? null : credential.hash,
    actingAs: credential.kind === "pat" && credential.actingAs,
    createdAt: new Date(now),
    expiresAt: new Date(now + TICKET_TTL_MS),
  });
  return value;
}

/**
 * Trades a live ticket minted for `card` for a session cookie value, or null
 * — a ticket that is unknown, spent, expired or for another card is left as
 * it was. One conditional UPDATE, so of two concurrent redemptions exactly
 * one wins.
 *
 * `previousToken`, the cookie the frame already held on this host, is a
 * session the new one replaces. It ends within `TICKET_TTL_MS`, not at once:
 * a card with several files opens their frames together, and another of them
 * may be on its way to its file with that cookie (T-1086).
 */
export async function redeemTicket(
  ctx: AppContext,
  ticket: string,
  card: UsercontentCard,
  previousToken: string | null,
  now = Date.now(),
): Promise<{ token: string; landingPath: string } | null> {
  const system = ctx.router.system();
  const token = secret();
  const redeemed = await system
    .update(usercontentSessions)
    .set({
      ticketHash: null,
      tokenHash: hashToken(token),
      expiresAt: new Date(now + SESSION_TTL_MS),
    })
    .where(
      and(
        eq(usercontentSessions.ticketHash, hashToken(ticket)),
        gt(usercontentSessions.expiresAt, new Date(now)),
        cardIs(card),
      ),
    )
    .returning({ landingPath: usercontentSessions.landingPath });
  const row = redeemed[0];
  if (row === undefined) return null;
  if (previousToken !== null) {
    const ends = new Date(now + TICKET_TTL_MS);
    await system
      .update(usercontentSessions)
      .set({ expiresAt: ends })
      .where(
        and(
          eq(usercontentSessions.tokenHash, hashToken(previousToken)),
          gt(usercontentSessions.expiresAt, ends),
          cardIs(card),
        ),
      );
  }
  return { token, landingPath: row.landingPath };
}

/**
 * Who a session cookie on `card`'s subdomain belongs to, or null: no such
 * session, expired, another card's, or the todou credential behind it would
 * no longer authenticate — logged out, expired, revoked or disabled.
 */
export async function sessionUser(
  ctx: AppContext,
  token: string,
  card: UsercontentCard,
  now = Date.now(),
): Promise<UserRow | null> {
  const system = ctx.router.system();
  const rows = await system
    .select()
    .from(usercontentSessions)
    .where(
      and(
        eq(usercontentSessions.tokenHash, hashToken(token)),
        gt(usercontentSessions.expiresAt, new Date(now)),
        cardIs(card),
      ),
    );
  const row = rows[0];
  if (row === undefined) return null;
  return recheckStreamCredential(system, credentialOf(row), row.userId);
}

function credentialOf(
  row: typeof usercontentSessions.$inferSelect,
): StreamCredential {
  if (row.credentialKind === "identity") return { kind: "identity" };
  const hash = row.credentialHash ?? "";
  return row.credentialKind === "pat"
    ? { kind: "pat", hash, actingAs: row.actingAs }
    : { kind: "session", hash };
}
