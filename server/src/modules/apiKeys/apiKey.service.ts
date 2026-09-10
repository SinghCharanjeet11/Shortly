/**
 * API key issuance and verification.
 *
 * ## Why keys are hashed, not encrypted
 *
 * We never need to *read* a key back — only to check whether a presented one
 * matches. That makes hashing strictly better than encryption: there is no
 * decryption key to protect, and a stolen database yields nothing usable.
 *
 * ## Why sha256 and not argon2
 *
 * Argon2 is deliberately slow, which is right for passwords because humans pick
 * guessable ones. An API key is 32 bytes of CSPRNG output — it cannot be guessed
 * at all. Paying ~95ms per verification would add that latency to *every*
 * authenticated API call to defend against an attack that is already impossible.
 * A peppered sha256 is the correct tool for a high-entropy secret.
 */

import { randomBytes } from 'node:crypto';
import { API_KEY_PREFIX, type ApiKeyCreated, type ApiKeyResponse } from '@shortly/shared';
import type { ApiKey } from '../../generated/prisma/client.js';
import { prisma } from '../../db/prisma.js';
import { hashToken } from '../../utils/hash.js';
import { NotFoundError } from '../../common/errors.js';
import { logger } from '../../common/logger.js';

/** Characters of the key kept in the clear, purely so the UI can label it. */
const DISPLAY_PREFIX_LENGTH = 12;

function toApiKeyResponse(key: ApiKey): ApiKeyResponse {
  return {
    id: key.id,
    name: key.name,
    keyPrefix: key.keyPrefix,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}

export const apiKeyService = {
  /**
   * Issues a key. The plaintext is returned **once** and never recoverable.
   */
  create: async (userId: string, name: string): Promise<ApiKeyCreated> => {
    // 32 bytes = 256 bits. base64url so the key is safe in a header, a shell
    // command and a URL without escaping.
    const secret = randomBytes(32).toString('base64url');
    const key = `${API_KEY_PREFIX}${secret}`;

    const created = await prisma.apiKey.create({
      data: {
        userId,
        name,
        keyHash: hashToken(key),
        keyPrefix: key.slice(0, DISPLAY_PREFIX_LENGTH),
      },
    });

    logger.info({ userId, apiKeyId: created.id }, 'api key created');

    return { ...toApiKeyResponse(created), key };
  },

  list: async (userId: string): Promise<ApiKeyResponse[]> => {
    const keys = await prisma.apiKey.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return keys.map(toApiKeyResponse);
  },

  /**
   * Revokes a key.
   *
   * Revoked rather than deleted, so the audit trail survives — "when was this
   * key active, and when did we turn it off" is exactly the question asked
   * after an incident.
   *
   * Scoped by `userId` in the same query rather than fetch-then-check, so one
   * user cannot revoke another's key even by guessing an id.
   */
  revoke: async (userId: string, keyId: string): Promise<void> => {
    const result = await prisma.apiKey.updateMany({
      where: { id: keyId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    // 404, not 403 — consistent with links: never confirm that a resource
    // exists to someone who does not own it.
    if (result.count === 0) throw new NotFoundError('API key not found');

    logger.info({ userId, apiKeyId: keyId }, 'api key revoked');
  },

  /**
   * Verifies a presented key and returns its owner.
   *
   * Returns null for anything invalid, revoked, or unknown — the caller turns
   * that into a 401 without learning which of the three it was.
   */
  verify: async (rawKey: string): Promise<{ userId: string; role: 'USER' | 'ADMIN' } | null> => {
    // Cheap shape check before hitting the database, so malformed input costs
    // nothing.
    if (!rawKey.startsWith(API_KEY_PREFIX)) return null;

    const record = await prisma.apiKey.findUnique({
      where: { keyHash: hashToken(rawKey) },
      include: { user: { select: { id: true, role: true } } },
    });

    if (!record || record.revokedAt !== null) return null;

    /**
     * `lastUsedAt` is updated fire-and-forget.
     *
     * Awaiting it would put a write on every authenticated API request purely to
     * maintain a display field. A slightly stale timestamp is a fine trade for
     * keeping that write off the request path.
     */
    void prisma.apiKey
      .update({ where: { id: record.id }, data: { lastUsedAt: new Date() } })
      .catch((error: unknown) => {
        logger.warn({ err: error, apiKeyId: record.id }, 'failed to update api key lastUsedAt');
      });

    return { userId: record.user.id, role: record.user.role };
  },
};
