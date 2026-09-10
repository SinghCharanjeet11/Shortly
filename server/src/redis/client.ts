/**
 * The Redis connection.
 *
 * Redis does three jobs in Shortly, and it is worth being explicit that they
 * have *different* durability requirements:
 *
 *   1. **Cache** (redirect hot path) — pure optimisation. Losing it costs
 *      latency while it refills; nothing is wrong.
 *   2. **Rate-limit counters** — losing them briefly resets someone's window.
 *      Acceptable; the alternative (a durable store on every request) is worse.
 *   3. **Analytics queue** (Phase 6) — genuinely durable. Queued click events
 *      must survive a restart, which is why docker-compose enables AOF.
 *
 * Only the third needs persistence, and that is the reason the container is
 * configured with `appendonly yes` rather than run as a pure in-memory cache.
 */

import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../common/logger.js';

export const redis = new Redis(env.REDIS_URL, {
  /**
   * Queue commands while disconnected rather than failing them immediately.
   *
   * Combined with the reconnect strategy below, a brief Redis blip becomes a
   * short delay instead of a wave of errors. The cache paths also guard against
   * failure independently — see `withRedisFallback`.
   */
  enableOfflineQueue: true,

  /**
   * Exponential backoff, capped at 3 seconds.
   *
   * Retrying every 50ms against a Redis that is down turns one outage into a
   * second one, as thousands of reconnect attempts saturate the event loop.
   */
  retryStrategy: (times) => Math.min(times * 200, 3000),

  /**
   * Bounds how long a command can sit queued before failing. Without it, a
   * request can hang indefinitely waiting on a dead Redis — and a hung request
   * is worse than a failed one, because it holds a connection open.
   */
  maxRetriesPerRequest: 3,

  lazyConnect: false,
});

redis.on('connect', () => {
  logger.info('redis connected');
});

redis.on('error', (error: Error) => {
  // Logged at warn, not error: ioredis reconnects on its own, and the caching
  // layer degrades gracefully. Paging someone for a transient blip that the
  // system already handles is how alert fatigue starts.
  logger.warn({ err: error }, 'redis error');
});

/**
 * Liveness probe for the readiness endpoint.
 *
 * `PING` is the cheapest round-trip that proves the connection is genuinely
 * usable, rather than merely that a client object exists in memory.
 */
export async function checkRedisConnection(): Promise<boolean> {
  try {
    return (await redis.ping()) === 'PONG';
  } catch (error) {
    logger.error({ err: error }, 'redis health check failed');
    return false;
  }
}

/** Closes the connection during graceful shutdown. */
export async function disconnectRedis(): Promise<void> {
  await redis.quit();
  logger.info('redis connection closed');
}

/**
 * Runs a Redis operation, falling back to a default if it fails.
 *
 * This is the single most important function in the caching layer, and the rule
 * it encodes is: **a cache failure must never become a request failure.** If
 * Redis is down, the redirect path should quietly fall through to Postgres and
 * keep serving — slower, but correct. An unguarded `await redis.get()` would
 * turn a cache outage into a total outage, which is precisely backwards.
 */
export async function withRedisFallback<T>(
  operation: () => Promise<T>,
  fallback: T,
  context: string,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    logger.warn({ err: error, context }, 'redis operation failed — falling back');
    return fallback;
  }
}
