/**
 * Link business logic.
 *
 * This layer holds the rules and touches neither HTTP nor SQL — no `req`, no
 * `res`, no Prisma. That is what makes it directly unit-testable, and it is the
 * layer an interviewer will actually read.
 */

import {
  RESERVED_SHORT_CODES,
  type CreateUrlInput,
  type ListUrlsQuery,
  type UpdateUrlInput,
  type UrlResponse,
} from '@shortly/shared';
import type { Url } from '../../generated/prisma/client.js';
import {
  urlRepository,
  isUniqueConstraintError,
  type CreateUrlData,
  type UpdateUrlData,
} from './url.repository.js';
import { urlCache } from './url.cache.js';
import { shortCodeGenerator } from '../../utils/shortCode/index.js';
import { validateDestinationUrl } from '../../utils/urlValidator.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import { enqueueLinkPreview } from '../../queue/taskQueue.js';
import {
  AliasReservedError,
  AliasTakenError,
  ClickLimitReachedError,
  InternalError,
  PasswordRequiredError,
  UrlDisabledError,
  UrlExpiredError,
  UrlNotFoundError,
  isAppError,
} from '../../common/errors.js';
import { env } from '../../config/env.js';
import { logger } from '../../common/logger.js';

/**
 * Maps a database row to the API shape.
 *
 * The security-relevant part is what is *absent*: `passwordHash` and `deletedAt`
 * never appear in a response. Funnelling every link through this one function
 * means a new column cannot leak by being forgotten — it has to be added here
 * deliberately to become visible.
 */
export function toUrlResponse(url: Url): UrlResponse {
  return {
    id: url.id,
    shortCode: url.shortCode,
    shortUrl: `${env.BASE_URL}/${url.shortCode}`,
    originalUrl: url.originalUrl,
    title: url.title,
    clickCount: url.clickCount,
    isActive: url.isActive,
    // The boolean, never the hash — the client only needs to know a password exists.
    hasPassword: url.passwordHash !== null,
    expiresAt: url.expiresAt?.toISOString() ?? null,
    maxClicks: url.maxClicks,
    createdAt: url.createdAt.toISOString(),
    updatedAt: url.updatedAt.toISOString(),
  };
}

/** Case-insensitive reserved-word check. */
function assertAliasAllowed(alias: string): void {
  if (RESERVED_SHORT_CODES.includes(alias.toLowerCase())) {
    throw new AliasReservedError(alias);
  }
}

/**
 * Loads a link, asserting the caller owns it.
 *
 * ## Why this returns 404 and not 403
 *
 * A 403 confirms the resource exists — it says "this is real, but not yours".
 * Returning 404 for both "no such link" and "not your link" means an unauthorised
 * caller learns nothing at all. This is the behaviour GitHub and Stripe use for
 * private resources, for the same reason.
 *
 * (The Phase 4 plan in docs/WORKFLOW.md said 403. Changed deliberately: the
 * semantic clarity of 403 is not worth the existence disclosure, and the tests
 * assert the 404 behaviour.)
 *
 * Anonymous links fall out of this for free: their `userId` is null, which
 * matches no caller, so nobody can manage a link that belongs to nobody.
 */
async function findOwnedUrl(id: string, userId: string): Promise<Url> {
  const url = await urlRepository.findById(id);
  if (!url || url.userId !== userId) {
    throw new UrlNotFoundError();
  }
  return url;
}

/** Base row data for an insert, before a short code is chosen. */
type UrlBaseData = Omit<CreateUrlData, 'shortCode'>;

/** One entry in a bulk-create response — success or failure, per item. */
export type BulkCreateResult =
  | { index: number; success: true; data: UrlResponse }
  | { index: number; success: false; error: { code: string; message: string } };

/**
 * Inserts with a generated code, retrying on collision.
 *
 * The database's unique constraint is the arbiter, not a prior existence check.
 * A `SELECT` followed by an `INSERT` is a race: two concurrent requests can both
 * see a code as free and both proceed. Letting the insert fail and retrying is
 * the only approach that is correct under concurrency.
 *
 * Declared as a standalone function rather than a method so it carries no
 * `this` — the service object below is destructured and passed around freely.
 */
