/**
 * The background-task queue — producer side.
 *
 * Separate from the click queue because the two have nothing in common except
 * Redis. Clicks are tiny, numerous and batched; tasks are few, slow (a preview
 * fetch can take seconds) and processed one at a time. Sharing a queue would
 * put a 5-second page fetch in front of a hundred click inserts.
 *
 * Two kinds of job run here:
 *
 *   • `maintenance` — scheduled hourly through a BullMQ job scheduler, which
 *     guarantees one execution per interval however many worker replicas are
 *     running. A plain `setInterval` in each worker would run it once *per
 *     replica*.
 *   • `link-preview` — enqueued when a signed-in user creates a link without a
 *     title, so the worker can fetch the page and fill one in.
 */

import { Queue } from 'bullmq';
import { redis } from '../redis/client.js';
import { QUEUE_PREFIX } from './clickQueue.js';
import { env } from '../config/env.js';
import { logger } from '../common/logger.js';

export const TASK_QUEUE_NAME = 'tasks';

export const MAINTENANCE_JOB = 'maintenance';
export const LINK_PREVIEW_JOB = 'link-preview';

export interface LinkPreviewJobData {
  urlId: string;
}

export const taskQueue = new Queue(TASK_QUEUE_NAME, {
  connection: redis,
  prefix: QUEUE_PREFIX,
  defaultJobOptions: {
    // One retry. A preview that fails twice is a site that does not want to be
    // fetched, and hammering it would be rude rather than persistent.
    attempts: 2,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: true,
    removeOnFail: 500,
  },
});

/**
 * Asks the worker to fill in a link's title. **Never awaited** by the caller.
 *
 * The job id is derived from the link, so a retried create (or an idempotent
 * replay) cannot queue the same fetch twice. BullMQ rejects `:` in custom ids,
 * hence the hyphen.
 */
export function enqueueLinkPreview(urlId: string): void {
  if (!env.LINK_PREVIEW_ENABLED) return;

  void taskQueue
    .add(LINK_PREVIEW_JOB, { urlId } satisfies LinkPreviewJobData, { jobId: `preview-${urlId}` })
    .catch((error: unknown) => {
      // A missing preview is cosmetic; it must never fail link creation.
      logger.warn({ err: error, urlId }, 'failed to enqueue link preview');
    });
}
