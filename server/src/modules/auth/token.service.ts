/**
 * Token issuance, rotation, and theft detection.
 *
 * ## The two-token design
 *
 * **Access token** — a short-lived (15 min) signed JWT held in memory by the
 * client and sent as `Authorization: Bearer`. Stateless, so verifying it costs
 * no database round-trip, which is what lets the API scale horizontally. The
 * price of statelessness is that it cannot be revoked, which is precisely why
 * it expires quickly.
 *
 * **Refresh token** — a long-lived (7 day) *opaque random string*, stored as a
 * hash in the database and delivered as an httpOnly cookie. Deliberately not a
 * JWT: the entire point is that it must be revocable, and revocation requires
 * server state anyway, so a signature would add nothing but a second secret to
 * leak.
 *
 * ## Rotation and reuse detection
 *
 * Every refresh consumes its token and issues a new one, linked to its
 * predecessor via `replacedById`. That chain is what makes theft *detectable*:
 *
 *   1. Attacker steals refresh token R1 and uses it → gets R2, R1 revoked.
 *   2. The real user later presents R1 (they never saw R2).
 *   3. R1 is already revoked → **only a replay can produce this**.
 *   4. We revoke the entire chain, forcing everyone back to a password login.
 *
 * Without rotation, a stolen refresh token grants indefinite access and nothing
 * ever notices. With it, the attacker's own success is what exposes them.
 */

import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { UserRole } from '@shortly/shared';
import { env } from '../../config/env.js';
import { hashToken } from '../../utils/hash.js';
import { TokenExpiredError, TokenInvalidError } from '../../common/errors.js';

/** Claims carried by an access token. */
export interface AccessTokenPayload {
  /** Subject — the user id. `sub` is the registered JWT claim name. */
  sub: string;
  role: UserRole;
  /**
   * Guards against token-type confusion. Even though refresh tokens are not
   * JWTs today, asserting the type means a future signed token of another kind
   * can never be replayed here.
   */
  type: 'access';
}

/**
 * Converts a duration string (`15m`, `7d`) to milliseconds.
 *
 * Needed because `jsonwebtoken` accepts the string form but a cookie's `maxAge`
 * requires milliseconds. The format is already validated at boot by `env.ts`,
 * so the shape is guaranteed by the time this runs.
 */
export function durationToMs(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration);
  if (!match) throw new Error(`Invalid duration: ${duration}`);

  const value = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  const multipliers = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
  return value * multipliers[unit];
}

/** Signs a short-lived access token. */
export function signAccessToken(userId: string, role: UserRole): string {
  const payload: AccessTokenPayload = { sub: userId, role, type: 'access' };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL,
    // Binding issuer and audience means a token minted by some other service
    // sharing this secret cannot be replayed against us.
    issuer: 'shortly',
    audience: 'shortly-api',
  } as jwt.SignOptions);
}

/**
 * Verifies an access token.
 *
 * Distinguishes expiry from invalidity on purpose: a client seeing
 * `TOKEN_EXPIRED` knows to refresh silently, whereas `TOKEN_INVALID` means the
 * token is forged or corrupt and the user must log in again. Collapsing both
 * into one error would force a full re-login every fifteen minutes.
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: 'shortly',
      audience: 'shortly-api',
      // Pinning the algorithm is essential. Without it a forged token could
      // declare `alg: none`, or swap HS256 for RS256, to bypass verification
      // entirely — the classic JWT algorithm-confusion attack.
      algorithms: ['HS256'],
    });

    // Bracket access because `JwtPayload` carries an index signature for custom
    // claims — `noPropertyAccessFromIndexSignature` requires it, and the rule is
    // earning its keep: it makes clear this claim is unverified attacker-supplied
    // data until we check it.
    if (typeof decoded === 'string' || decoded['type'] !== 'access') {
      throw new TokenInvalidError();
    }

    return decoded as unknown as AccessTokenPayload;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) throw new TokenExpiredError();
    if (error instanceof TokenInvalidError) throw error;
    throw new TokenInvalidError();
  }
}

/**
 * Generates a refresh token and the hash to store for it.
 *
 * 48 bytes = 384 bits of entropy, which is unguessable by any margin that
 * matters. Only the hash is persisted, so a database dump yields nothing an
 * attacker can present.
 */
export function generateRefreshToken(): { token: string; tokenHash: string } {
  const token = randomBytes(48).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

/** Cookie options for the refresh token. */
export function refreshCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'strict';
  path: string;
  maxAge: number;
} {
  return {
    /** Unreadable from JavaScript, so an XSS payload cannot exfiltrate it. */
    httpOnly: true,
    /**
     * HTTPS-only in production. Not in development, because a `Secure` cookie is
     * silently dropped over plain http://localhost and login would appear to
     * succeed while never persisting a session.
     */
    secure: env.NODE_ENV === 'production',
    /** Not sent on cross-site requests at all — this is the CSRF defence. */
    sameSite: 'strict',
    /**
     * Scoped to the auth routes. The browser then never attaches this cookie to
     * ordinary API calls, so its exposure is limited to the three endpoints that
     * actually need it.
     */
    path: '/api/v1/auth',
    maxAge: durationToMs(env.JWT_REFRESH_TTL),
  };
}

export const REFRESH_COOKIE_NAME = 'shortly_refresh';

/**
 * A readable companion to the refresh cookie that says only "a session exists".
 *
 * The refresh cookie is httpOnly, so the SPA cannot tell whether one is present
 * and has to call `/auth/refresh` on every boot to find out. For an anonymous
 * visitor — most landing-page traffic — that is a guaranteed 401: a wasted
 * round trip and a console error on every first visit. With this hint absent,
 * the client skips the call.
 *
 * It carries no secret (the value is a constant) and grants nothing; it can
 * only cause a refresh attempt, which the real cookie then authorises or not.
 * Set and cleared everywhere the refresh cookie is.
 */
export const SESSION_HINT_COOKIE_NAME = 'shortly_session';

export function sessionHintCookieOptions(): {
  httpOnly: false;
  secure: boolean;
  sameSite: 'strict';
  path: string;
  maxAge: number;
} {
  const { secure, sameSite, maxAge } = refreshCookieOptions();
  // Path `/`, not `/api/v1/auth`: the SPA reads it from `document.cookie` on
  // pages like `/dashboard`, where an auth-scoped cookie would be invisible.
  return { httpOnly: false, secure, sameSite, path: '/', maxAge };
}
