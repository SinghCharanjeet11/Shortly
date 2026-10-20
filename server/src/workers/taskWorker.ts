/**
 * The background-task consumer: scheduled maintenance and link previews.
 *
 * Started by the worker process (`clickWorker.ts`) alongside click ingestion,
 * rather than as a third process. Its load is small and bursty, and one more
 * long-lived container per deploy would cost more than it isolates.
 */

import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import {
  LINK_PREVIEW_JOB,
  MAINTENANCE_JOB,
  TASK_QUEUE_NAME,
  taskQueue,
  type LinkPreviewJobData,
} from '../queue/taskQueue.js';
import { QUEUE_PREFIX } from '../queue/clickQueue.js';
import { previewService } from '../modules/urls/preview.service.js';
import { runMaintenance } from './maintenance.js';
import { env } from '../config/env.js';
import { logger } from '../common/logger.js';

const MAINTENANCE_INTERVAL_MS = 3_600_000; // hourly

/**
 * Preview fetches are network-bound and can each take seconds, so a few run at
 * once. More would turn one user's bulk import into a burst of requests at
 * whichever site they were linking to.
 */
const TASK_CONCURRENCY = 4;

async function processTask(job: Job): Promise<unknown> {
  switch (job.name) {
    case MAINTENANCE_JOB:
      await runMaintenance();
      return undefined;

    case LINK_PREVIEW_JOB: {
      const { urlId } = job.data as LinkPreviewJobData;
      const outcome = await previewService.fill(urlId);
      logger.debug({ urlId, outcome }, 'link preview processed');
      return outcome;
    }

    default:
      // Fail loudly: an unknown name means a producer and this consumer disagree
      // about the contract, which a silent success would hide.
      throw new Error(`unknown task: ${job.name}`);
  }
}

/** Starts the consumer and registers the maintenance schedule. Returns a closer. */
export async function startTaskWorker(): Promise<() => Promise<void>> {
  // Its own connection, for the same reason as the click worker's: BullMQ holds
  // a blocking command on it while waiting for work.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker(TASK_QUEUE_NAME, processTask, {
    connection,
    prefix: QUEUE_PREFIX,
    concurrency: TASK_CONCURRENCY,
  });

  worker.on('failed', (job, error) => {
    logger.error({ err: error, jobId: job?.id, task: job?.name }, 'task failed');
  });

  /**
   * An upsert, keyed by id, so every replica can call it on boot and there is
   * still exactly one schedule — and BullMQ hands each tick to exactly one
   * worker. That is the guarantee the old per-process `setInterval` could not
   * give once there was more than one worker.
   */
  await taskQueue.upsertJobScheduler(
    MAINTENANCE_JOB,
    { every: MAINTENANCE_INTERVAL_MS },
    { name: MAINTENANCE_JOB, opts: { removeOnComplete: true, removeOnFail: 50 } },
  );

  /**
   * Plus one run shortly after boot, so a restart clears any backlog that built
   * up while the worker was down instead of waiting for the next tick. Every
   * maintenance task is idempotent, so a duplicate from a second replica booting
   * at the same moment is harmless.
   */
  await taskQueue.add(MAINTENANCE_JOB, {}, { delay: 10_000 });

  logger.info({ queue: TASK_QUEUE_NAME, concurrency: TASK_CONCURRENCY }, 'task worker ready');

  return async () => {
    await worker.close();
    await connection.quit();
  };
}
