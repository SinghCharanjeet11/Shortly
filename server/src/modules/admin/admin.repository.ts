/**
 * Admin data access — platform-wide queries.
 *
 * The distinction from `url.repository.ts` is a security boundary, not an
 * organisational one. Every query there is scoped to one `userId`; every query
 * here deliberately is not. Keeping them in separate files means the unscoped
 * ones are impossible to reach by accident from a user-facing service — you have
 * to import this module by name to escape the ownership filter.
 */

import type { Prisma, Url, User } from '../../generated/prisma/client.js';
import { prisma } from '../../db/prisma.js';

/** A link with just enough of its owner attached for moderation. */
export type UrlWithOwner = Url & {
  user: Pick<User, 'id' | 'email'> | null;
};

export const adminRepository = {
  /**
   * Every link on the platform, filtered and paginated.
   *
   * Soft-deleted rows stay excluded even here. An admin moderating live abuse
   * wants what currently resolves; the deleted ones already redirect nobody, and
   * including them would bury real reports under historical noise.
   */
  async findManyUrls(params: {
    page: number;
    pageSize: number;
    search?: string | undefined;
    sortBy: 'createdAt' | 'clickCount';
    sortOrder: 'asc' | 'desc';
    isActive?: boolean | undefined;
    userId?: string | undefined;
  }): Promise<{ rows: UrlWithOwner[]; total: number }> {
    const where: Prisma.UrlWhereInput = {
      deletedAt: null,
      ...(params.isActive !== undefined && { isActive: params.isActive }),
      ...(params.userId !== undefined && { userId: params.userId }),
      ...(params.search && {
        /**
         * `originalUrl` leads the list on purpose.
         *
         * Moderation starts from a reported destination — "every link pointing
         * at this phishing domain" — far more often than from a short code.
         *
         * This is an ILIKE scan across the whole table, which is honest at the
         * scale this project targets but is the first thing that would need a
         * GIN trigram index in production. Called out in docs/DESIGN.md rather
         * than left as a surprise.
         */
        OR: [
          { originalUrl: { contains: params.search, mode: 'insensitive' } },
          { shortCode: { contains: params.search, mode: 'insensitive' } },
          { title: { contains: params.search, mode: 'insensitive' } },
        ],
      }),
    };

    const [rows, total] = await prisma.$transaction([
      prisma.url.findMany({
        where,
        orderBy: { [params.sortBy]: params.sortOrder },
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        /**
         * `select`, never `include`, for the owner.
         *
         * `include: { user: true }` would pull the whole row — `passwordHash`
         * included — into memory and one careless spread away from a response
         * body. Naming the two fields moderation needs makes that leak
         * impossible rather than merely unlikely.
         */
        include: { user: { select: { id: true, email: true } } },
      }),
      prisma.url.count({ where }),
    ]);

    return { rows, total };
  },

  /**
   * System-wide counters.
   *
   * Issued as one `$transaction` so every number describes the same instant.
   * Run sequentially, a busy platform would return totals that disagree with
   * each other — active plus disabled not summing to total — and the first
   * assumption is always that the dashboard is broken.
   */
  async stats(since7Days: Date, since24Hours: Date) {
    const [
      totalUsers,
      newUsers,
      totalUrls,
      activeUrls,
      anonymousUrls,
      newUrls,
      totalClicks,
      recentClicks,
      botClicks,
    ] = await prisma.$transaction([
      prisma.user.count(),
      prisma.user.count({ where: { createdAt: { gte: since7Days } } }),
      prisma.url.count({ where: { deletedAt: null } }),
      prisma.url.count({ where: { deletedAt: null, isActive: true } }),
      prisma.url.count({ where: { deletedAt: null, userId: null } }),
      prisma.url.count({ where: { deletedAt: null, createdAt: { gte: since7Days } } }),
      prisma.click.count(),
      prisma.click.count({ where: { clickedAt: { gte: since24Hours } } }),
      prisma.click.count({ where: { isBot: true } }),
    ]);

    return {
      totalUsers,
      newUsers,
      totalUrls,
      activeUrls,
      anonymousUrls,
      newUrls,
      totalClicks,
      recentClicks,
      botClicks,
    };
  },

  /** Loads one link with its owner, for a ban decision. */
  async findUrlById(id: string): Promise<UrlWithOwner | null> {
    return prisma.url.findFirst({
      where: { id, deletedAt: null },
      include: { user: { select: { id: true, email: true } } },
    });
  },

  /** Flips a link's active flag. */
  async setActive(id: string, isActive: boolean): Promise<Url> {
    return prisma.url.update({ where: { id }, data: { isActive } });
  },
};
