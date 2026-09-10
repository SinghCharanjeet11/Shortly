/**
 * Sliding-window rate limiting, backed by Redis.
 *
 * ## Why sliding window and not fixed window
 *
 * A fixed window ("100 requests per hour, counter resets on the hour") has a
 * well-known burst flaw: a caller can send 100 requests at 10:59 and another 100
 * at 11:00, landing 200 in two minutes while never technically exceeding the
 * limit. A sliding window counts the *preceding* hour from now, so that trick
 * does not work.
 *
 * The implementation is a sorted set per identifier, scored by timestamp:
 * expired entries are trimmed, the remainder counted, and a new entry added if
 * there is room.
 *
 * ## Why a Lua script
 *
 * Trim, count, and add must happen atomically. Issued as separate commands, two
 * concurrent requests can both read a count of 99 and both proceed — exceeding
 * the limit precisely when it matters most. Redis runs a Lua script atomically,
 * which also collapses four round trips into one.
 */

import type { NextFunction, Request, Response } from 'express';
import { redis, withRedisFallback } from '../redis/client.js';
import { redisKeys } from '../redis/keys.js';
import { RateLimitError } from '../common/errors.js';
import { env } from '../config/env.js';

/**
 * ARGV: now(ms), window(ms), limit, member
 * Returns: { allowed(0|1), currentCount, msUntilReset }
 */
const SLIDING_WINDOW_SCRIPT = `
local key    = KEYS[1]
local now    = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit  = tonumber(ARGV[3])
local member = ARGV[4]

-- Drop entries that have aged out of the window.
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)

local count = redis.call('ZCARD', key)

if count >= limit then
  -- Reset time is when the OLDEST entry leaves the window, not a fixed boundary.
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetMs = window
  if oldest[2] then
    resetMs = window - (now - tonumber(oldest[2]))
  end
  return { 0, count, resetMs }
end

redis.call('ZADD', key, now, member)
-- Expire the whole key once the window has passed, so idle identifiers are
-- reclaimed automatically instead of accumulating forever.
redis.call('PEXPIRE', key, window)

return { 1, count + 1, window }
`;

export type RateLimitTier = 'create' | 'auth';

interface TierConfig {
  windowMs: number;
  /** Allowance for an unauthenticated caller, keyed by IP. */
  anonymousLimit: number;
  /** Allowance for an authenticated caller, keyed by user id. */
  authenticatedLimit: number;
}

function tierConfigs(): Record<RateLimitTier, TierConfig> {
  return {
    /** Link creation. The abuse target for spam and bulk shortening. */
    create: {
      windowMs: 3_600_000, // 1 hour
      anonymousLimit: env.RATE_LIMIT_ANON_CREATE_PER_HOUR,
      authenticatedLimit: env.RATE_LIMIT_AUTH_CREATE_PER_HOUR,
    },
    /**
     * Login and registration. Tight, because this is where credential stuffing
     * and user enumeration happen — and it is the actual mitigation for the
     * enumeration that registration unavoidably permits.
     */
    auth: {
      windowMs: 900_000, // 15 minutes
      anonymousLimit: env.RATE_LIMIT_LOGIN_PER_15MIN,
      authenticatedLimit: env.RATE_LIMIT_LOGIN_PER_15MIN,
    },
  };
}

/**
 * Chooses what to count against.
 *
 * A signed-in user is limited by their **user id**, not their IP, and that
 * distinction matters in practice: an office or a mobile carrier puts hundreds
 * of people behind one address, so an IP-keyed limit would throttle innocent
 * users because of a colleague. Identity is the fairer key whenever we have one.
 */
function resolveIdentity(req: Request): { key: string; limit: number; config: TierConfig } {
  const config = tierConfigs()[req.rateLimitTier ?? 'create'];

  if (req.user) {
    return { key: `user:${req.user.id}`, limit: config.authenticatedLimit, config };
  }

  // `req.ip` is only trustworthy because `trust proxy` is set to the real number
  // of hops — see the note in config/env.ts on TRUST_PROXY_HOPS.
  return { key: `ip:${req.ip ?? 'unknown'}`, limit: config.anonymousLimit, config };
}

/**
 * Builds a rate-limiting middleware for one tier.
 *
 * Mount it *after* `authenticate()` so `req.user` is available and the limit can
 * be tiered by identity rather than address.
 */
export function rateLimit(tier: RateLimitTier) {
  return (req: Request, res: Response, next: NextFunction): void => {
    req.rateLimitTier = tier;
    const { key, limit, config } = resolveIdentity(req);
    const now = Date.now();

    void (async () => {
      /**
       * Fails **open** on a Redis outage.
       *
       * A deliberate trade-off: if Redis is down, we allow the request rather
       * than reject it. Failing closed would turn a cache outage into a total
       * outage — nobody could log in or create a link. Rate limiting is an abuse
       * control, not an authorization control, so degrading it is acceptable in
       * a way that degrading authentication never would be.
       */
      const result = await withRedisFallback(
        () =>
          redis.eval(
            SLIDING_WINDOW_SCRIPT,
            1,
            redisKeys.rateLimit(tier, key),
            String(now),
            String(config.windowMs),
            String(limit),
            // Unique member: two requests in the same millisecond would otherwise
            // collide in the sorted set and only be counted once.
            `${String(now)}-${Math.random().toString(36).slice(2, 10)}`,
          ) as Promise<[number, number, number]>,
        [1, 0, config.windowMs] as [number, number, number],
        'rateLimit',
      );

      const [allowed, count, resetMs] = result;
      const remaining = Math.max(0, limit - count);

      // Standard headers, so a well-behaved client can back off before being
      // rejected rather than discovering the limit by hitting it.
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + resetMs) / 1000)));

      if (allowed === 0) {
        const retryAfterSeconds = Math.max(1, Math.ceil(resetMs / 1000));
        req.log.warn({ tier, key, limit }, 'rate limit exceeded');
        next(new RateLimitError(retryAfterSeconds));
        return;
      }

      next();
    })();
  };
}
