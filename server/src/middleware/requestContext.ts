/**
 * Request correlation.
 *
 * Assigns every request an id, echoes it in the response headers, and attaches
 * a child logger pre-bound with it.
 *
 * Why this matters more than it looks: in production, several requests are
 * interleaved in the log stream at once. Without a correlation id, "which of
 * these 40 lines belong to the request that failed?" has no answer. With one,
 * a single grep reconstructs the whole request — and because the id is also
 * returned in every error response, a user can paste it from a bug report and
 * take us straight to the relevant logs.
 */

import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../common/logger.js';

const REQUEST_ID_HEADER = 'x-request-id';

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  /**
   * Honour an inbound id when a trusted proxy or upstream service supplies one,
   * so a trace spans service boundaries instead of restarting at each hop.
   *
   * The value is length-capped because it is echoed back in a response header:
   * accepting an unbounded client-controlled string invites header-size abuse.
   */
  const inbound = req.get(REQUEST_ID_HEADER);
  const requestId = inbound && inbound.length <= 128 ? inbound : randomUUID();

  req.requestId = requestId;
  req.log = logger.child({ requestId });

  // Echoed so the client can report it, and so a proxy can stitch traces.
  res.setHeader(REQUEST_ID_HEADER, requestId);

  next();
}
