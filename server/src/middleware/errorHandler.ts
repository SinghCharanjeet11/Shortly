/**
 * The single place errors become HTTP responses.
 *
 * Every route in the application funnels here. That centralisation is what makes
 * two guarantees hold everywhere at once, rather than depending on each
 * controller remembering them:
 *
 *   1. **No internal detail ever leaks.** Stack traces, SQL, and connection
 *      strings are logged server-side and never sent to a client.
 *   2. **Every error response has the same shape**, including the `requestId`
 *      that ties it back to the logs.
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { ERROR_CODES, type ApiErrorResponse, type ApiErrorDetail } from '@shortly/shared';
import { NotFoundError, RateLimitError, isAppError } from '../common/errors.js';
import { isProduction } from '../config/env.js';

/**
 * Prisma's known-request errors carry a `code` like `P2002`.
 *
 * Typed structurally rather than by importing Prisma's error class: this keeps
 * the HTTP layer from depending on the ORM, so swapping the data layer would
 * not require touching error handling.
 */
interface PrismaKnownError {
  code: string;
  meta?: { target?: string[] };
}

function isPrismaKnownError(error: unknown): error is PrismaKnownError {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  // `in` has already narrowed `error.code` to `unknown`; this check narrows it
  // to `string`, so no cast is needed on the regex test below.
  const { code } = error;
  return typeof code === 'string' && /^P\d{4}$/.test(code);
}

interface NormalizedError {
  statusCode: number;
  code: string;
  message: string;
  details?: ApiErrorDetail[];
  /** False ⇒ a bug. Logged at error level and reported generically. */
  isOperational: boolean;
}

/** Maps any thrown value onto a response shape. */
function normalize(error: unknown): NormalizedError {
  // --- Our own errors: already carry everything we need -------------------
  if (isAppError(error)) {
    const normalized: NormalizedError = {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
      isOperational: error.isOperational,
    };
    if (error.details) normalized.details = error.details;
    return normalized;
  }

  // --- Zod errors that escaped the validate() middleware ------------------
  // Reachable when a service validates internally rather than at the edge.
  if (error instanceof ZodError) {
    return {
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Request validation failed',
      details: error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : '_',
        message: issue.message,
      })),
      isOperational: true,
    };
  }

  // --- Prisma -------------------------------------------------------------
  if (isPrismaKnownError(error)) {
    switch (error.code) {
      case 'P2002':
        // Unique constraint violated. Note the message names no column: the
        // constraint's target can reveal schema details we would rather not
        // publish. Callers that need specificity (the short-code retry loop)
        // catch P2002 themselves before it ever reaches this handler.
        return {
          statusCode: 409,
          code: ERROR_CODES.ALIAS_TAKEN,
          message: 'That value is already taken',
          isOperational: true,
        };
      case 'P2025':
        return {
          statusCode: 404,
          code: ERROR_CODES.NOT_FOUND,
          message: 'Resource not found',
          isOperational: true,
        };
      case 'P1001':
      case 'P1002':
        // Cannot reach the database. Operational — the client should retry —
        // but it means we are degraded, and the log must say so loudly.
        return {
          statusCode: 503,
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: 'Service temporarily unavailable',
          isOperational: true,
        };
      default:
        break;
    }
  }

  // --- Anything else is a bug --------------------------------------------
  return {
    statusCode: 500,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: 'An unexpected error occurred',
    isOperational: false,
  };
}

/**
 * Express error middleware.
 *
 * The four-parameter signature is required — Express identifies error handlers
 * by arity, and dropping `next` silently turns this into a normal middleware
 * that never runs. `_next` is unused but must stay.
 */
export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const normalized = normalize(error);

  // --- Log ---------------------------------------------------------------
  // Full detail always goes to the log, whatever we tell the client.
  const logContext = {
    err: error,
    statusCode: normalized.statusCode,
    code: normalized.code,
    method: req.method,
    path: req.originalUrl,
  };

  if (!normalized.isOperational || normalized.statusCode >= 500) {
    // A bug, or a dependency failure. Someone needs to look at this.
    req.log.error(logContext, 'request failed');
  } else if (normalized.statusCode >= 400) {
    // Client error — expected traffic, useful for spotting abuse patterns,
    // but not something to page anyone about.
    req.log.warn(logContext, 'request rejected');
  }

  // --- Respond -----------------------------------------------------------
  // A thrown error after headers are sent means the response is already
  // streaming; the only correct action is to destroy the socket rather than
  // append a second body.
  if (res.headersSent) {
    req.log.error('error occurred after response headers were sent — destroying socket');
    res.destroy();
    return;
  }

  if (error instanceof RateLimitError) {
    res.setHeader('Retry-After', String(error.retryAfterSeconds));
  }

  const body: ApiErrorResponse = {
    success: false,
    error: {
      code: normalized.code as ApiErrorResponse['error']['code'],
      message: normalized.message,
    },
    requestId: req.requestId,
  };

  if (normalized.details) body.error.details = normalized.details;

  /**
   * Outside production, attach the stack to non-operational errors. It makes
   * local debugging dramatically faster, and the `isProduction` guard is what
   * keeps it from ever reaching a real user.
   */
  if (!isProduction && !normalized.isOperational && error instanceof Error && error.stack) {
    // The `error.stack` truthiness check is required by `exactOptionalPropertyTypes`:
    // an optional property may be absent, but must never be explicitly `undefined`.
    (body.error as unknown as { stack?: string }).stack = error.stack;
  }

  res.status(normalized.statusCode).json(body);
}

/**
 * Terminal 404 handler.
 *
 * Registered after every route, so reaching it means nothing matched. It throws
 * into `errorHandler` rather than responding directly, keeping the response
 * shape in exactly one place.
 */
export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError(`Cannot ${req.method} ${req.path}`));
}
