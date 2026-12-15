/**
 * Data access for links.
 *
 * This is the **only** layer that knows Prisma exists. The service above it
 * deals in domain concepts ("find the link for this code"), not queries. Two
 * concrete payoffs:
 *
 *   • Services are unit-testable against a small fake implementing this
 *     interface, with no database and no mocking framework.
 *   • The soft-delete rule (`deletedAt: null`) lives in one file. Enforcing it
 *     at each call site would mean every future query is one forgotten clause
 *     away from resurrecting deleted links.
 */

import type { Prisma, Url } from '../../generated/prisma/client.js';
import { prisma } from '../../db/prisma.js';

/** Fields required to persist a new link. */
export interface CreateUrlData {
  shortCode: string;
  originalUrl: string;
  userId?: string | null;
  title?: string | null;
  passwordHash?: string | null;
  expiresAt?: Date | null;
  maxClicks?: number | null;
}

/**
 * Fields an update may change.
 *
 * `undefined` and `null` mean different things here, and Prisma's semantics
 * happen to match the API's exactly: omitting a key leaves the column untouched,
 * while an explicit `null` clears it. That alignment is why the update path
 * needs no translation layer.
 *
 * `originalUrl` is absent by design — see the note on `updateUrlSchema`.
 */
export interface UpdateUrlData {
  shortCode?: string;
  title?: string | null;
  passwordHash?: string | null;
  expiresAt?: Date | null;
  maxClicks?: number | null;
  isActive?: boolean;
}

/**
 * Prisma's unique-constraint violation.
 *
 * Detected structurally rather than with `instanceof`, because Prisma's error
 * classes are awkward to narrow across module boundaries and this keeps the
 * check independent of the client's internal class identity.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

export const urlRepository = {
  /**
   * Resolves a short code to a link — the redirect hot path.
   *
   * Deliberately returns disabled and expired links rather than filtering them
   * out. The caller needs to distinguish "no such link" (404) from "this link
   * has expired" (410), and a query that hides them collapses both into 404.
   * Only *deleted* links are excluded, since those must genuinely look absent.
   */
  async findByShortCode(shortCode: string): Promise<Url | null> {
    return prisma.url.findFirst({
      where: { shortCode, deletedAt: null },
    });
  },

  /** Existence check for alias availability, without fetching the whole row. */
  async shortCodeExists(shortCode: string): Promise<boolean> {
    const found = await prisma.url.findFirst({
      where: { shortCode },
      select: { id: true },
    });
    return found !== null;
  },

  async create(data: CreateUrlData): Promise<Url> {
    return prisma.url.create({ data });
  },

  async findById(id: string): Promise<Url | null> {
    return prisma.url.findFirst({ where: { id, deletedAt: null } });
  },

  /**
   * Increments the denormalised click counter.
   *
   * `increment` compiles to `SET click_count = click_count + 1` — an atomic
   * in-database update. A read-modify-write from the application would lose
   * counts whenever two redirects for the same link overlap, which at redirect
   * volume is constantly.
   *
   * Ordinary redirects do not call this: Redis absorbs their increments and
   * the worker flushes them in batches. A successful password unlock still
   * counts here directly.
   */
  async incrementClickCount(id: string): Promise<void> {
    await prisma.url.update({
      where: { id },
      data: { clickCount: { increment: 1 } },
    });
  },

  /**
   * Lists one user's links, paginated.
   *
   * The `count` runs in the same transaction as the page fetch. Issuing them
   * separately would let a concurrent insert land in between, producing a total
   * that disagrees with the rows returned — the classic cause of a paginator
   * that reports "51 results" while only ever showing 50.
   */
  async findManyByUser(params: {
    userId: string;
    page: number;
    pageSize: number;
    search?: string | undefined;
    sortBy: 'createdAt' | 'clickCount' | 'expiresAt';
    sortOrder: 'asc' | 'desc';
    isActive?: boolean | undefined;
  }): Promise<{ rows: Url[]; total: number }> {
    const where: Prisma.UrlWhereInput = {
      userId: params.userId,
      // Soft-deleted links stay out of every listing. Centralising this here is
      // why no caller can forget it and resurrect deleted rows.
      deletedAt: null,
      ...(params.isActive !== undefined && { isActive: params.isActive }),
      ...(params.search && {
        // `insensitive` maps to Postgres ILIKE. This is a linear scan, which is
        // correct at dashboard scale (one user's links) but would need a GIN
        // trigram index if search ever went global — noted in docs/DESIGN.md.
        OR: [
          { shortCode: { contains: params.search, mode: 'insensitive' } },
          { title: { contains: params.search, mode: 'insensitive' } },
          { originalUrl: { contains: params.search, mode: 'insensitive' } },
        ],
      }),
    };

    const [rows, total] = await prisma.$transaction([
      prisma.url.findMany({
        where,
        orderBy: { [params.sortBy]: params.sortOrder },
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
      }),
      prisma.url.count({ where }),
    ]);

    return { rows, total };
  },

  async update(id: string, data: UpdateUrlData): Promise<Url> {
    return prisma.url.update({ where: { id }, data });
  },

  /**
   * Soft delete.
   *
   * Sets `deletedAt` rather than removing the row, because a hard delete would
   * cascade away the click history — exactly the data a user is most likely to
   * still want. It also stops a retired short code being reissued to someone
   * else, which would silently redirect old shared links to a new destination.
   */
  async softDelete(id: string): Promise<void> {
    await prisma.url.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  },

  /**
   * Sets a title only if the link still has none.
   *
   * The condition lives in the `WHERE`, not in a prior read, because the preview
   * fetch takes seconds — long enough for the owner to type a title of their
   * own. A read-then-write would overwrite it; this cannot.
   */
  async setTitleIfEmpty(id: string, title: string): Promise<boolean> {
    const result = await prisma.url.updateMany({
      where: { id, title: null, deletedAt: null },
      data: { title },
    });
    return result.count > 0;
  },

  /** Escape hatch for queries not worth wrapping. Keeps Prisma types internal. */
  async count(where: Prisma.UrlWhereInput): Promise<number> {
    return prisma.url.count({ where });
  },
};

export type UrlRepository = typeof urlRepository;
