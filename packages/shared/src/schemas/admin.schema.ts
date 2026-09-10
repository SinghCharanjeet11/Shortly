/**
 * Admin contract — platform moderation and system-wide visibility.
 *
 * Separate from `url.schema.ts` even though the shapes overlap, and the reason
 * is not tidiness. An admin listing exposes fields a normal user must never see
 * about someone else's link — the owner's email above all. Sharing one schema
 * between the two audiences would make an accidental leak a one-line mistake:
 * add a field for the admin view, and it silently appears in every user's
 * dashboard response too. Two schemas make the boundary explicit and reviewable.
 */

import { z } from 'zod';
import { paginationSchema, sortOrderSchema } from './common.schema.js';

/**
 * Listing every link on the platform, for abuse triage.
 *
 * `search` matches the destination as well as the code, because that is how
 * moderation actually works: a report names a phishing domain, and the job is
 * to find every link pointing at it.
 */
export const adminListUrlsQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(200).optional(),
  sortBy: z.enum(['createdAt', 'clickCount']).default('createdAt'),
  sortOrder: sortOrderSchema,
  isActive: z.stringbool().optional(),
  /** Narrow to one owner — the usual next step after finding one bad link. */
  userId: z.uuid().optional(),
});

/**
 * A link as an admin sees it.
 *
 * Extends the user-facing shape with ownership. `passwordHash` is absent here as
 * everywhere else: moderation needs to know a link *is* protected, never what
 * the password is.
 */
export const adminUrlResponseSchema = z.object({
  id: z.uuid(),
  shortCode: z.string(),
  shortUrl: z.url(),
  originalUrl: z.url(),
  title: z.string().nullable(),
  clickCount: z.number().int().nonnegative(),
  isActive: z.boolean(),
  hasPassword: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** Null for an anonymous link — which is most of the abuse. */
  owner: z
    .object({
      id: z.uuid(),
      email: z.email(),
    })
    .nullable(),
});

/**
 * Banning requires a stated reason.
 *
 * Not ceremony: a disabled link with no explanation is indistinguishable from
 * one a user paused themselves, and the next person to look at it has no way to
 * tell whether re-enabling it is safe.
 */
export const banUrlSchema = z.object({
  reason: z.string().trim().min(3).max(200),
});

/**
 * System-wide counters for the admin dashboard.
 *
 * `clicksLast24h` is included alongside the totals because a total alone cannot
 * distinguish a healthy platform from a dead one — only the recent rate can.
 */
export const adminStatsResponseSchema = z.object({
  users: z.object({
    total: z.number().int().nonnegative(),
    newLast7Days: z.number().int().nonnegative(),
  }),
  urls: z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    disabled: z.number().int().nonnegative(),
    anonymous: z.number().int().nonnegative(),
    newLast7Days: z.number().int().nonnegative(),
  }),
  clicks: z.object({
    total: z.number().int().nonnegative(),
    last24Hours: z.number().int().nonnegative(),
    botShare: z.number().min(0).max(1),
  }),
});

export type AdminListUrlsQuery = z.infer<typeof adminListUrlsQuerySchema>;
export type AdminUrlResponse = z.infer<typeof adminUrlResponseSchema>;
export type BanUrlInput = z.infer<typeof banUrlSchema>;
export type AdminStatsResponse = z.infer<typeof adminStatsResponseSchema>;
