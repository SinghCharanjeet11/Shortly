/**
 * The redirect handler — the hot path, and the most-executed code in Shortly.
 *
 * Every decision here is about latency and correctness under abuse:
 *
 *   • **302, never 301.** A 301 is cached by the browser indefinitely. The user
 *     would never hit us again, so analytics would stop recording and disabling
 *     the link would not actually stop anyone already holding it.
 *
 *   • **Distinct failure states.** 404 "never existed" vs 410 "existed, is
 *     finished" is a real distinction for both users and crawlers.
 *
 *   • **Never block on analytics.** Recording a click must not delay the
 *     redirect. Phase 6 replaces the fire-and-forget increment below with a
 *     queue push.
 */

import type { Request, Response } from 'express';
import {
  CUSTOM_ALIAS_PATTERN,
  MAX_CUSTOM_ALIAS_LENGTH,
  type UnlockUrlInput,
} from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendSuccess } from '../../common/apiResponse.js';
import { urlService } from '../urls/url.service.js';
import { urlCache } from '../urls/url.cache.js';
import { enqueueClick, type ClickJobData } from '../../queue/clickQueue.js';
import { recordClick } from '../analytics/clickCounter.js';
import { hashIp } from '../../utils/hash.js';
import { resolveCountry } from '../../utils/geo.js';
import {
  AppError,
  ClickLimitReachedError,
  PasswordRequiredError,
  UrlDisabledError,
  UrlExpiredError,
  UrlNotFoundError,
} from '../../common/errors.js';
import { urlRepository } from '../urls/url.repository.js';
import { redirectOutcome } from '../../common/metrics.js';

/**
 * Captures the click payload from the request.
 *
 * Kept to header reads and one hash — no parsing, no lookups. Everything
 * expensive (User-Agent analysis, referrer normalisation) happens in the worker,
 * on the other side of the queue.
 *
 * The IP is hashed **here**, at capture time, so a raw address never enters the
 * queue and never reaches disk. That is what makes "we do not store IPs" true
 * rather than aspirational.
 */
function buildClickJob(req: Request, urlId: string): ClickJobData {
  return {
    urlId,
    clickedAt: new Date().toISOString(),
    ipHash: req.ip ? hashIp(req.ip) : null,
    userAgent: req.get('user-agent') ?? null,
    referrer: req.get('referer') ?? null,
    country: resolveCountry((name) => req.get(name)),
  };
}

/**
 * Counts how a redirect ended, then lets the error continue on its way.
 *
 * Wrapping is used instead of an `inc()` at each of the six throw sites for two
 * reasons: those sites are the most latency-sensitive lines in the codebase and
 * should stay readable, and a future guard added to the controller is counted
 * automatically here rather than being silently missing from the dashboard.
 *
 * The label comes from `AppError.code`, which is already the stable
 * machine-readable identifier the API contract exposes — so `not_found`,
 * `expired` and `password_required` stay distinguishable without inventing a
 * second vocabulary that could drift from the first. Cardinality is bounded by
 * the `ErrorCode` union, so this cannot blow up into unbounded series.
 *
 * Rethrowing is essential: this observes, it does not handle. The centralised
 * error handler still produces the response.
 */
async function withOutcomeMetric(run: () => Promise<void>): Promise<void> {
  try {
    await run();
    redirectOutcome.inc({ outcome: 'redirected' });
  } catch (error: unknown) {
    redirectOutcome.inc({
      outcome: error instanceof AppError ? error.code : 'internal_error',
    });
    throw error;
  }
}

