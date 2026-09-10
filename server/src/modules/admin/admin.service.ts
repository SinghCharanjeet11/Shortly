/**
 * Admin business rules — platform moderation.
 *
 * ## Why banning is not just `isActive = false`
 *
 * A ban has to do three things, and skipping any one of them makes it
 * ineffective or invisible:
 *
 *   1. **Flip the flag** in Postgres, the source of truth.
 *   2. **Invalidate the cache.** Without this the link keeps redirecting from
 *      Redis for up to an hour — a phishing link you have "banned" that is still
 *      sending people to the phishing site is worse than not banning it, because
 *      it is now believed to be handled.
 *   3. **Log it, with the actor and the reason.** A disabled link is otherwise
 *      indistinguishable from one the owner paused themselves, so the next
 *      person to look has no way to know whether re-enabling it is safe.
 *
 * Step 2 is the one that gets forgotten, and it is the one that matters most.
 */

import type { AdminListUrlsQuery, AdminStatsResponse, AdminUrlResponse } from '@shortly/shared';
import { env } from '../../config/env.js';
import { logger } from '../../common/logger.js';
import { NotFoundError } from '../../common/errors.js';
import { urlCache } from '../urls/url.cache.js';
import { adminRepository, type UrlWithOwner } from './admin.repository.js';

function toAdminUrlResponse(url: UrlWithOwner): AdminUrlResponse {
  return {
    id: url.id,
    shortCode: url.shortCode,
    shortUrl: `${env.BASE_URL}/${url.shortCode}`,
    originalUrl: url.originalUrl,
    title: url.title,
    clickCount: url.clickCount,
    isActive: url.isActive,
    // The presence of a password, never the hash.
    hasPassword: url.passwordHash !== null,
    expiresAt: url.expiresAt?.toISOString() ?? null,
    createdAt: url.createdAt.toISOString(),
    owner: url.user ? { id: url.user.id, email: url.user.email } : null,
  };
}

export const adminService = {
  /** Platform-wide link listing for abuse triage. */
  async listUrls(query: AdminListUrlsQuery): Promise<{
    items: AdminUrlResponse[];
    page: number;
    pageSize: number;
    total: number;
  }> {
    const { rows, total } = await adminRepository.findManyUrls({
      page: query.page,
      pageSize: query.pageSize,
      search: query.search,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      isActive: query.isActive,
      userId: query.userId,
    });

    return {
      items: rows.map(toAdminUrlResponse),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  },

  /** System-wide counters for the admin dashboard. */
  async stats(): Promise<AdminStatsResponse> {
    const now = Date.now();
    const since7Days = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const since24Hours = new Date(now - 24 * 60 * 60 * 1000);

    const raw = await adminRepository.stats(since7Days, since24Hours);

    return {
      users: { total: raw.totalUsers, newLast7Days: raw.newUsers },
      urls: {
        total: raw.totalUrls,
        active: raw.activeUrls,
        // Derived rather than queried: one fewer round trip, and it cannot
        // disagree with the two numbers it is computed from.
        disabled: raw.totalUrls - raw.activeUrls,
        anonymous: raw.anonymousUrls,
        newLast7Days: raw.newUrls,
      },
      clicks: {
        total: raw.totalClicks,
        last24Hours: raw.recentClicks,
        /**
         * Guarded against division by zero — on a fresh install every count is
         * 0, and `0/0` is `NaN`, which fails the response schema and turns an
         * empty dashboard into a 500.
         */
        botShare: raw.totalClicks === 0 ? 0 : raw.botClicks / raw.totalClicks,
      },
    };
  },

  /**
   * Disables or restores a link as a moderator action.
   *
   * Cache invalidation happens *after* the write and is awaited, not
   * fire-and-forget. A ban that returns 200 while the link still resolves would
   * be actively misleading — the moderator would move on believing the abuse was
   * stopped.
   */
  async setBanned(
    id: string,
    banned: boolean,
    actorId: string,
    reason: string,
  ): Promise<AdminUrlResponse> {
    const existing = await adminRepository.findUrlById(id);
    if (!existing) throw new NotFoundError('Link not found');

    await adminRepository.setActive(id, !banned);
    await urlCache.invalidate(existing.shortCode);

    /**
     * `warn`, not `info`.
     *
     * Moderation actions are rare and consequential, and they are exactly what
     * someone reconstructs after a dispute — "who disabled this, when, and
     * why". At info level they would be lost in redirect traffic.
     */
    logger.warn(
      {
        action: banned ? 'url.banned' : 'url.unbanned',
        urlId: id,
        shortCode: existing.shortCode,
        ownerId: existing.userId,
        actorId,
        reason,
      },
      banned ? 'link banned by admin' : 'link restored by admin',
    );

    const updated = await adminRepository.findUrlById(id);
    // Unreachable — the row was just updated inside this request — but typed as
    // nullable, and inventing a fallback shape would be worse than failing.
    if (!updated) throw new NotFoundError('Link not found');

    return toAdminUrlResponse(updated);
  },
};
