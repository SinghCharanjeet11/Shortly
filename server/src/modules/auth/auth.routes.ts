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
import {
  changePasswordSchema,
  deleteAccountSchema,
  loginSchema,
  registerSchema,
} from '@shortly/shared';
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

/**
 * Account self-service. All three are session-only: an API key is a credential
 * for managing *links*, and must never be able to change the password, read out
 * the whole account, or erase it. The two that check a password also carry the
 * `auth` rate limit, since each is otherwise a password-guessing oracle for
 * anyone holding a stolen session.
 */
authRoutes.post(
  '/me/password',
  authenticate({ sessionOnly: true }),
  rateLimit('auth'),
  validate(changePasswordSchema, 'body'),
  authController.changePassword,
);

authRoutes.get('/me/export', authenticate({ sessionOnly: true }), authController.exportAccount);

authRoutes.delete(
  '/me',
  authenticate({ sessionOnly: true }),
  rateLimit('auth'),
  validate(deleteAccountSchema, 'body'),
  authController.deleteAccount,
);
