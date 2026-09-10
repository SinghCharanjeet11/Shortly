/**
 * Authentication business logic.
 */

// No `UserRole` import needed: Prisma generates the enum from the same schema,
// so `user.role` is already exactly the shared union type. That the casts were
// redundant is a small proof the contract and the database agree.
import type { LoginInput, PublicUser, RegisterInput } from '@shortly/shared';
import type { User } from '../../generated/prisma/client.js';
import { authRepository } from './auth.repository.js';
import { getDummyHash, hashPassword, verifyPassword } from '../../utils/password.js';
import { hashToken } from '../../utils/hash.js';
import { durationToMs, generateRefreshToken, signAccessToken } from './token.service.js';
import {
  EmailTakenError,
  InvalidCredentialsError,
  TokenInvalidError,
  UnauthenticatedError,
} from '../../common/errors.js';
import { env } from '../../config/env.js';
import { logger } from '../../common/logger.js';

/**
 * Strips a user row to its public shape.
 *
 * As with links, the security property is what is *missing*: `passwordHash`
 * cannot leak through a response, because it is never copied in. A new sensitive
 * column has to be added here deliberately to become visible.
 */
export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt.toISOString(),
  };
}

/** What a successful auth produces: a body payload plus a cookie value. */
export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  expiresIn: number;
  /** Raw refresh token — set as an httpOnly cookie, never placed in the body. */
  refreshToken: string;
}

/** Context recorded against a session, so a user can recognise their devices. */
export interface SessionContext {
  userAgent?: string | null;
  ipHash?: string | null;
}

/** Issues an access token and a fresh refresh-token session. */
async function issueTokens(user: User, context: SessionContext): Promise<AuthResult> {
  const accessToken = signAccessToken(user.id, user.role);
  const { token: refreshToken, tokenHash } = generateRefreshToken();

  await authRepository.createRefreshToken({
    userId: user.id,
    tokenHash,
    expiresAt: new Date(Date.now() + durationToMs(env.JWT_REFRESH_TTL)),
    userAgent: context.userAgent ?? null,
    ipHash: context.ipHash ?? null,
  });

  return {
    user: toPublicUser(user),
    accessToken,
    // Seconds, so the client can refresh pre-emptively rather than waiting for
    // a 401 and retrying.
    expiresIn: Math.floor(durationToMs(env.JWT_ACCESS_TTL) / 1000),
    refreshToken,
  };
}

export const authService = {
  async register(input: RegisterInput, context: SessionContext): Promise<AuthResult> {
    const existing = await authRepository.findUserByEmail(input.email);
    if (existing) {
      /**
       * Registration necessarily leaks whether an address is taken — there is no
       * way to accept a duplicate signup silently and still be usable. Login and
       * password-reset are where enumeration is actually prevented; the mitigation
       * for this endpoint is rate limiting (Phase 5), not a vague message.
       */
      throw new EmailTakenError();
    }

    const passwordHash = await hashPassword(input.password);
    const user = await authRepository.createUser({
      email: input.email,
      passwordHash,
      name: input.name,
    });

    logger.info({ userId: user.id }, 'user registered');
    return issueTokens(user, context);
  },

  async login(input: LoginInput, context: SessionContext): Promise<AuthResult> {
    const user = await authRepository.findUserByEmail(input.email);

    /**
     * Timing equalisation.
     *
     * If we returned early on "no such user", that path would take ~1ms while a
     * wrong password takes ~95ms. The gap is trivially measurable and turns this
     * endpoint into a user-enumeration oracle. Verifying against a dummy hash
     * makes both paths cost the same.
     */
    if (!user) {
      await verifyPassword(await getDummyHash(), input.password);
      throw new InvalidCredentialsError();
    }

    const valid = await verifyPassword(user.passwordHash, input.password);
    if (!valid) {
      logger.warn({ userId: user.id }, 'failed login attempt');
      throw new InvalidCredentialsError();
    }

    logger.info({ userId: user.id }, 'user logged in');
    return issueTokens(user, context);
  },

  /**
   * Exchanges a refresh token for a new token pair.
   *
   * This is where theft is detected — see the header comment in
   * `token.service.ts` for the full reasoning.
   */
  async refresh(rawToken: string, context: SessionContext): Promise<AuthResult> {
    const tokenHash = hashToken(rawToken);
    const stored = await authRepository.findRefreshTokenByHash(tokenHash);

    if (!stored) {
      throw new TokenInvalidError('Invalid refresh token');
    }

    /**
     * A revoked token was just presented.
     *
     * Rotation guarantees each token is used at most once, so this can only mean
     * one thing: someone is replaying a token that was already consumed — i.e. a
     * copy exists. We cannot distinguish the attacker's session from the
     * victim's, so every session for this user is terminated and the password
     * becomes the only way back in.
     *
     * This is the entire payoff of rotation. Without it, a stolen refresh token
     * grants indefinite access and nothing ever notices.
     */
    if (stored.revokedAt) {
      const revokedCount = await authRepository.revokeAllUserTokens(stored.userId);
      logger.error(
        { userId: stored.userId, tokenId: stored.id, revokedCount },
        'refresh token reuse detected — all sessions revoked (possible token theft)',
      );
      throw new TokenInvalidError('Session revoked for security reasons. Please log in again.');
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new TokenInvalidError('Your session has expired. Please log in again.');
    }

    const user = await authRepository.findUserById(stored.userId);
    if (!user) {
      // The account was deleted while a session was live.
      throw new TokenInvalidError('Invalid refresh token');
    }

    // Rotate: consume this token and issue its replacement atomically.
    const { token: nextToken, tokenHash: nextHash } = generateRefreshToken();
    await authRepository.rotateRefreshToken(stored.id, {
      userId: user.id,
      tokenHash: nextHash,
      expiresAt: new Date(Date.now() + durationToMs(env.JWT_REFRESH_TTL)),
      userAgent: context.userAgent ?? null,
      ipHash: context.ipHash ?? null,
    });

    return {
      user: toPublicUser(user),
      accessToken: signAccessToken(user.id, user.role),
      expiresIn: Math.floor(durationToMs(env.JWT_ACCESS_TTL) / 1000),
      refreshToken: nextToken,
    };
  },

  /**
   * Revokes a single session.
   *
   * Never errors on an unknown or already-revoked token: logout must be
   * idempotent. A user clicking "log out" twice, or with a stale cookie, should
   * end up logged out — not staring at an error.
   */
  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;

    const stored = await authRepository.findRefreshTokenByHash(hashToken(rawToken));
    if (stored && !stored.revokedAt) {
      await authRepository.revokeRefreshToken(stored.id);
      logger.info({ userId: stored.userId }, 'user logged out');
    }
  },

  async getCurrentUser(userId: string): Promise<PublicUser> {
    const user = await authRepository.findUserById(userId);
    if (!user) throw new UnauthenticatedError('Account no longer exists');
    return toPublicUser(user);
  },
};
