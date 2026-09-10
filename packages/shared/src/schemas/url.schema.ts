/**
 * The link contract — creating, updating, listing and returning short links.
 *
 * Scope note: the checks here are *syntactic* (shape, length, character set).
 * They run identically in the browser and on the server. The *semantic* checks
 * that can only run server-side — DNS resolution and private-IP blocking (SSRF),
 * reserved-alias collisions, ownership — live in the server's URL validator and
 * service layer. Keeping that split explicit is what stops the client from
 * appearing to guarantee something it cannot.
 */

import { z } from 'zod';
import {
  CUSTOM_ALIAS_PATTERN,
  MAX_BULK_URLS,
  MAX_CUSTOM_ALIAS_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_URL_LENGTH,
  MIN_CUSTOM_ALIAS_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../constants.js';
import { futureDatetimeSchema, paginationSchema, sortOrderSchema } from './common.schema.js';

/**
 * A destination URL.
 *
 * The protocol allowlist is a security control, not a formatting preference:
 * without it a user could shorten `javascript:...` (stored XSS on click) or
 * `file:///etc/passwd`. Only http and https are ever redirect targets.
 */
export const destinationUrlSchema = z
  .string()
  // Trim first, via .pipe(), for the same reason as emailSchema: a format schema
  // validates before chained transforms run, so `z.url().trim()` would reject a
  // pasted URL with a trailing space instead of cleaning it up.
  .trim()
  .pipe(
    z
      .url({
        // Zod parses the URL and matches this pattern against its scheme. The
        // anchors are load-bearing — an unanchored `/https?/` also matches
        // `javascript:https`, handing us a stored-XSS payload on click.
        protocol: /^https?$/,
        error: 'Enter a valid http:// or https:// URL',
      })
      .max(MAX_URL_LENGTH, { error: `URL must be at most ${MAX_URL_LENGTH} characters` }),
  );

/** A user-chosen alias. Reserved-word and uniqueness checks happen server-side. */
export const customAliasSchema = z
  .string()
  .trim()
  .min(MIN_CUSTOM_ALIAS_LENGTH, {
    error: `Alias must be at least ${MIN_CUSTOM_ALIAS_LENGTH} characters`,
  })
  .max(MAX_CUSTOM_ALIAS_LENGTH, {
    error: `Alias must be at most ${MAX_CUSTOM_ALIAS_LENGTH} characters`,
  })
  .regex(CUSTOM_ALIAS_PATTERN, {
    error: 'Alias may only contain letters, numbers, hyphens and underscores',
  });

export const createUrlSchema = z.object({
  originalUrl: destinationUrlSchema,
  customAlias: customAliasSchema.optional(),
  title: z.string().trim().max(MAX_TITLE_LENGTH).optional(),
  expiresAt: futureDatetimeSchema.optional(),
  /** Auto-disable the link once this many clicks have been recorded. */
  maxClicks: z.coerce.number().int().positive().max(1_000_000).optional(),
  /** Setting this makes the link password-protected. Hashed before storage. */
  password: z.string().min(MIN_PASSWORD_LENGTH).optional(),
});

/**
 * Updating a link.
 *
 * `originalUrl` is intentionally NOT updatable. A short link is a promise about
 * where it goes; letting it be repointed after distribution turns every shared
 * link into a bait-and-switch vector. Users delete and re-create instead.
 *
 * `null` is meaningful here and distinct from absent: `expiresAt: null` clears
 * the expiry, whereas omitting the key leaves it untouched.
 */
export const updateUrlSchema = z
  .object({
    customAlias: customAliasSchema.optional(),
    title: z.string().trim().max(MAX_TITLE_LENGTH).nullable().optional(),
    expiresAt: futureDatetimeSchema.nullable().optional(),
    maxClicks: z.coerce.number().int().positive().max(1_000_000).nullable().optional(),
    password: z.string().min(MIN_PASSWORD_LENGTH).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    error: 'Provide at least one field to update',
  });

/** Bulk creation, capped so a single request cannot monopolise a worker. */
export const bulkCreateUrlSchema = z.object({
  urls: z.array(createUrlSchema).min(1).max(MAX_BULK_URLS),
});

/** Password submitted to open a protected link. */
export const unlockUrlSchema = z.object({
  password: z.string().min(1, { error: 'Password is required' }),
});

/** Dashboard list query: pagination + search + sort, all optional. */
export const listUrlsQuerySchema = paginationSchema.extend({
  /** Free-text match against the short code, title and destination. */
  search: z.string().trim().max(100).optional(),
  sortBy: z.enum(['createdAt', 'clickCount', 'expiresAt']).default('createdAt'),
  sortOrder: sortOrderSchema,
  isActive: z.stringbool().optional(),
});

/**
 * How a link is returned to the client.
 *
 * `shortUrl` is composed server-side from the configured base URL rather than
 * assembled in the frontend — that keeps the deployment's public origin in one
 * place and lets custom domains slot in later without touching the client.
 */
export const urlResponseSchema = z.object({
  id: z.uuid(),
  shortCode: z.string(),
  shortUrl: z.url(),
  originalUrl: z.url(),
  title: z.string().nullable(),
  clickCount: z.number().int().nonnegative(),
  isActive: z.boolean(),
  /** True when a password is set. The hash itself is never sent. */
  hasPassword: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
  maxClicks: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type CreateUrlInput = z.infer<typeof createUrlSchema>;
export type UpdateUrlInput = z.infer<typeof updateUrlSchema>;
export type BulkCreateUrlInput = z.infer<typeof bulkCreateUrlSchema>;
export type UnlockUrlInput = z.infer<typeof unlockUrlSchema>;
export type ListUrlsQuery = z.infer<typeof listUrlsQuerySchema>;
export type UrlResponse = z.infer<typeof urlResponseSchema>;
