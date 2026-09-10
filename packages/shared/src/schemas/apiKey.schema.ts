/**
 * API key contract.
 *
 * API keys exist so a script or backend service can call Shortly without going
 * through a browser login flow — there is no cookie to hold and no refresh cycle
 * to run. They are long-lived on purpose, which is exactly why they are stored
 * hashed and can be revoked individually.
 */

import { z } from 'zod';

export const MAX_API_KEY_NAME_LENGTH = 80;

/** Prefix on every issued key, so a leaked string is recognisable in a log or a
 *  public repository — secret scanners key off exactly this kind of marker. */
export const API_KEY_PREFIX = 'sk_shortly_';

export const createApiKeySchema = z.object({
  /** A human label ("CI pipeline", "my laptop"), so keys can be told apart. */
  name: z.string().trim().min(1, { error: 'Name is required' }).max(MAX_API_KEY_NAME_LENGTH),
});

/**
 * A key as listed back to its owner.
 *
 * `key` is absent by construction — the plaintext is shown once at creation and
 * never again, because only its hash is stored. Listing shows `keyPrefix` so a
 * user can identify which key is which without the secret being retrievable.
 */
export const apiKeyResponseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** First few characters, e.g. `sk_shortly_a1b2…`, for display only. */
  keyPrefix: z.string(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

/**
 * The creation response — the **only** time the plaintext key is ever returned.
 */
export const apiKeyCreatedSchema = apiKeyResponseSchema.extend({
  key: z.string(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
export type ApiKeyResponse = z.infer<typeof apiKeyResponseSchema>;
export type ApiKeyCreated = z.infer<typeof apiKeyCreatedSchema>;
