/**
 * Authentication and authorization middleware.
 */

import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '@shortly/shared';
import { verifyAccessToken } from '../modules/auth/token.service.js';
import { apiKeyService } from '../modules/apiKeys/apiKey.service.js';
import { ForbiddenError, UnauthenticatedError } from '../common/errors.js';

/** Extracts a bearer token, or null when the header is absent or malformed. */
function extractBearerToken(req: Request): string | null {
  const header = req.get('authorization');
  if (!header) return null;

  const [scheme, token] = header.split(' ');
  // Case-insensitive: RFC 7235 defines the scheme as case-insensitive, and
  // clients do send "bearer".
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;

  return token;
}

interface AuthenticateOptions {
  /**
   * When true, a missing credential is allowed and the request proceeds
   * anonymously.
   *
   * This is what lets `POST /urls` serve both cases from one route: a signed-in
   * user's link gets attached to their account, an anonymous one does not.
   * Note an *invalid* credential still fails even when optional — presenting a
   * broken one is an error, not the same as presenting none.
   */
  optional?: boolean;

  /**
   * When true, only a JWT session is accepted; an API key is rejected.
   *
   * Used by the key-management routes. If a key could mint further keys, a
   * single leaked credential would become self-perpetuating — revoking it would
   * achieve nothing once it had issued replacements.
   */
  sessionOnly?: boolean;
}

/** Extracts an API key from `X-API-Key`, or from `Authorization: ApiKey <k>`. */
function extractApiKey(req: Request): string | null {
  const direct = req.get('x-api-key');
  if (direct) return direct;

  const header = req.get('authorization');
  const [scheme, token] = header?.split(' ') ?? [];
  if (scheme?.toLowerCase() === 'apikey' && token) return token;

  return null;
}

/**
 * Verifies the access token and populates `req.user`.
 *
 * Deliberately does **not** load the user from the database. The JWT already
 * carries the id and role, so a lookup on every request would add a query to
 * every authenticated call for information we already hold — and that query is
 * exactly the cost stateless tokens exist to avoid. Endpoints that need the full
 * record fetch it themselves.
 *
 * The trade-off is real and worth stating: a role change or account deletion
 * does not take effect until the access token expires (≤15 min). That bounded
 * staleness is the price of statelessness, and it is why the TTL is short.
 */
export function authenticate({ optional = false, sessionOnly = false }: AuthenticateOptions = {}) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    const apiKey = sessionOnly ? null : extractApiKey(req);

    if (!token && !apiKey) {
      if (optional) {
        next();
        return;
      }
      next(new UnauthenticatedError());
      return;
    }

    // JWT takes precedence: it is the cheaper check (no database round trip) and
    // the more common case.
    if (token) {
      try {
        const payload = verifyAccessToken(token);
        req.user = { id: payload.sub, role: payload.role };
        // Re-bind the request logger so every subsequent line names the actor.
        req.log = req.log.child({ userId: payload.sub });
        next();
      } catch (error) {
        // Propagates TokenExpiredError / TokenInvalidError as-is, so the client
        // can tell "refresh silently" from "log in again".
        next(error);
      }
      return;
    }

    /**
     * API key path.
     *
     * Unlike a JWT this *does* hit the database — a key must be revocable
     * immediately, and revocation requires looking up current state. That is the
     * deliberate trade: keys are long-lived, so instant revocation matters more
     * than saving a query.
     */
    void (async () => {
      try {
        const identity = await apiKeyService.verify(apiKey!);
        if (!identity) {
          next(new UnauthenticatedError('Invalid or revoked API key'));
          return;
        }

        req.user = { id: identity.userId, role: identity.role };
        req.log = req.log.child({ userId: identity.userId, auth: 'apiKey' });
        next();
      } catch (error) {
        next(error);
      }
    })();
  };
}

/**
 * Requires one of the given roles. Must run *after* `authenticate()`.
 *
 * @example
 *   router.delete('/urls/:id', authenticate(), authorize('ADMIN'), controller.remove);
 */
export function authorize(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      // A programming error — authorize() was mounted without authenticate().
      // Reported as 401 rather than 500 so the failure is closed, not open.
      next(new UnauthenticatedError());
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(new ForbiddenError());
      return;
    }

    next();
  };
}
