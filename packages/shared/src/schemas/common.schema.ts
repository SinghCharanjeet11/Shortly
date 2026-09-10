/**
 * Schema primitives reused across every feature module.
 */

import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../constants.js';

/** Every entity in Shortly uses a UUID primary key. */
export const uuidSchema = z.uuid({ error: 'Must be a valid UUID' });

/** Route params arrive as strings, so `:id` needs its own schema. */
export const idParamSchema = z.object({
  id: uuidSchema,
});

/**
 * Offset pagination for list endpoints.
 *
 * Query-string values are always strings, hence `z.coerce` — it turns `?page=2`
 * into the number 2 before validation, so handlers receive real numbers.
 *
 * Note: offset pagination degrades on very deep pages (the database still scans
 * the skipped rows). It is the right call here because the dashboard lists a
 * single user's links, which is a bounded set. `docs/DESIGN.md` records cursor
 * pagination as the migration path if that assumption ever breaks.
 */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export type PaginationQuery = z.infer<typeof paginationSchema>;

/** Ascending/descending, shared by every sortable list endpoint. */
export const sortOrderSchema = z.enum(['asc', 'desc']).default('desc');

/**
 * An ISO-8601 datetime string that must be in the future.
 *
 * Used for link expiry: accepting a past date would create a link that is dead
 * on arrival, which is always a client mistake worth reporting immediately.
 */
export const futureDatetimeSchema = z.iso
  .datetime({ error: 'Must be an ISO-8601 datetime string' })
  .refine((value) => new Date(value).getTime() > Date.now(), {
    error: 'Expiry must be in the future',
  });
