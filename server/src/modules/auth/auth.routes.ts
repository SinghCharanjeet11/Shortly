/**
 * Authentication routes.
 *
 * Login and registration carry the tightest rate limit in the application
 * (5 per 15 minutes per IP). They are the credential-stuffing target, and the
 * limit is also the real mitigation for the user enumeration that registration
 * unavoidably permits — a duplicate-email response is only useful to an attacker
 * who can send thousands of them.
 */

import { Router } from 'express';
import { loginSchema, registerSchema } from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { authController } from './auth.controller.js';

export const authRoutes = Router();

authRoutes.post(
  '/register',
  rateLimit('auth'),
  validate(registerSchema, 'body'),
  authController.register,
);

authRoutes.post('/login', rateLimit('auth'), validate(loginSchema, 'body'), authController.login);

/**
 * Refresh is deliberately NOT rate-limited by the `auth` tier.
 *
 * A legitimate client refreshes every 15 minutes, and a user with several tabs
 * open would trip a 5-per-15-minutes limit through entirely normal use. The
 * abuse case it might guard against is already handled far more decisively by
 * reuse detection: replaying a stolen token revokes every session immediately.
 */
authRoutes.post('/refresh', authController.refresh);
authRoutes.post('/logout', authController.logout);

authRoutes.get('/me', authenticate(), authController.me);
