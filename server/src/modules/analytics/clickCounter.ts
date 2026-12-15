/**
 * Click counting on the hot path.
 *
 * ## The problem this solves
 *
 * Click-capped links could not be cached at first. The cap is checked against
 * `clickCount`, which changes on every redirect, so a cached copy went stale
 * instantly and the cap silently stopped working. The workaround was to exclude
 * capped links from the cache — correct, but it meant the links most likely to
 * be under load were the ones getting no caching at all.
 *
 * ## The fix
 *
 * Keep a *delta* in Redis: how many clicks have happened since the last flush to
 * Postgres. `INCR` is atomic and returns the new value in the same round trip,
 * so the hot path gets an exact, concurrency-safe count without a database read.
 *
 *     effective count = clickCount (cached, from Postgres) + delta (Redis)
 *
 * The worker periodically folds each delta back into `urls.click_count` and
 * clears it. Postgres stays the durable record; Redis absorbs the write rate.
 */

import { redis, withRedisFallback } from '../../redis/client.js';
import { prisma } from '../../db/prisma.js';
import { logger } from '../../common/logger.js';

const PENDING_PREFIX = 'shortly:v1:clicks:pending:';

/** Key holding the unflushed click delta for one link. */
function pendingKey(urlId: string): string {
  return `${PENDING_PREFIX}${urlId}`;
}

/**
 * Atomically checks the cap and increments only if the click is allowed.
 *
 * ARGV: baseCount (from Postgres), maxClicks (-1 when uncapped)
 * Returns: { allowed(0|1), pendingCount }
 *
 * The check and the increment must be one operation. A plain `INCR` followed by
 * a comparison over-counts: a request rejected for exceeding the cap would still
 * have bumped the counter, so `urls.click_count` would record *attempts* while
 * the `clicks` table recorded only successful redirects — and the dashboard
 * would disagree with the analytics page for the same link.
 */
const CHECK_AND_INCREMENT = `
local key       = KEYS[1]
local base      = tonumber(ARGV[1])
local maxClicks = tonumber(ARGV[2])

local pending = tonumber(redis.call('GET', key) or '0')

-- maxClicks < 0 means uncapped.
if maxClicks >= 0 and (base + pending) >= maxClicks then
  return { 0, pending }
end

return { 1, redis.call('INCR', key) }
`;

export interface ClickRecordResult {
  allowed: boolean;
  /** Clicks accumulated since the last flush to Postgres. */
  pending: number;
}

/**
 * Records a click, respecting the link's cap.
 *
 * Because the check and increment are a single Lua evaluation, two simultaneous
 * redirects against a link with one remaining click cannot both succeed — which
 * is exactly the guarantee a cap needs under load.
 *
 * Falls back to *allowed* if Redis is unavailable. That is the deliberate
 * direction: a cap is a soft product limit, and letting a few extra clicks
 * through during a cache outage is far better than breaking every working link.
 */
export async function recordClick(
  urlId: string,
  baseCount: number,
  maxClicks: number | null,
): Promise<ClickRecordResult> {
  const result = await withRedisFallback(
    () =>
      redis.eval(
        CHECK_AND_INCREMENT,
        1,
        pendingKey(urlId),
        String(baseCount),
        String(maxClicks ?? -1),
      ) as Promise<[number, number]>,
    [1, 0] as [number, number],
    'recordClick',
  );

  return { allowed: result[0] === 1, pending: result[1] };
}

/** Reads the pending delta without incrementing it. */
export async function getPendingClicks(urlId: string): Promise<number> {
  const raw = await withRedisFallback(() => redis.get(pendingKey(urlId)), null, 'getPendingClicks');
  return raw === null ? 0 : Number.parseInt(raw, 10) || 0;
}

/**
 * Folds every pending delta back into Postgres. Called periodically by the worker.
 *
 * `GETDEL` is the important detail: it reads and clears atomically, so clicks
 * arriving during the flush increment a *fresh* counter rather than being lost
 * to a subsequent `DEL`. A read-then-delete pair would silently drop whatever
 * landed in between.
 */
export async function flushPendingClickCounts(): Promise<number> {
  let cursor = '0';
  let flushed = 0;

  do {
    /**
     * SCAN, not KEYS. `KEYS` blocks Redis while it walks the entire keyspace —
     * on a production instance that is a stall measured in seconds, during which
     * every redirect waits. SCAN iterates in small batches instead.
     */
    const [nextCursor, keys] = await redis.scan(
      cursor,
      'MATCH',
      `${PENDING_PREFIX}*`,
      'COUNT',
      100,
    );
    cursor = nextCursor;

    for (const key of keys) {
      const urlId = key.slice(PENDING_PREFIX.length);
      const raw = await redis.getdel(key);
      const delta = raw === null ? 0 : Number.parseInt(raw, 10) || 0;
      if (delta <= 0) continue;

      try {
        await prisma.url.update({
          where: { id: urlId },
          // Atomic in-database increment. A read-modify-write from here would
          // lose counts whenever two flushes or a manual update overlapped.
          data: { clickCount: { increment: delta } },
        });
        flushed += delta;
      } catch (error) {
        /**
         * The link was deleted, or the write failed. The delta has already been
         * consumed by GETDEL, so it is gone — an acceptable loss for a
         * denormalised counter whose authoritative source is the `clicks` table.
         * Logged so a pattern of failures is visible rather than silent.
         */
        logger.warn({ err: error, urlId, delta }, 'failed to flush click counter');
      }
    }
  } while (cursor !== '0');

  if (flushed > 0) logger.debug({ flushed }, 'click counters flushed to database');
  return flushed;
}