export const redirectController = {
  /**
   * GET /:code
   *
   * An arrow-function property, not a shorthand method: the router receives this
   * by reference, which would detach a method from its `this`.
   */
  redirect: async (req: Request, res: Response): Promise<void> =>
    withOutcomeMetric(async () => {
      /**
       * Express 5 types a route param as `string | string[]` — a repeated
       * parameter yields an array. A short code is always a single segment, so
       * anything else is malformed and gets the same 404 as a miss.
       */
      const rawCode: unknown = req.params['code'];
      const code = typeof rawCode === 'string' ? rawCode : null;

      /**
       * Shape check before touching the database.
       *
       * A path containing a dot, or longer than any alias we would ever issue,
       * cannot be one of our codes — so `favicon.ico`, `.env` and scanner noise
       * are answered from memory rather than costing a query each. This lives
       * here rather than in the route pattern because Express 5's path-to-regexp
       * no longer accepts inline parameter patterns.
       */
      if (!code || code.length > MAX_CUSTOM_ALIAS_LENGTH || !CUSTOM_ALIAS_PATTERN.test(code)) {
        throw new UrlNotFoundError();
      }

      /**
       * Cache first.
       *
       * A hit answers without touching Postgres at all, which is the entire point
       * of this phase — the redirect is ~100x more frequent than everything else
       * combined.
       */
      const cached = await urlCache.get(code);

      if (cached.status === 'negative') {
        // Previously confirmed absent. Scanners walking random codes stop here
        // rather than reaching the database.
        throw new UrlNotFoundError();
      }

      if (cached.status === 'hit') {
        const { url: hit } = cached;

        if (!hit.isActive) throw new UrlDisabledError();
        if (hit.expiresAt !== null && hit.expiresAt <= Date.now()) throw new UrlExpiredError();

        /**
         * Click cap, checked and incremented atomically against Postgres' count
         * plus the unflushed Redis delta.
         *
         * This is what Phase 6 unlocks. Previously capped links could not be
         * cached at all, because the cached `clickCount` went stale on the very
         * next redirect. The Redis delta supplies the live remainder, so the cap
         * stays exact — and capped links now get the same cache benefit as
         * everything else.
         */
        const click = await recordClick(hit.id, hit.clickCount, hit.maxClicks);
        if (!click.allowed) throw new ClickLimitReachedError();

        if (hit.hasPassword) throw new PasswordRequiredError();

        enqueueClick(buildClickJob(req, hit.id));

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.redirect(302, hit.originalUrl);
        return;
      }

      // --- Cache miss: fall through to the source of truth --------------------
      const url = await urlRepository.findByShortCode(code);

      if (!url) {
        // Remember the absence, so the next probe for this code is answered from
        // Redis instead of Postgres.
        await urlCache.setNegative(code);
        throw new UrlNotFoundError();
      }

      // Warm the cache before running the guards, so that even a link that is
      // currently disabled or expired is resolved from Redis next time.
      await urlCache.set(url);

      /**
       * Guard order matters and is not arbitrary.
       *
       * Password is checked LAST. Every earlier guard describes a link that is
       * finished for everyone, so revealing that costs nothing. Reversing the
       * order would turn the password prompt into an oracle: an attacker could
       * learn that a protected link exists and is live, purely from which error
       * came back.
       */

      if (!url.isActive) {
        throw new UrlDisabledError();
      }

      if (url.expiresAt && url.expiresAt.getTime() <= Date.now()) {
        throw new UrlExpiredError();
      }

      const click = await recordClick(url.id, url.clickCount, url.maxClicks);
      if (!click.allowed) throw new ClickLimitReachedError();

      if (url.passwordHash !== null) {
        // The client submits the password to POST /:code/unlock, which returns the
        // destination on success. Phase 8 renders a proper unlock page here for
        // browser navigations rather than returning JSON.
        throw new PasswordRequiredError();
      }

      /**
       * Hand the click to the queue and move on.
       *
       * `enqueueClick` is deliberately synchronous-looking and never awaited: the
       * redirect must not wait on analytics. A separate worker process drains the
       * queue and writes the row, so if analytics falls behind — or stops entirely
       * — redirects keep serving at full speed.
       */
      enqueueClick(buildClickJob(req, url.id));

      /**
       * Explicitly non-cacheable.
       *
       * Without this, an intermediary proxy may cache even a 302 and serve it
       * after the link is disabled or expires — silently defeating both the
       * guards above and our analytics.
       */
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.redirect(302, url.originalUrl);
    }),

  /**
   * POST /:code/unlock — submit the password for a protected link.
   *
   * Returns the destination as JSON rather than issuing a 302. A redirect would
   * put the URL in the browser's history and in the `Referer` header of the next
   * request; handing it back in a body lets the client navigate deliberately.
   */
  unlock: async (req: Request, res: Response): Promise<void> => {
    const rawCode: unknown = req.params['code'];
    const code = typeof rawCode === 'string' ? rawCode : null;

    if (!code || code.length > MAX_CUSTOM_ALIAS_LENGTH || !CUSTOM_ALIAS_PATTERN.test(code)) {
      throw new UrlNotFoundError();
    }

    const { password } = getValidated<UnlockUrlInput>(req, 'body');
    const originalUrl = await urlService.unlock(code, password);

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    sendSuccess(res, { originalUrl });
  },
};
