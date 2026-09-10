/**
 * Link routes.
 *
 * Each route reads as a pipeline: validate → auth → (rate limit) → controller.
 * Keeping that chain declarative means the guarantees on an endpoint are visible
 * in one line, rather than buried inside the handler.
 */

import { Router } from 'express';
import {
  bulkCreateUrlSchema,
  createUrlSchema,
  idParamSchema,
  listUrlsQuerySchema,
  qrQuerySchema,
  updateUrlSchema,
} from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { idempotency } from '../../middleware/idempotency.js';
import { urlController } from './url.controller.js';

export const urlRoutes = Router();

/**
 * POST /api/v1/urls — create a short link.
 *
 * `optional: true` is what lets one route serve both audiences: an anonymous
 * visitor can shorten a URL with no account, and a signed-in user's link is
 * attached to theirs. An *invalid* token still fails — presenting a broken
 * credential is an error, not the same as presenting none.
 *
 * `rateLimit` runs *after* authentication so it can key off identity: an
 * anonymous caller gets 10/hour by IP, a signed-in one 100/hour by user id.
 */
urlRoutes.post(
  '/',
  validate(createUrlSchema, 'body'),
  authenticate({ optional: true }),
  rateLimit('create'),
  /**
   * `Idempotency-Key` support, and its position in the chain is deliberate.
   *
   * After `validate`, so a malformed body is rejected before a key is claimed —
   * otherwise a client burns its key on a request that could never succeed.
   * After `authenticate`, so the stored record is scoped to the caller's
   * identity rather than shared across everyone. After `rateLimit`, so a retry
   * storm cannot be laundered into unlimited work by varying the key.
   */
  idempotency(),
  urlController.create,
);

/**
 * POST /api/v1/urls/bulk — create up to 100 links in one call.
 *
 * Registered before `/:id` so the literal path wins over the parameter.
 */
urlRoutes.post(
  '/bulk',
  validate(bulkCreateUrlSchema, 'body'),
  authenticate({ optional: true }),
  rateLimit('create'),
  /**
   * Bulk create benefits from this more than the single case, not less: a
   * timed-out retry of 100 links would otherwise produce up to 100 duplicates,
   * and the partial-success response shape makes reconciling them by hand
   * genuinely unpleasant.
   */
  idempotency(),
  urlController.createBulk,
);

/**
 * Everything below manages *existing* links and therefore requires a real
 * identity — there is no anonymous equivalent of "my links".
 *
 * Ownership is enforced in the service, not here. Authentication answers "who
 * are you"; only the service can answer "is this row yours", because that needs
 * the row.
 */
urlRoutes.get('/', authenticate(), validate(listUrlsQuerySchema, 'query'), urlController.list);

urlRoutes.get('/:id', authenticate(), validate(idParamSchema, 'params'), urlController.get);

urlRoutes.patch(
  '/:id',
  authenticate(),
  validate(idParamSchema, 'params'),
  validate(updateUrlSchema, 'body'),
  urlController.update,
);

urlRoutes.delete('/:id', authenticate(), validate(idParamSchema, 'params'), urlController.remove);

/** GET /api/v1/urls/:id/qr — PNG or SVG QR code for the short link. */
urlRoutes.get(
  '/:id/qr',
  authenticate(),
  validate(idParamSchema, 'params'),
  validate(qrQuerySchema, 'query'),
  urlController.qr,
);
