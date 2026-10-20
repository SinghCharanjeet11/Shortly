/**
 * The click-ingestion worker — a **separate process** from the API.
 *
 * Run with `npm run worker -w @shortly/server`.
 *
 * ## Why a separate process, not a background task inside the API
 *
 * Node is single-threaded. A worker running inside the API server would compete
 * with request handling for the same event loop, so a burst of analytics work
 * would show up as redirect latency — reintroducing exactly the coupling the
 * queue exists to remove. Separate processes also scale independently: three API
 * instances and one worker, or the reverse, as load dictates.
 *
 * ## Batching
 *
 * Jobs are buffered and inserted with a single `createMany`. 100 individual
 * INSERTs cost 100 round trips; one batched INSERT costs one.
 *
 * The subtle part is acknowledgement. Each job's promise is held open until its
 * batch **commits**, so BullMQ only marks a job complete once its row is durably
 * written. Acking on receipt would lose the whole buffer if the process died
 * mid-flush — the jobs would be gone and the rows never written.
 */

import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { CLICK_QUEUE_NAME, QUEUE_PREFIX, type ClickJobData } from '../queue/clickQueue.js';
import { prisma, disconnectDatabase } from '../db/prisma.js';
import { parseUserAgent, normalizeReferrer } from '../utils/userAgent.js';
import { flushPendingClickCounts } from '../modules/analytics/clickCounter.js';
import { startTaskWorker } from './taskWorker.js';
import { env } from '../config/env.js';
import { logger } from '../common/logger.js';

/** Flush when this many events are buffered… */
const BATCH_SIZE = 100;
/** …or when this long has passed, whichever comes first. */
const BATCH_INTERVAL_MS = 2000;

/**
 * How often pending Redis click counters are folded back into Postgres.
 *
 * Less frequent than the batch flush because it is a fixed cost per link, not
 * per click, and a slightly stale `clickCount` on a dashboard is harmless.
 */
const COUNTER_FLUSH_INTERVAL_MS = 10_000;

/**
 * The worker needs its own Redis connection.
 *
 * BullMQ puts a blocking `BRPOPLPUSH` on its connection while waiting for work,
 * which makes that connection unusable for anything else. Sharing the API's
 * client would deadlock every other Redis operation in the process.
 */
const workerConnection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null, // required by BullMQ for blocking commands
});

interface BufferedClick {
  data: ClickJobData;
  resolve: () => void;
  reject: (error: unknown) => void;
}

let buffer: BufferedClick[] = [];
let flushTimer: NodeJS.Timeout | null = null;

/** Maps a raw job payload to a database row, doing the parsing work here. */
function toClickRow(data: ClickJobData) {
  const ua = parseUserAgent(data.userAgent);

  return {
    urlId: data.urlId,
    clickedAt: new Date(data.clickedAt),
    ipHash: data.ipHash,
    country: data.country,
    // `?? null` because jobs enqueued by an API version predating city capture
    // may still be waiting in the queue when this worker version starts.
    city: data.city ?? null,
    referrer: normalizeReferrer(data.referrer),
    deviceType: ua.deviceType,
    browser: ua.browser,
    os: ua.os,
    isBot: ua.isBot,
  };
}

/**
 * Writes the buffered events and settles their jobs.
 *
 * The buffer is swapped out *before* the await, so events arriving during the
 * insert accumulate into the next batch rather than being lost or double-written.
 */
async function flush(): Promise<void> {
  if (buffer.length === 0) return;

  const batch = buffer;
  buffer = [];

  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  try {
    await prisma.click.createMany({ data: batch.map((item) => toClickRow(item.data)) });

    // Only now are the jobs acknowledged — the rows are committed.
    for (const item of batch) item.resolve();

    logger.debug({ count: batch.length }, 'click batch written');
  } catch (error) {
    logger.error({ err: error, count: batch.length }, 'click batch insert failed');

    // Rejecting returns each job to BullMQ, which retries it under the queue's
    // backoff policy. Nothing is silently dropped.
    for (const item of batch) item.reject(error);
  }
}

function scheduleFlush(): void {
  flushTimer ??= setTimeout(() => void flush(), BATCH_INTERVAL_MS);
}

const worker = new Worker<ClickJobData>(
  CLICK_QUEUE_NAME,
  async (job: Job<ClickJobData>) => {
    /**
     * The promise is intentionally left pending until `flush()` settles it.
     *
     * That is what ties job acknowledgement to the database commit rather than
     * to job receipt.
     */
    return new Promise<void>((resolve, reject) => {
      buffer.push({ data: job.data, resolve, reject });

      if (buffer.length >= BATCH_SIZE) {
        void flush();
      } else {
        scheduleFlush();
      }
    });
  },
  {
    connection: workerConnection,
    // Must match the producer's prefix, or the worker polls a queue nobody
    // writes to and silently processes nothing.
    prefix: QUEUE_PREFIX,
    /**
     * Concurrency must exceed BATCH_SIZE, or batching cannot happen: BullMQ will
     * not fetch more jobs than it has concurrency slots, so with concurrency 10
     * the buffer could never reach 100 and every flush would be timer-driven.
     */
    concurrency: BATCH_SIZE * 2,
  },
);

worker.on('ready', () => {
  logger.info({ queue: CLICK_QUEUE_NAME, batchSize: BATCH_SIZE }, 'click worker ready');
});

worker.on('failed', (job, error) => {
  logger.error({ err: error, jobId: job?.id, attempts: job?.attemptsMade }, 'click job failed');
});

/** Folds Redis click deltas back into the denormalised `urls.click_count`. */
const counterTimer = setInterval(() => {
  void flushPendingClickCounts().catch((error: unknown) => {
    logger.error({ err: error }, 'click counter flush failed');
  });
}, COUNTER_FLUSH_INTERVAL_MS);

/**
 * Background tasks — hourly maintenance and link previews — run from the same
 * process on their own queue. See `taskWorker.ts`; maintenance used to be a
 * `setInterval` here, which would have run once per replica.
 *
 * Top-level await is fine: this file is the process entrypoint, and a worker
 * that cannot register its schedule should fail at boot, visibly.
 */
const closeTaskWorker = await startTaskWorker();

/**
 * Warns, loudly, if Redis may evict queued jobs.
 *
 * Compose pins `--maxmemory-policy noeviction`, but a managed Redis (Railway,
 * Upstash, ElastiCache) arrives with whatever its provider chose. Under any
 * evicting policy, memory pressure silently deletes pending click events — no
 * error, no retry, just missing analytics — so this is checked once at boot,
 * where the log line will be seen. Some providers disable CONFIG entirely;
 * that is reported too, since the policy then cannot be verified.
 */
try {
  const [, policy] = await workerConnection.config('GET', 'maxmemory-policy');
  if (policy !== 'noeviction') {
    logger.error(
      { policy },
      'Redis maxmemory-policy is not noeviction — queued click events can be silently evicted',
    );
  }
} catch (error) {
  logger.warn({ err: error }, 'could not read Redis maxmemory-policy; verify it is noeviction');
}

/**
 * Graceful shutdown.
 *
 * Order matters and is the difference between clean and lossy: stop accepting
 * new jobs, flush what is already buffered, fold the counters back, then close
 * connections. Exiting without the flush would drop every buffered event.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'click worker shutting down');

  clearInterval(counterTimer);

  try {
    await closeTaskWorker();
    await worker.close();
    await flush();
    await flushPendingClickCounts();
  } catch (error) {
    logger.error({ err: error }, 'error during worker drain');
  }

  await workerConnection.quit();
  await disconnectDatabase();

  logger.info('click worker shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
