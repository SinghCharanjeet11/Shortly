/**
 * Structured logging.
 *
 * Logs are JSON in production because they are consumed by machines — a log
 * aggregator can index and query `{"level":50,"urlId":"...","requestId":"..."}`,
 * but cannot do anything useful with `console.log('failed for ' + id)`.
 *
 * In development that JSON is unreadable, so pino-pretty reformats it for humans.
 * Same call sites, different transport — no `if (dev)` branches at the log site.
 */

import pino from 'pino';
import { env, isDevelopment, isProduction } from '../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,

  // Pretty-print locally; emit raw JSON everywhere else.
  ...(isDevelopment && {
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'HH:MM:ss.l',
        ignore: 'pid,hostname',
      },
    },
  }),

  /**
   * Redaction is a safety net, not the primary control.
   *
   * We already avoid logging secrets deliberately, but a future `logger.info({ req })`
   * would dump an Authorization header into the log store — where it outlives the
   * token itself. Redaction makes that mistake impossible rather than unlikely.
   */
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'newPassword',
      'currentPassword',
      'passwordHash',
      'accessToken',
      'refreshToken',
      '*.password',
      '*.passwordHash',
    ],
    censor: '[REDACTED]',
  },

  // Default `level` is a number (30/40/50). Aggregators filter on it far more
  // naturally as the string label.
  formatters: {
    level: (label) => ({ level: label }),
  },

  base: {
    env: env.NODE_ENV,
    ...(isProduction && { service: 'shortly-api' }),
  },
});

/**
 * Creates a child logger that stamps every line with the same context.
 *
 * Used per-request with a request ID, so all logs from one request can be pulled
 * up together — which is the entire point of the `requestId` we return in error
 * responses.
 *
 * @example
 *   const log = createChildLogger({ requestId, userId });
 *   log.info({ shortCode }, 'link created');
 */
export function createChildLogger(context: Record<string, unknown>): pino.Logger {
  return logger.child(context);
}
