/**
 * Request validation middleware.
 *
 * Validation happens *before* a controller runs, so by the time business logic
 * executes the data is already the right shape. That is what allows services to
 * be written against clean typed inputs with no defensive checks scattered
 * through them.
 *
 * The schemas come from `@shortly/shared`, so the exact rules enforced here are
 * the ones the frontend already applied — one definition, two enforcement points.
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodType } from 'zod';
import type { ApiErrorDetail } from '@shortly/shared';
import { ValidationError } from '../common/errors.js';

type ValidationTarget = 'body' | 'query' | 'params';

/** Converts a ZodError into our per-field detail array. */
function toDetails(error: ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    // `path` is [] for a whole-object refinement; label those clearly rather
    // than emitting an empty field name the UI cannot attach to an input.
    field: issue.path.length > 0 ? issue.path.join('.') : '_',
    message: issue.message,
  }));
}

/**
 * Builds a middleware that validates one part of the request.
 *
 * @example
 *   router.post('/urls', validate(createUrlSchema, 'body'), urlController.create);
 */
export function validate(schema: ZodType, target: ValidationTarget = 'body') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const parsed: unknown = schema.parse(req[target]);

      /**
       * Written to `req.validated`, never back onto `req.query`.
       *
       * Express 5 defines `req.query` as a getter with no setter, so the
       * Express 4 idiom `req.query = parsed` throws at runtime. Keeping parsed
       * output in its own place is also self-documenting: if `req.validated` is
       * present, validation definitely ran.
       */
      req.validated ??= {};
      req.validated[target] = parsed;

      next();
    } catch (error) {
      if (error instanceof ZodError) {
        next(new ValidationError('Request validation failed', toDetails(error)));
        return;
      }
      next(error);
    }
  };
}

/**
 * Typed accessor for validated data.
 *
 * The cast is contained here rather than repeated in every controller. It is
 * sound because `validate(schema, target)` is what populated the slot, and the
 * generic is bound to that same schema's inferred type at the call site.
 */
export function getValidated<T>(req: Request, target: ValidationTarget = 'body'): T {
  return req.validated?.[target] as T;
}
