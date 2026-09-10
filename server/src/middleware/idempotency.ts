/**
 * Idempotency keys for unsafe requests.
 *
 * ## The problem this solves
 *
 * A client POSTs a link, the response is lost to a dropped connection or a
 * gateway timeout, and the client retries. Without this middleware the retry
 * creates a *second* link with a different short code. The user sees one link,
 * the database holds two, and nothing anywhere reports an error — the request
 * genuinely succeeded, twice.
 *
 * Retrying is the correct behaviour for a client, so the fix belongs on the
 * server: the caller sends an `Idempotency-Key`, and a repeat of that key
 * returns the *original* response rather than doing the work again.
 *
 * ## Opt-in, deliberately
 *
 * A request without the header is untouched. Making the key mandatory would
 * break every existing caller and the `curl` example in the README, and the
 * guarantee is only meaningful when the client generates a key it can actually
 * reuse on retry — one invented server-side would differ on every attempt and
 * guarantee nothing.
 *
 * ## Four cases, and why each behaves as it does
 *
 * | Situation                          | Response                            |
 * | ---------------------------------- | ----------------------------------- |
 * | Key unseen                         | Claim it, run the handler, store it |
 * | Key seen, same body, completed     | Replay the stored response          |
 * | Key seen, same body, still running | 409 — retry shortly                 |
 * | Key seen, **different** body       | 422 — client bug, refuse            |
 *
 * The last row is the one people get wrong. Replaying the stored response would
 * hand back a link pointing at the wrong destination; honouring the new body
 * would void the guarantee entirely. Neither is defensible, so it is an error.
 *
 * ## Why Redis rather than a Postgres table
 *
 * These records are worthless after a few hours, and Redis expires them without
 * a sweeper job. A table would need one, plus an index, plus the migration —
 * for data whose entire purpose is to be forgotten. The trade is that a Redis
 * flush loses in-flight guarantees; that window is minutes, and the failure mode
 * is a duplicate link rather than anything unrecoverable.
 */

import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { redis } from '../redis/client.js';
import { redisKeys } from '../redis/keys.js';
import { hashIp } from '../utils/hash.js';
import {
  IdempotencyKeyReusedError,
  IdempotentRequestInProgressError,
  ValidationError,
} from '../common/errors.js';

const HEADER = 'idempotency-key';

/**
 * How long a completed response is replayable.
 *
 * 24 hours is the industry convention (Stripe's is the reference point) and it
 * comfortably outlasts any realistic retry loop, including a human refreshing a
 * failed page some minutes later.
 */
const COMPLETED_TTL_SECONDS = 24 * 60 * 60;

/**
 * How long an unfinished claim is held.
 *
 * Short on purpose. This TTL is the blast radius of a process that dies
 * mid-request: until it lapses, a retry of that key gets a 409. Sixty seconds is
 * far longer than any create takes and short enough that a crash does not lock
 * the caller out in any meaningful way.
 */
const IN_FLIGHT_TTL_SECONDS = 60;

/** Bounds the key so a client cannot use the header as free Redis storage. */
const MAX_KEY_LENGTH = 255;
const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,255}$/;

interface InFlightRecord {
  state: 'in_flight';
  fingerprint: string;
}

interface CompletedRecord {
  state: 'completed';
  fingerprint: string;
  status: number;
  body: unknown;
  /** Echoed on replay so a client can point at the resource without re-reading it. */
  location?: string;
}

type IdempotencyRecord = InFlightRecord | CompletedRecord;

/**
 * Identifies the caller, so one client's key cannot address another's record.
 *
 * An authenticated request scopes to the user id. An anonymous one scopes to the
 * hashed IP — the same pepper-backed hash used for click analytics, so no raw
 * address is written here either.
 */
function callerScope(req: Request): string {
  if (req.user) return `u:${req.user.id}`;
  return `a:${req.ip ? hashIp(req.ip) : 'unknown'}`;
}

/**
 * Fingerprints the request so key reuse across different bodies is detectable.
 *
 * The method and path are included alongside the body: the same key presented to
 * `/urls` and to `/urls/bulk` describes two different operations, and only the
 * body would not distinguish them.
 *
 * `JSON.stringify` is not canonical — key order follows insertion — so a client
 * that reorders fields between attempts would read as a different body and get a
 * 422. That is the safe direction to fail, and in practice a retry re-sends the
 * bytes it already built.
 */
function fingerprint(req: Request): string {
  return createHash('sha256')
    .update(`${req.method}:${req.originalUrl}:${JSON.stringify(req.body ?? null)}`)
    .digest('hex');
}

