/**
 * Redirect routes.
 *
 * Mounted at the application root (`GET /:code`) rather than under a prefix,
 * because every character in the path is a character the user has to share.
 * `shortly.io/aB3xK9p` beats `shortly.io/r/aB3xK9p`.
 *
 * The cost of that choice is that this route shadows any single-segment path.
 * Two things contain it:
 *   • it is registered LAST, after /api, /health, /ready and /metrics;
 *   • `RESERVED_SHORT_CODES` blocks those names from being claimed as aliases.
 *
 * Both are required. Registration order protects the routes that exist; the
 * reserved list protects the routes we have not written yet.
 */

import { Router } from 'express';
import { unlockUrlSchema } from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { redirectController } from './redirect.controller.js';

export const redirectRoutes = Router();

/**
 * Plain `:code` parameters, with the shape check done in the controller.
 *
 * Express 4 allowed an inline pattern — `/:code([A-Za-z0-9_-]{1,32})` — but
 * Express 5 moved to path-to-regexp v8, which removed that syntax and now throws
 * `Unexpected ( at index 6` at registration time. The constraint therefore lives
 * in the controller, where it also produces a proper 404 through the normal
 * error pipeline instead of a bare route miss.
 */

// Registered before the bare `/:code` so the two-segment path wins.
//
// Rate limited on the login tier: each request is a password guess, and
// without a limit a protected link could be brute-forced at whatever rate
// Argon2id allows. Mounted before validation so malformed guesses count too.
redirectRoutes.post(
  '/:code/unlock',
  rateLimit('auth'),
  validate(unlockUrlSchema, 'body'),
  redirectController.unlock,
);

redirectRoutes.get('/:code', redirectController.redirect);
