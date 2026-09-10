/**
 * Admin routes — platform moderation.
 *
 * ## Two guards, not one
 *
 * Every route below carries `authenticate()` *and* `authorize('ADMIN')`, and the
 * pairing is deliberate rather than redundant. `authenticate` answers "who are
 * you"; `authorize` answers "may you". Collapsing them into a single middleware
 * is the standard way this goes wrong: the combined check gets reused on a route
 * that only needed authentication, and quietly grants admin access to it.
 *
 * `authorize` also throws if it runs without `authenticate` having populated
 * `req.user`, so a route mounted with only the role check fails closed instead
 * of treating an anonymous caller as unrestricted.
 *
 * ## Why `sessionOnly`
 *
 * These routes reject API keys. A key is a long-lived bearer credential intended
 * for automation — pasted into scripts and CI config, rarely rotated — and
 * platform-wide moderation is not something a leaked key should ever be able to
 * reach. Requiring a real session means banning a link needs an interactive
 * login, the same reasoning that protects key management itself.
 */

import { Router } from 'express';
import { adminListUrlsQuerySchema, banUrlSchema, idParamSchema } from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { authenticate, authorize } from '../../middleware/authenticate.js';
import { adminController } from './admin.controller.js';

export const adminRoutes = Router();

/**
 * Applied to every route in this router rather than repeated per route.
 *
 * Router-level is the safer default here: a route added later inherits both
 * guards automatically, whereas a per-route list makes "forgot to add
 * authorize" a live possibility on every future edit.
 */
adminRoutes.use(authenticate({ sessionOnly: true }), authorize('ADMIN'));

/** GET /api/v1/admin/stats — system-wide counters. */
adminRoutes.get('/stats', adminController.stats);

/** GET /api/v1/admin/urls — every link, searchable by destination. */
adminRoutes.get('/urls', validate(adminListUrlsQuerySchema, 'query'), adminController.listUrls);

/** POST /api/v1/admin/urls/:id/ban — disable an abusive link. */
adminRoutes.post(
  '/urls/:id/ban',
  validate(idParamSchema, 'params'),
  validate(banUrlSchema, 'body'),
  adminController.ban,
);

/** POST /api/v1/admin/urls/:id/unban — restore one. */
adminRoutes.post(
  '/urls/:id/unban',
  validate(idParamSchema, 'params'),
  validate(banUrlSchema, 'body'),
  adminController.unban,
);
