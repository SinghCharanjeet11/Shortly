/**
 * Link previews: fill in a link's title from its destination page.
 *
 * Runs in the worker, never on a request path. A page fetch takes anywhere from
 * 50 ms to the full 5-second budget, and no user creating a link should wait on
 * a third-party server to get their short code back.
 *
 * The favicon is deliberately not fetched. Rendering a third-party image in the
 * dashboard would tell every destination site the IP address of each person who
 * opens the dashboard, and would mean opening the SPA's CSP `img-src` to the
 * whole internet. A title carries most of the value with neither cost.
 */

import { urlRepository } from './url.repository.js';
import { fetchHtml, UnsafeDestinationError } from '../../utils/safeFetch.js';
import { extractTitle } from '../../utils/htmlMeta.js';
import { isAppError } from '../../common/errors.js';
import { logger } from '../../common/logger.js';

export type PreviewOutcome = 'updated' | 'skipped' | 'unavailable' | 'refused';

export const previewService = {
  async fill(urlId: string): Promise<PreviewOutcome> {
    const url = await urlRepository.findById(urlId);

    // Deleted, or titled by its owner in the meantime — nothing to do.
    if (!url || url.deletedAt || url.title !== null) return 'skipped';

    let html: string | null;
    try {
      html = (await fetchHtml(url.originalUrl))?.html ?? null;
    } catch (error) {
      /**
       * A destination that now resolves privately passed validation at creation
       * and changed afterwards — the rebinding pattern. It is logged as a
       * security event and NOT retried: retrying is exactly what an attacker
       * timing a DNS flip would want.
       */
      if (error instanceof UnsafeDestinationError || isAppError(error)) {
        logger.warn({ urlId, err: error }, 'link preview refused: destination is not public');
        return 'refused';
      }
      // Timeouts, resets, TLS failures: ordinary network weather. Rethrown so
      // BullMQ's single retry gets a chance.
      throw error;
    }

    const title = html === null ? null : extractTitle(html);
    if (!title) return 'unavailable';

    return (await urlRepository.setTitleIfEmpty(urlId, title)) ? 'updated' : 'skipped';
  },
};
