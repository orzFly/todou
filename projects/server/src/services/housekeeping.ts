import { and, isNotNull, lte, or } from "drizzle-orm";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import { refreshStatistics } from "../db/statistics.ts";
import { projectInvites, sessions, tokens } from "../db/system-schema.ts";
import { S3Storage } from "../storage/s3.ts";
import { repairBlocks } from "./blocks.ts";
import { sweepMoves } from "./move/execute.ts";
import { drainPendingMirrors } from "./pending-mirror.ts";
import { syncRefPrefixMirror } from "./reference-directory.ts";
import {
  DRAFT_GC_MIN_AGE_HOURS,
  gcPendingUploads,
  reapBlobs,
  reapDraftAttachments,
  UPLOAD_GC_MIN_AGE_HOURS,
} from "./storage-admin.ts";

/** Hourly is plenty: dead rows are inert (auth re-checks expiry/revocation
 * on every request) — the sweep only reclaims storage. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** The tables grow by a few hundredths in a day. */
export const STATISTICS_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** When the statistics were last refreshed; opening the database is one. */
const countedAt = new WeakMap<AppContext, number>();

export async function refreshOldStatistics(
  ctx: AppContext,
  now: number = Date.now(),
): Promise<boolean> {
  const last = countedAt.get(ctx);
  if (last === undefined) countedAt.set(ctx, now);
  if (last === undefined || now - last < STATISTICS_INTERVAL_MS) return false;
  countedAt.set(ctx, now);
  try {
    await refreshStatistics(ctx.router.systemHandle());
  } catch (err) {
    console.error("housekeeping: refreshing the statistics failed", err);
  }
  return true;
}

export type SweepResult = { sessions: number; tokens: number };

/**
 * Delete auth rows that can no longer authenticate anyone: expired sessions,
 * and tokens that are revoked or past their expiry. Plain conditional
 * DELETEs — idempotent and safe to run concurrently from several instances.
 */