function parseRecord(raw: string): IdempotencyRecord | null {
  try {
    return JSON.parse(raw) as IdempotencyRecord;
  } catch {
    // A corrupt record must not wedge the key forever. Treated as absent, which
    // lets the request proceed and overwrite it.
    return null;
  }
}

/**
 * Honours `Idempotency-Key` on the route it is mounted on.
 *
 * Mount it *after* `authenticate`, so `callerScope` can see the user, and after
 * `validate`, so a malformed body is rejected before a key is ever claimed —
 * otherwise a client burns its key on a request that was never going to succeed.
 */
export function idempotency() {
  return async function idempotencyMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const key = req.get(HEADER);

    // Opt-in: no header, no behaviour change.
    if (!key) {
      next();
      return;
    }

    if (key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) {
      throw new ValidationError(
        'Idempotency-Key must be 8-255 characters of letters, digits, dot, dash, colon or underscore.',
      );
    }

    const redisKey = redisKeys.idempotency(callerScope(req), key);
    const requestFingerprint = fingerprint(req);

    /**
     * Claim the key atomically.
     *
     * `SET NX` is what makes two simultaneous retries safe: exactly one wins and
     * proceeds, the other reads the record and is told to wait. A get-then-set
     * would leave a window where both see nothing and both create a link — which
     * is the precise bug this middleware exists to prevent.
     */
    const claimed = await redis.set(
      redisKey,
      JSON.stringify({ state: 'in_flight', fingerprint: requestFingerprint }),
      'EX',
      IN_FLIGHT_TTL_SECONDS,
      'NX',
    );

    if (claimed === null) {
      const raw = await redis.get(redisKey);
      const record = raw === null ? null : parseRecord(raw);

      // Expired or unreadable between the SET and the GET — race the claim again
      // by simply proceeding. Worst case is a duplicate, which is what would have
      // happened without the header at all.
      if (!record) {
        next();
        return;
      }

      // Checked before state: a mismatched body is a client bug regardless of
      // whether the first attempt has finished.
      if (record.fingerprint !== requestFingerprint) {
        throw new IdempotencyKeyReusedError();
      }

      if (record.state === 'in_flight') {
        throw new IdempotentRequestInProgressError();
      }

      /**
       * Replay.
       *
       * The header marks the response as a replay rather than fresh work, which
       * makes the mechanism observable — in a log, in a test, or to a developer
       * wondering why no link was created.
       */
      res.setHeader('Idempotent-Replay', 'true');
      if (record.location) res.setHeader('Location', record.location);
      res.status(record.status).json(record.body);
      return;
    }

    /**
     * Capture the response by wrapping `res.json`.
     *
     * Every success path in this codebase terminates in `res.json` via the
     * apiResponse helpers, so this is the one choke point that sees the final
     * body without each controller having to co-operate.
     */
    const originalJson = res.json.bind(res);

    res.json = (body: unknown): Response => {
      /**
       * Only successful responses are stored.
       *
       * Storing a 4xx would make a client's mistake permanent for 24 hours: they
       * would fix the bad URL, retry with the same key, and receive the original
       * validation error forever. Errors are transient by nature, so the key is
       * released instead and the retry gets a real attempt.
       */
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const record: CompletedRecord = {
          state: 'completed',
          fingerprint: requestFingerprint,
          status: res.statusCode,
          body,
        };

        const location = res.getHeader('Location');
        if (typeof location === 'string') record.location = location;

        /**
         * Fire-and-forget, and not awaited on purpose: the response is already
         * being written, and blocking it on a Redis round trip would put storage
         * latency on the success path. A failure here costs the replay guarantee
         * for that one key — the link itself is safely committed either way.
         */
        void redis
          .set(redisKey, JSON.stringify(record), 'EX', COMPLETED_TTL_SECONDS)
          .catch((error: unknown) => {
            req.log.warn({ err: error }, 'failed to store idempotent response');
          });
      } else {
        void redis.del(redisKey).catch(() => {
          // Nothing to do — the in-flight TTL will clear it within a minute.
        });
      }

      return originalJson(body);
    };

    /**
     * Release the claim if the handler throws.
     *
     * Without this, a transient failure — a database blip — would lock the key
     * for the full in-flight TTL, so the client's retry would meet a 409 rather
     * than the second chance it deserves. `finish` is not enough on its own:
     * an error response is written by the centralised error handler, which does
     * not go through the wrapped `res.json` above.
     */
    res.once('finish', () => {
      if (res.statusCode >= 400) {
        void redis.del(redisKey).catch(() => {
          /* the TTL is the backstop */
        });
      }
    });

    next();
  };
}
