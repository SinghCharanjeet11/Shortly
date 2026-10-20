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

  /**
   * Replaces the password and ends every existing session, atomically.
   *
   * The two belong in one transaction: a password change is very often the
   * response to a suspected compromise, and a new password that leaves the
   * attacker's refresh token alive would fix nothing.
   */
  async updatePasswordAndRevokeSessions(userId: string, passwordHash: string): Promise<void> {
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
  },

  /**
   * Everything held about one account, for a data export.
   *
   * `select` rather than whole rows, so the credential hashes are never even
   * loaded into memory on this path — the export cannot leak what it never read.
   * Soft-deleted links are included: the user deleted them from the dashboard,
   * but we still hold them, and an export has to be honest about that.
   */
  async findExportData(userId: string) {
    return prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        emailVerified: true,
        createdAt: true,
        urls: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            shortCode: true,
            originalUrl: true,
            title: true,
            isActive: true,
            passwordHash: true,
            expiresAt: true,
            maxClicks: true,
            clickCount: true,
            createdAt: true,
            deletedAt: true,
          },
        },
        refreshTokens: {
          orderBy: { createdAt: 'asc' },
          select: { userAgent: true, createdAt: true, expiresAt: true, revokedAt: true },
        },
        apiKeys: {
          orderBy: { createdAt: 'asc' },
          select: {
            name: true,
            keyPrefix: true,
            createdAt: true,
            lastUsedAt: true,
            revokedAt: true,
          },
        },
      },
    });
  },

  /**
   * Hard-deletes an account and returns the short codes it owned.
   *
   * The cascade in the schema removes links, their clicks, API keys and
   * sessions in the same statement. The codes are returned so the caller can
   * evict them from the redirect cache — otherwise erased links would keep
   * resolving until their TTL lapsed.
   */
  async deleteUser(userId: string): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
      const urls = await tx.url.findMany({ where: { userId }, select: { shortCode: true } });
      await tx.user.delete({ where: { id: userId } });
      return urls.map((url) => url.shortCode);
    });
  },
};