async function createWithGeneratedCode(base: UrlBaseData): Promise<UrlResponse> {
  for (let attempt = 0; attempt < env.SHORT_CODE_MAX_RETRIES; attempt += 1) {
    const shortCode = shortCodeGenerator.generate({
      originalUrl: base.originalUrl,
      attempt,
    });

    try {
      const created = await urlRepository.create({ ...base, shortCode });

      // A generated code could also carry a stale negative entry if a scanner
      // happened to probe it in the last 60 seconds.
      await urlCache.invalidate(created.shortCode);

      if (attempt > 0) {
        // Worth knowing about: a rising rate here is the early signal that the
        // key space is filling up and the code length should increase.
        logger.info({ attempt, shortCode }, 'short code collision resolved on retry');
      }
      return toUrlResponse(created);
    } catch (error) {
      if (isUniqueConstraintError(error)) continue; // collision — try again
      throw error;
    }
  }

  /**
   * Exhausting every retry is not a user error, so it must not be reported as
   * one. At a 7-character length this is effectively impossible by chance
   * (~1e-18), which means reaching here indicates a real defect — an exhausted
   * key space, or a broken random source. It is logged loudly and surfaces as
   * a 500.
   */
  logger.error(
    { maxRetries: env.SHORT_CODE_MAX_RETRIES, strategy: shortCodeGenerator.strategy },
    'exhausted short code generation retries — check key space and RNG',
  );
  throw new InternalError('Could not generate a unique short code');
}

/**
 * Inserts with a caller-chosen alias.
 *
 * A custom alias has no fallback: if it was taken in the moment between the
 * availability check and this insert, the correct answer is a 409, not a random
 * substitute code the user never asked for.
 */
async function createWithAlias(base: UrlBaseData, alias: string): Promise<UrlResponse> {
  try {
    const created = await urlRepository.create({ ...base, shortCode: alias });

    // Clears any negative entry left by someone probing this alias before it
    // existed — otherwise the brand-new link would 404 until that TTL lapsed.
    await urlCache.invalidate(created.shortCode);

    return toUrlResponse(created);
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new AliasTakenError(alias);
    throw error;
  }
}

