/**
 * Process entry point: bind the HTTP server and manage the process lifecycle.
 *
 * Kept separate from `app.ts` so tests can import the application without ever
 * binding a port.
 */

import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './common/logger.js';
import { disconnectDatabase } from './db/prisma.js';
import { disconnectRedis } from './redis/client.js';

const app = createApp();
const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, baseUrl: env.BASE_URL },
    'Shortly API listening',
  );
});

/**
 * Graceful shutdown.
 *
 * On deploy, the orchestrator sends SIGTERM and then force-kills after a grace
 * period. Exiting immediately would sever in-flight requests mid-response — users
 * see failures during every single deploy. Instead we stop accepting new
 * connections and let active requests finish.
 *
 * As each resource is introduced it gets closed here too, in reverse dependency
 * order: HTTP first (stop new work), then the queue, then Redis, then Postgres.
 */
const SHUTDOWN_TIMEOUT_MS = 10_000;

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutdown signal received — draining connections');

  /**
   * The safety net. If a long-lived connection never closes, this stops us from
   * hanging forever and being SIGKILLed with no log line explaining why.
   * `unref()` keeps this timer from holding the event loop open on a clean exit.
   */
  const forceExit = setTimeout(() => {
    logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'graceful shutdown timed out — forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  server.close((err) => {
    if (err) {
      logger.error({ err }, 'error while closing HTTP server');
      process.exit(1);
    }

    /**
     * Resources close in reverse dependency order, and only *after* the HTTP
     * server has drained. Disconnecting Postgres while requests were still in
     * flight would fail the very requests we stayed alive to finish.
     */
    // Redis before Postgres: the queue and cache sit above the database in the
    // dependency order, and draining them first avoids a write failing because
    // its connection was already gone.
    disconnectRedis()
      .then(() => disconnectDatabase())
      .then(() => {
        logger.info('shutdown complete');
        process.exit(0);
      })
      .catch((closeErr: unknown) => {
        logger.error({ err: closeErr }, 'error while closing connections');
        process.exit(1);
      });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM')); // orchestrator / `docker stop`
process.on('SIGINT', () => shutdown('SIGINT')); // Ctrl-C in a local terminal

/**
 * An unhandled rejection or uncaught exception means the process is in an
 * unknown state. We log it with full context and exit non-zero so the supervisor
 * restarts us clean — limping along after corrupted state is strictly worse than
 * a restart.
 */
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});
