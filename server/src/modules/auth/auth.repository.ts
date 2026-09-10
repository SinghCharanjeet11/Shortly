/**
 * Data access for users and refresh-token sessions.
 */

import type { RefreshToken, User } from '../../generated/prisma/client.js';
import { prisma } from '../../db/prisma.js';

export interface CreateUserData {
  email: string;
  passwordHash: string;
  name: string;
}

export interface CreateRefreshTokenData {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  userAgent?: string | null;
  ipHash?: string | null;
}

export const authRepository = {
  async findUserByEmail(email: string): Promise<User | null> {
    // Email is stored already lowercased (see `emailSchema`), so a plain
    // equality match is genuinely case-insensitive.
    return prisma.user.findUnique({ where: { email } });
  },

  async findUserById(id: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { id } });
  },

  async createUser(data: CreateUserData): Promise<User> {
    return prisma.user.create({ data });
  },

  async createRefreshToken(data: CreateRefreshTokenData): Promise<RefreshToken> {
    return prisma.refreshToken.create({ data });
  },

  /**
   * Looks up a refresh token by hash.
   *
   * Returns revoked tokens too, and that is the whole point: a *revoked* token
   * being presented is the signal that a stolen token is being replayed. A query
   * that filtered them out would silently discard the evidence.
   */
  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshToken | null> {
    return prisma.refreshToken.findUnique({ where: { tokenHash } });
  },

  /**
   * Atomically consumes one token and issues its replacement.
   *
   * Wrapped in a transaction because the two writes must not be separable. If
   * the revoke succeeded and the insert failed, the user would be logged out by
   * a transient database error; if the insert succeeded and the revoke failed,
   * two live tokens would exist and rotation would no longer detect anything.
   */
  async rotateRefreshToken(
    oldTokenId: string,
    next: CreateRefreshTokenData,
  ): Promise<RefreshToken> {
    return prisma.$transaction(async (tx) => {
      const created = await tx.refreshToken.create({ data: next });

      await tx.refreshToken.update({
        where: { id: oldTokenId },
        data: { revokedAt: new Date(), replacedById: created.id },
      });

      return created;
    });
  },

  async revokeRefreshToken(id: string): Promise<void> {
    await prisma.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
  },

  /**
   * Revokes every live session for a user.
   *
   * The response to detected token theft: we cannot tell the attacker's session
   * from the victim's, so both are terminated and the password becomes the only
   * way back in.
   */
  async revokeAllUserTokens(userId: string): Promise<number> {
    const result = await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  },
};
