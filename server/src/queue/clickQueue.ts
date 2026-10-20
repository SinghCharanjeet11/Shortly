/**
 * The click-event queue — producer side.
 *
 * ## Why a queue at all
 *
 * Writing a click row synchronously would put a database INSERT on the redirect
 * path, which is the single most latency-sensitive operation in the product.
 * Worse, it couples availability the wrong way round: a slow or failed analytics
 * write would slow or fail the *redirect*, breaking the core feature to record a
 * statistic.
 *
 * Enqueueing decouples them. The redirect pushes a job and responds; a separate
 * worker process drains the queue at its own pace. If the worker falls behind or
 * dies entirely, redirects keep serving at full speed and events accumulate
 * until it recovers.
 *
 * That is also why Redis runs with AOF persistence (see docker-compose.yml).
 * The cache is disposable, but a queued click event that vanishes on restart is
 * data loss.
 */

import { Queue } from 'bullmq';
import { redis } from '../redis/client.js';
import { logger } from '../common/logger.js';
import { setClickQueueDepthProvider } from '../common/metrics.js';

/**
 * Queue name and Redis key prefix.
 *
 * The name cannot contain a colon — BullMQ uses `:` as its own key separator and
 * rejects it outright at construction. Namespacing therefore goes through the
 * `prefix` option instead, which is where BullMQ expects it, keeping all queue
 * keys under `shortly:*` alongside the cache and rate-limit keys.
 */
export const CLICK_QUEUE_NAME = 'clicks';
export const QUEUE_PREFIX = 'shortly:bull';

/**
 * The payload captured at redirect time.
 *
 * Deliberately **raw**: the User-Agent string is passed through unparsed and
 * resolved in the worker. Parsing on the hot path would be work done in the one
 * place we are trying to keep free of work.
 *
 * Note what is absent — the client's IP. It is hashed at capture time, so a raw
 * address never enters the queue and never touches disk.
 */
export interface ClickJobData {
  urlId: string;
  clickedAt: string;
  ipHash: string | null;
  userAgent: string | null;
  referrer: string | null;
  country: string | null;
  city: string | null;
}

export const clickQueue = new Queue<ClickJobData>(CLICK_QUEUE_NAME, {
  connection: redis,
  prefix: QUEUE_PREFIX,
  defaultJobOptions: {
    /**
     * Retry with exponential backoff. A click is worth a few attempts — a
     * transient database blip should not lose it — but not infinite ones.
     */
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },

    /**
     * Completed jobs are removed immediately: at redirect volume, keeping them
     * would grow Redis without bound for no benefit. The row in Postgres is the
     * record; the job was only ever the transport.
     */
    removeOnComplete: true,

    /**
     * Failures are kept — capped at 1000 — because a job that exhausted its
     * retries is evidence of a real problem, and throwing away the evidence
     * makes it undiagnosable.
     */
    removeOnFail: 1000,
  },
});

/**
 * Exposes queue depth to Prometheus.
 *
 * Registered as a provider rather than imported by the metrics module, so the
 * dependency points one way: the queue knows about metrics, metrics knows
 * nothing about BullMQ. Error handling and the scrape-time semantics live with
 * the gauge itself — see `common/metrics.ts`.
 *
 * The four states are chosen to be individually actionable. A rising `waiting`
 * count means the worker is behind; a rising `failed` count means it is running
 * and rejecting work. Those are different incidents with different fixes, and a
 * single total would hide both.
 */
setClickQueueDepthProvider(() => clickQueue.getJobCounts('waiting', 'active', 'delayed', 'failed'));

/**
 * Enqueues a click. **Never await this on the redirect path.**
 *
 * Returns a promise that resolves once the job is queued, and swallows every
 * error by design: a failure to record analytics must never surface to the user
 * who just clicked a link. The redirect has already been sent by the time this
 * settles.
 */
export function enqueueClick(data: ClickJobData): void {
  void clickQueue
    .add('click', data, {
      // Jobs are interchangeable, so no jobId is set — deduplication would cost
      // a Redis lookup per redirect to prevent something harmless.
    })
    .catch((error: unknown) => {
      // Warn, not error: a lost click is a rounding error in a statistic. The
      // alternative — failing the redirect — is a broken product.
      logger.warn({ err: error, urlId: data.urlId }, 'failed to enqueue click event');
    });
}

/** Drains the producer during graceful shutdown. */
export async function closeClickQueue(): Promise<void> {
  await clickQueue.close();
  logger.info('click queue closed');
}
