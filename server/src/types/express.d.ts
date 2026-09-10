/**
 * Express type augmentation.
 *
 * Declaration merging lets us add our own properties to `Request` while keeping
 * them fully typed at every call site — `req.requestId` is a `string`, not an
 * `any` that silently propagates through the codebase.
 */

import type { Logger } from 'pino';
import type { UserRole } from '@shortly/shared';

declare global {
  namespace Express {
    interface Request {
      /** Correlates every log line and the error response for this request. */
      requestId: string;

      /**
       * Set by `authenticate()`. Absent on anonymous requests, which is why it
       * is optional — the type forces every consumer to handle the anonymous
       * case rather than assuming a user is present.
       *
       * Holds only what the token carries. Endpoints needing the full record
       * load it themselves; see the note in `middleware/authenticate.ts` on why
       * we do not hit the database on every request.
       */
      user?: {
        id: string;
        role: UserRole;
      };

      /** Child logger pre-bound with `requestId` (and later `userId`). */
      log: Logger;

      /**
       * Output of the `validate()` middleware.
       *
       * Express 5 made `req.query` a getter with no setter, so the Express 4
       * habit of overwriting `req.query` with parsed data now throws at runtime.
       * Validated data therefore lands here instead — which is clearer anyway,
       * since the presence of `req.validated` proves validation actually ran.
       */
      validated?: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };

      /** Set by `rateLimit()` so the identity resolver knows which tier applies. */
      rateLimitTier?: 'create' | 'auth';
    }
  }
}

export {};
