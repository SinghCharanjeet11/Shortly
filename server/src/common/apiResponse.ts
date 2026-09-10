/**
 * Helpers for the uniform response envelope.
 *
 * Controllers never build a response object by hand. Going through these
 * functions is what guarantees every endpoint returns the same shape, which is
 * what lets the frontend have exactly one response parser.
 */

import type { Response } from 'express';
import type { ApiSuccessResponse, PaginationMeta } from '@shortly/shared';

/** Sends `{ success: true, data }`. */
export function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  const body: ApiSuccessResponse<T> = { success: true, data };
  res.status(statusCode).json(body);
}

/** Sends 201 with a `Location` header, for endpoints that create a resource. */
export function sendCreated<T>(res: Response, data: T, location?: string): void {
  if (location) res.location(location);
  sendSuccess(res, data, 201);
}

/**
 * Sends a paginated list.
 *
 * `totalPages` and the `hasNext`/`hasPrev` flags are computed here rather than
 * in each controller — every list endpoint needs them, and deriving them once
 * removes an easy off-by-one from a dozen future call sites.
 */
export function sendPaginated<T>(
  res: Response,
  data: T[],
  { page, pageSize, total }: { page: number; pageSize: number; total: number },
): void {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const meta: PaginationMeta = {
    page,
    pageSize,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };

  const body: ApiSuccessResponse<T[]> = { success: true, data, meta };
  res.status(200).json(body);
}
