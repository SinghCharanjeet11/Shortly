/**
 * HTTP adapter for authentication.
 *
 * This layer owns one thing the service does not: the cookie. The service
 * returns a raw refresh token and stays transport-agnostic; deciding that it
 * travels as an httpOnly cookie rather than in the response body is an HTTP
 * concern, and it lives here.
 */

import type { Request, Response } from 'express';
import type { AuthResponse, LoginInput, RegisterInput } from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendCreated, sendSuccess } from '../../common/apiResponse.js';
import { hashIp } from '../../utils/hash.js';
import { authService, type AuthResult, type SessionContext } from './auth.service.js';
import { REFRESH_COOKIE_NAME, refreshCookieOptions } from './token.service.js';
import { UnauthenticatedError } from '../../common/errors.js';

/** Session metadata, so a user can recognise their own devices later. */
function sessionContext(req: Request): SessionContext {
  return {
    userAgent: req.get('user-agent') ?? null,
    // Hashed, never raw — the same privacy rule that applies to click analytics.
    ipHash: req.ip ? hashIp(req.ip) : null,
  };
}

/**
 * Sets the refresh cookie and returns the body-safe part of the result.
 *
 * The split is the security boundary: `refreshToken` is destructured out and
 * goes into an httpOnly cookie, so it is structurally impossible for it to end
 * up in the JSON body where JavaScript — and therefore any XSS payload — could
 * read it.
 */
function applyAuthResult(res: Response, result: AuthResult): AuthResponse {
  const { refreshToken, ...body } = result;
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, refreshCookieOptions());
  return body;
}

export const authController = {
  /** POST /api/v1/auth/register */
  register: async (req: Request, res: Response): Promise<void> => {
    const input = getValidated<RegisterInput>(req, 'body');
    const result = await authService.register(input, sessionContext(req));
    sendCreated(res, applyAuthResult(res, result));
  },

  /** POST /api/v1/auth/login */
  login: async (req: Request, res: Response): Promise<void> => {
    const input = getValidated<LoginInput>(req, 'body');
    const result = await authService.login(input, sessionContext(req));
    sendSuccess(res, applyAuthResult(res, result));
  },

  /**
   * POST /api/v1/auth/refresh
   *
   * Takes no body: the token arrives in the cookie the browser sends
   * automatically. That is what makes it unreadable to client-side JavaScript.
   */
  refresh: async (req: Request, res: Response): Promise<void> => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof token !== 'string' || !token) {
      throw new UnauthenticatedError('No refresh token provided');
    }

    const result = await authService.refresh(token, sessionContext(req));
    sendSuccess(res, applyAuthResult(res, result));
  },

  /** POST /api/v1/auth/logout */
  logout: async (req: Request, res: Response): Promise<void> => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
    await authService.logout(typeof token === 'string' ? token : undefined);

    /**
     * Clearing must use the same path and options the cookie was set with, or
     * the browser treats it as a different cookie and leaves the original in
     * place — a logout that appears to work but does not.
     */
    const { maxAge: _maxAge, ...clearOptions } = refreshCookieOptions();
    res.clearCookie(REFRESH_COOKIE_NAME, clearOptions);

    sendSuccess(res, { message: 'Logged out' });
  },

  /** GET /api/v1/auth/me */
  me: async (req: Request, res: Response): Promise<void> => {
    // `authenticate()` guarantees req.user here; the check satisfies the type
    // and fails closed if the middleware is ever mis-mounted.
    if (!req.user) throw new UnauthenticatedError();

    const user = await authService.getCurrentUser(req.user.id);
    sendSuccess(res, user);
  },
};