export const urlService = {
  /**
   * Creates a short link.
   *
   * Order of operations is deliberate — the cheapest and most likely rejections
   * run first, so an invalid request never reaches DNS resolution or the
   * database:
   *
   *   1. reserved-alias check   (in-memory, instant)
   *   2. alias availability     (one indexed query)
   *   3. SSRF validation        (DNS — the expensive step)
   *   4. insert, with collision retry
   */
  create: async (input: CreateUrlInput, userId: string | null): Promise<UrlResponse> => {
    // --- 1 & 2. Custom alias -------------------------------------------
    if (input.customAlias) {
      assertAliasAllowed(input.customAlias);

      if (await urlRepository.shortCodeExists(input.customAlias)) {
        throw new AliasTakenError(input.customAlias);
      }
    }

    // --- 3. SSRF-safe destination validation ---------------------------
    // Runs after the alias checks because it performs a DNS lookup, and there is
    // no reason to pay for that on a request that is already doomed.
    const { normalizedUrl } = await validateDestinationUrl(input.originalUrl);

    // --- 4. Persist ------------------------------------------------------
    const base = {
      originalUrl: normalizedUrl,
      userId,
      title: input.title ?? null,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      maxClicks: input.maxClicks ?? null,
      // Link passwords get the same argon2id treatment as account passwords.
      // A weaker hash here would be indefensible: these protect exactly the
      // links a user considered sensitive enough to lock.
      passwordHash: input.password ? await hashPassword(input.password) : null,
    };

    const created = input.customAlias
      ? await createWithAlias(base, input.customAlias)
      : await createWithGeneratedCode(base);

    /**
     * Previews are for signed-in links only. Their titles show up on a dashboard;
     * an anonymous link's never appear anywhere. Fetching for anonymous creates
     * would also hand every visitor a way to make our server request arbitrary
     * URLs at the anonymous rate limit, for no benefit to anyone.
     */
    if (userId && !base.title) enqueueLinkPreview(created.id);

    return created;
  },

  /** Exposed so tests can exercise the collision-retry loop directly. */
  createWithGeneratedCode,

  /**
   * Creates many links in one request.
   *
   * Returns a **per-item result** rather than failing the whole batch on the
   * first bad entry. Someone importing 100 links should not lose 99 good ones
   * because entry 42 had a typo — they need to know exactly which failed and
   * why, so they can fix and retry just those.
   *
   * Items are processed sequentially, not with `Promise.all`. Each one performs
   * a DNS lookup for SSRF validation, and firing 100 concurrent resolutions
   * would both hammer the resolver and make the failure modes far harder to
   * reason about.
   */
  createBulk: async (
    inputs: CreateUrlInput[],
    userId: string | null,
  ): Promise<BulkCreateResult[]> => {
    const results: BulkCreateResult[] = [];

    for (const [index, input] of inputs.entries()) {
      try {
        results.push({ index, success: true, data: await urlService.create(input, userId) });
      } catch (error) {
        // Only *operational* errors are reported per item. A genuine bug must
        // still propagate and fail the request, rather than being flattened into
        // a per-row message that hides it.
        if (isAppError(error) && error.isOperational) {
          results.push({
            index,
            success: false,
            error: { code: error.code, message: error.message },
          });
          continue;
        }
        throw error;
      }
    }

    return results;
  },

  /** Lists the caller's own links, paginated and searchable. */
  list: async (
    query: ListUrlsQuery,
    userId: string,
  ): Promise<{ items: UrlResponse[]; page: number; pageSize: number; total: number }> => {
    const { rows, total } = await urlRepository.findManyByUser({
      userId,
      page: query.page,
      pageSize: query.pageSize,
      search: query.search,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      isActive: query.isActive,
    });

    return {
      items: rows.map(toUrlResponse),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  },

  getById: async (id: string, userId: string): Promise<UrlResponse> => {
    return toUrlResponse(await findOwnedUrl(id, userId));
  },

  /**
   * Updates a link the caller owns.
   *
   * `originalUrl` is deliberately not updatable — see `updateUrlSchema`. A short
   * link is a promise about where it goes, and letting it be repointed after
   * distribution turns every shared link into a bait-and-switch vector.
   */
  update: async (id: string, input: UpdateUrlInput, userId: string): Promise<UrlResponse> => {
    const existing = await findOwnedUrl(id, userId);

    const data: UpdateUrlData = {};

    // Only keys actually present in the request are copied across, so an
    // omitted field stays untouched while an explicit null clears the column.
    if (input.title !== undefined) data.title = input.title;
    if (input.maxClicks !== undefined) data.maxClicks = input.maxClicks;
    if (input.isActive !== undefined) data.isActive = input.isActive;
    if (input.expiresAt !== undefined) {
      data.expiresAt = input.expiresAt === null ? null : new Date(input.expiresAt);
    }

    // `password: null` removes protection; a string sets or replaces it.
    if (input.password !== undefined) {
      data.passwordHash = input.password === null ? null : await hashPassword(input.password);
    }

    if (input.customAlias !== undefined && input.customAlias !== existing.shortCode) {
      assertAliasAllowed(input.customAlias);
      if (await urlRepository.shortCodeExists(input.customAlias)) {
        throw new AliasTakenError(input.customAlias);
      }
      data.shortCode = input.customAlias;
    }

    try {
      const updated = await urlRepository.update(id, data);

      /**
       * Eager invalidation, and the reason it must happen on *both* codes.
       *
       * The old code has to be cleared or the retired alias keeps resolving from
       * cache until its TTL expires — a disabled link that still works is the
       * exact failure this phase must not introduce. The new code has to be
       * cleared too, in case an earlier probe left a negative entry saying it
       * does not exist.
       */
      await urlCache.invalidate(existing.shortCode, updated.shortCode);

      return toUrlResponse(updated);
    } catch (error) {
      // Someone claimed the alias between our check and this write.
      if (isUniqueConstraintError(error) && data.shortCode) {
        throw new AliasTakenError(data.shortCode);
      }
      throw error;
    }
  },

  /** Soft-deletes a link the caller owns. */
  remove: async (id: string, userId: string): Promise<void> => {
    const url = await findOwnedUrl(id, userId);
    await urlRepository.softDelete(url.id);

    // Without this the link keeps redirecting from cache after deletion.
    await urlCache.invalidate(url.shortCode);

    logger.info({ urlId: url.id, userId }, 'link deleted');
  },

  /**
   * Verifies the password for a protected link and returns its destination.
   *
   * Lives in the service rather than the redirect controller because it is
   * ordinary business logic, and because the redirect path must stay free of
   * anything that costs an argon2 verification.
   */
  unlock: async (shortCode: string, password: string): Promise<string> => {
    const url = await urlRepository.findByShortCode(shortCode);

    // Same guard order as the redirect: a link that is finished for everyone
    // says so before the password is ever considered.
    if (!url) throw new UrlNotFoundError();
    if (!url.isActive) throw new UrlDisabledError();
    if (url.expiresAt && url.expiresAt.getTime() <= Date.now()) throw new UrlExpiredError();
    if (url.maxClicks !== null && url.clickCount >= url.maxClicks) {
      throw new ClickLimitReachedError();
    }

    // An unprotected link has nothing to unlock. Reported as "not found" rather
    // than "no password needed", so this endpoint cannot be used to enumerate
    // which links are protected.
    if (url.passwordHash === null) throw new UrlNotFoundError();

    if (!(await verifyPassword(url.passwordHash, password))) {
      logger.warn({ shortCode }, 'failed unlock attempt on protected link');
      throw new PasswordRequiredError('Incorrect password');
    }

    void urlRepository.incrementClickCount(url.id).catch((error: unknown) => {
      logger.warn({ err: error, urlId: url.id }, 'failed to record click');
    });

    return url.originalUrl;
  },
};
