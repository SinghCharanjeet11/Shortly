/**
 * Redirect-path caching.
 *
 * The redirect is ~100x more frequent than every other operation combined, so
 * this is where caching earns its keep: a hit answers from memory in well under
 * a millisecond instead of querying Postgres.
 *
 * Three properties make it safe:
 *
 *   1. **Failure is invisible.** Every Redis call is wrapped in
 *      `withRedisFallback`, so a cache outage degrades to "slower", never to
 *      "broken".
 *   2. **Misses are cached too.** Scanners walking random codes would otherwise
 *      hit Postgres on every attempt.
 *   3. **Writes invalidate eagerly.** Updating or deleting a link deletes its
 *      key, so a disabled link stops resolving immediately rather than lingering
 *      for the remainder of its TTL.
 */

import type { Url } from '../../generated/prisma/client.js';
import { redis, withRedisFallback } from '../../redis/client.js';
import { CACHE_MISS_SENTINEL, redisKeys } from '../../redis/keys.js';
import { env } from '../../config/env.js';
import { redirectCacheOutcome } from '../../common/metrics.js';

/**
 * The fields the redirect path actually needs.
 *
 * Deliberately a subset of the row. Caching whole records wastes memory on
 * columns the hot path never reads, and — more importantly — it would put
 * `passwordHash` into Redis. Only the boolean is cached, so the hash exists in
 * exactly one place.
 */
export interface CachedUrl {
  id: string;
  originalUrl: string;
  isActive: boolean;
  /** Epoch ms, or null. Numbers survive JSON round-trips; Dates do not. */
  expiresAt: number | null;
  hasPassword: boolean;
  maxClicks: number | null;
  /**
   * The count as of the last Postgres flush — a floor, not a live figure.
   *
   * The redirect adds the unflushed Redis delta to it (see `clickCounter.ts`),
   * which is what makes an exact cap check possible without a database read.
   */
  clickCount: number;
}

function toCached(url: Url): CachedUrl {
  return {
    id: url.id,
    originalUrl: url.originalUrl,
    isActive: url.isActive,
    expiresAt: url.expiresAt?.getTime() ?? null,
    hasPassword: url.passwordHash !== null,
    maxClicks: url.maxClicks,
    clickCount: url.clickCount,
  };
}

/** Distinguishes "cached as absent" from "not in the cache at all". */
export type CacheLookup =
  { status: 'hit'; url: CachedUrl } | { status: 'negative' } | { status: 'miss' };

export const urlCache = {
  /** Looks up a short code. Never throws — a Redis failure reads as a miss. */
  async get(shortCode: string): Promise<CacheLookup> {
    const raw = await withRedisFallback(
      () => redis.get(redisKeys.url(shortCode)),
      null,
      'urlCache.get',
    );

    /**
     * Instrumented here rather than at the call site, because this is the one
     * choke point every lookup passes through. The hit rate is the number that
     * says whether this whole layer is earning its complexity, and a rate that
     * silently falls to zero — a mistyped key, a TTL of 0 — produces no error
     * anywhere. It is only ever visible as a metric.
     */
    if (raw === null) {
      redirectCacheOutcome.inc({ outcome: 'miss' });
      return { status: 'miss' };
    }
    if (raw === CACHE_MISS_SENTINEL) {
      redirectCacheOutcome.inc({ outcome: 'negative_hit' });
      return { status: 'negative' };
    }

    try {
      const url = JSON.parse(raw) as CachedUrl;
      redirectCacheOutcome.inc({ outcome: 'hit' });
      return { status: 'hit', url };
    } catch {
      // A corrupt or stale-shaped entry must not break the redirect. Treating it
      // as a miss makes the request fall through to Postgres and re-cache.
      //
      // Counted separately from an ordinary miss: this one means a *bug* — a
      // changed cached shape that should have been a key-version bump — and
      // averaging it into the miss rate would hide it completely.
      redirectCacheOutcome.inc({ outcome: 'corrupt' });
      return { status: 'miss' };
    }
  },

  /**
   * Caches a resolved link.
   *
   * Every link is cacheable as of Phase 6. Click-capped links used to be
   * excluded because their cached `clickCount` went stale immediately; the Redis
   * delta counter now supplies the live remainder, so the cap stays exact.
   */
  async set(url: Url): Promise<void> {
    /**
     * The TTL is clamped to the link's own expiry.
     *
     * Without this, a link expiring in 60 seconds could sit cached for the full
     * hour and keep redirecting long after it should have stopped. The cache
     * must never outlive the thing it is caching.
     */
    let ttlSeconds = env.CACHE_URL_TTL_SECONDS;
    if (url.expiresAt) {
      const secondsUntilExpiry = Math.floor((url.expiresAt.getTime() - Date.now()) / 1000);
      if (secondsUntilExpiry <= 0) return; // already expired — nothing to cache
      ttlSeconds = Math.min(ttlSeconds, secondsUntilExpiry);
    }

    await withRedisFallback(
      () =>
        redis.set(redisKeys.url(url.shortCode), JSON.stringify(toCached(url)), 'EX', ttlSeconds),
      null,
      'urlCache.set',
    );
  },

  /**
   * Records that a code does not exist.
   *
   * The TTL is deliberately short (60s default). Too long and a newly created
   * link appears broken to anyone who probed the code first; too short and
   * scanner traffic reaches Postgres again.
   */
  async setNegative(shortCode: string): Promise<void> {
    await withRedisFallback(
      () =>
        redis.set(
          redisKeys.url(shortCode),
          CACHE_MISS_SENTINEL,
          'EX',
          env.CACHE_NEGATIVE_TTL_SECONDS,
        ),
      null,
      'urlCache.setNegative',
    );
  },

  /**
   * Invalidates one or more codes.
   *
   * Called on every update and delete. An alias change passes **both** codes:
   * the new one to clear any negative entry left by an earlier probe, and the
   * old one so the retired code stops resolving immediately.
   */
  async invalidate(...shortCodes: string[]): Promise<void> {
    if (shortCodes.length === 0) return;

    await withRedisFallback(
      () => redis.del(...shortCodes.map((code) => redisKeys.url(code))),
      0,
      'urlCache.invalidate',
    );
  },
};