export async function sweepAuthRows(
  db: Db,
  now: Date = new Date(),
): Promise<SweepResult> {
  const deadSessions = await db
    .delete(sessions)
    .where(lte(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  const deadTokens = await db
    .delete(tokens)
    .where(
      or(
        isNotNull(tokens.revokedAt),
        and(isNotNull(tokens.expiresAt), lte(tokens.expiresAt, now)),
      ),
    )
    .returning({ id: tokens.id });
  return { sessions: deadSessions.length, tokens: deadTokens.length };
}

/**
 * A link's row outlives the link, so that somebody who joined by it and opens
 * it again is taken to the project rather than told it no longer works.
 */
export const DEAD_INVITE_DAYS = 30;

/** Delete invite links that ended, by their date or by hand, that long ago. */
export async function sweepInvites(
  db: Db,
  now: Date = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - DEAD_INVITE_DAYS * 24 * 60 * 60_000);
  const dead = await db
    .delete(projectInvites)
    .where(
      or(
        lte(projectInvites.expiresAt, before),
        lte(projectInvites.revokedAt, before),
      ),
    )
    .returning({ id: projectInvites.id });
  return dead.length;
}

/**
 * One-shot boot chores. The prefix mirror is rebuilt rather than trusted for
 * the projects that live in a different database from the histories it
 * copies: a crash between those two writes is repaired here and nowhere
 * else. Colocated projects write both rows in one transaction and are
 * skipped, so for them this is not a repair path at all.
 * Failure is logged, never fatal — a stale mirror only costs bare-prefix
 * resolution, and the server is still useful without it.
 *
 * Kept unconditional even though the hourly tick now reconciles marked
 * projects within the hour (T-511). The two cover different things: a mark
 * commits before the write it guards, so the hourly pass never misses a hole
 * this process opened — but it knows nothing about a database edited by
 * hand, a restore from backup, or a placement changed across a restart. This
 * pass is what covers those three, and it costs a constant handful of
 * statements once per process.
 */
export async function runStartupChores(ctx: AppContext): Promise<void> {
  try {
    const added = await syncRefPrefixMirror(ctx);
    if (added > 0) {
      console.log(`housekeeping: mirrored ${added} reference-format row(s)`);
    }
  } catch (err) {
    console.error("housekeeping: reference-prefix mirror sync failed", err);
  }
  // A cross-database move interrupted by a crash leaves the card readable at
  // one address or both; finishing it at boot bounds how long that lasts to
  // the restart rather than to the next hourly tick.
  await recoverMoves(ctx);
}

async function recoverMoves(ctx: AppContext): Promise<void> {
  try {
    const finished = await sweepMoves(ctx);
    if (finished > 0) {
      console.log(`housekeeping: finished ${finished} interrupted move(s)`);
    }
  } catch (err) {
    console.error("housekeeping: move recovery failed", err);
  }
}

/**
 * Close the prefix-mirror holes the write paths marked (T-511). Only the
 * marked projects are visited, which is what keeps this hourly and bounded
 * where the boot-time full re-copy could not be.
 */
async function reconcileMarkedMirrors(ctx: AppContext): Promise<void> {
  try {
    const { repaired } = await drainPendingMirrors(ctx);
    if (repaired > 0) {
      console.log(`housekeeping: reconciled ${repaired} project mirror(s)`);
    }
  } catch (err) {
    console.error("housekeeping: prefix mirror reconcile failed", err);
  }
}

/**
 * Recompute every block verdict and send the clearings that never landed
 * (T-377).
 *
 * The announcement is a cross-database write and can fail; the verdict
 * cannot. Without this pass a lost entry is the feature failing once with
 * nobody the wiser — which is the whole of what the card asked for.
 */
async function repairBlockEdges(ctx: AppContext): Promise<void> {
  try {
    const { recomputed, announced } = await repairBlocks(ctx);
    if (recomputed > 0 || announced > 0) {
      console.log(
        `housekeeping: repaired ${recomputed} block verdict(s), ` +
          `sent ${announced} missed clearing(s)`,
      );
    }
  } catch (err) {
    console.error("housekeeping: block repair failed", err);
  }
}

/**
 * Reap direct uploads that expired without being completed (T-569).
 *
 * Skipped off s3: only the s3 backend issues direct uploads, so rows found
 * there are left over from an earlier s3 deployment and name objects in a
 * bucket this process no longer talks to. Dropping them would throw away
 * the only inventory of those objects; `storage gc` refuses them likewise.
 */
async function reapExpiredUploads(ctx: AppContext): Promise<void> {
  if (!(ctx.storage instanceof S3Storage)) return;
  try {
    const report = await gcPendingUploads(ctx.router, ctx.storage, {
      dryRun: false,
      minAgeHours: UPLOAD_GC_MIN_AGE_HOURS,
      log: (line) => console.log(`housekeeping: ${line}`),
    });
    if (report.droppedRows > 0) {
      console.log(
        `housekeeping: reaped ${report.droppedRows} pending upload(s), ` +
          `deleted ${report.deletedObjects} orphan object(s)`,
      );
    }
  } catch (err) {
    console.error("housekeeping: pending upload gc failed", err);
  }
}

/**
 * Delete draft attachments (T-568) no text came to link: files an editor
 * uploaded for a comment that was never sent. Every backend, unlike
 * the pass above — drafts come through the multipart route as well.
 */
async function reapDrafts(ctx: AppContext): Promise<void> {
  try {
    const report = await reapDraftAttachments(ctx.router, ctx.storage, {
      dryRun: false,
      minAgeHours: DRAFT_GC_MIN_AGE_HOURS,
      log: (line) => console.log(`housekeeping: ${line}`),
    });
    if (report.deletedRows > 0) {
      console.log(
        `housekeeping: deleted ${report.deletedRows} unsent draft attachment(s)`,
      );
    }
  } catch (err) {
    console.error("housekeeping: draft attachment gc failed", err);
  }
}

/**
 * Delete what deleted projects left in storage (T-659): objects whose delete
 * failed when the project went, and upload keys whose ticket has since run
 * out. Every backend; the s3-only upload rows are skipped inside.
 */
async function reapBlobList(ctx: AppContext): Promise<void> {
  try {
    const report = await reapBlobs(ctx.router, ctx.storage, {
      dryRun: false,
      log: (line) => console.log(`housekeeping: ${line}`),
    });
    if (report.deletedObjects > 0 || report.droppedRows > 0) {
      console.log(
        `housekeeping: deleted ${report.deletedObjects} object(s) of deleted projects, ` +
          `dropped ${report.droppedRows} row(s)`,
      );
    }
  } catch (err) {
    console.error("housekeeping: deleted-project blob gc failed", err);
  }
}

/**
 * Everything one periodic tick does. Exported so a test can run a whole tick
 * against a real context instead of asserting on a timer.
 */
export async function runHousekeepingTick(ctx: AppContext): Promise<void> {
  await recoverMoves(ctx);
  await reconcileMarkedMirrors(ctx);
  await repairBlockEdges(ctx);
  await reapExpiredUploads(ctx);
  await reapDrafts(ctx);
  await reapBlobList(ctx);
  await refreshOldStatistics(ctx);
  try {
    const swept = await sweepAuthRows(ctx.router.system());
    if (swept.sessions > 0 || swept.tokens > 0) {
      console.log(
        `housekeeping: purged ${swept.sessions} session(s), ${swept.tokens} token(s)`,
      );
    }
    const invites = await sweepInvites(ctx.router.system());
    if (invites > 0) {
      console.log(`housekeeping: purged ${invites} invite link(s)`);
    }
  } catch (err) {
    // Sweep failures must never take the server down; the next tick retries.
    console.error("housekeeping sweep failed", err);
  }
}

/**
 * Run the auth sweep now and then on an interval. Returns a stop function —
 * the serve shutdown path must call it (see T-56's graceful-shutdown hook).
 * The timer is unref'd so a missed stop can never hold the process open.
 */
export function startHousekeeping(
  ctx: AppContext,
  intervalMs: number = SWEEP_INTERVAL_MS,
): () => void {
  const run = () => void runHousekeepingTick(ctx);
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
