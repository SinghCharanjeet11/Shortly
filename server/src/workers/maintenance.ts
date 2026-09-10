/**
 * Scheduled maintenance, run inside the worker process.
 *
 * Two housekeeping jobs that keep the database from accumulating dead state.
 * Neither is on any request path, which is exactly why they belong here.
 */

import { prisma } from '../db/prisma.js';
import { urlCache } from '../modules/urls/url.cache.js';
import { logger } from '../common/logger.js';

/**
 * Marks expired links inactive.
 *
 * ## This is hygiene, not enforcement
 *
 * Worth being explicit, because it is easy to mistake for the security control:
 * the redirect handler already rejects expired links by comparing `expiresAt`
 * to the current time on every request. Expiry works with or without this job.
 *
 * What the sweep adds is *consistency of representation*. Without it the
 * dashboard lists a link as active while it no longer resolves, and analytics
 * counts it among the active set. Flipping `isActive` makes the stored state
 * match observable behaviour.
 */
export async function sweepExpiredLinks(): Promise<number> {
  const expired = await prisma.url.findMany({
    where: {
      expiresAt: { lte: new Date() },
      isActive: true,
      deletedAt: null,
    },
    // Only what is needed to update and invalidate — no reason to pull whole rows.
    select: { id: true, shortCode: true },
    // Bounded so one run cannot lock a huge number of rows at once. A backlog
    // simply drains over successive runs.
    take: 1000,
  });

  if (expired.length === 0) return 0;

  await prisma.url.updateMany({
    where: { id: { in: expired.map((url) => url.id) } },
    data: { isActive: false },
  });

  // Cached entries have a TTL clamped to the link's expiry, so they would lapse
  // on their own — but clearing them now keeps Redis and Postgres in step
  // instead of relying on a timing coincidence.
  await urlCache.invalidate(...expired.map((url) => url.shortCode));

  logger.info({ count: expired.length }, 'expired links deactivated');
  return expired.length;
}

/**
 * Deletes refresh tokens that are past expiry or long revoked.
 *
 * Without this the table grows forever: every login adds a row and every
 * rotation adds another. On an active account that is hundreds of rows a year,
 * all of them useless.
 *
 * Revoked tokens are kept for 30 days rather than deleted immediately, because
 * they are the evidence trail for reuse detection — deleting one straight away
 * would mean a replayed token looked merely "unknown" instead of "revoked", and
 * the theft signal would be lost.
 */
export async function purgeStaleRefreshTokens(): Promise<number> {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);

  const result = await prisma.refreshToken.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: new Date() } }, { revokedAt: { lt: thirtyDaysAgo } }],
    },
  });

  if (result.count > 0) logger.info({ count: result.count }, 'stale refresh tokens purged');
  return result.count;
}

/** Runs every maintenance task, isolating failures so one cannot stop the others. */
export async function runMaintenance(): Promise<void> {
  for (const task of [sweepExpiredLinks, purgeStaleRefreshTokens]) {
    try {
      await task();
    } catch (error) {
      logger.error({ err: error, task: task.name }, 'maintenance task failed');
    }
  }
}
