/**
 * The Prisma client singleton — the only database connection in the process.
 *
 * Why a singleton: each `new PrismaClient()` opens its own connection pool.
 * Constructing one per request would exhaust Postgres' `max_connections` under
 * even light load, and the failure mode is a confusing "too many clients"
 * error rather than anything that points at the real cause.
 *
 * Prisma 7 requires an explicit driver adapter, so the underlying `pg` pool is
 * ours to configure — which is a feature, not a chore: pool sizing is a real
 * production tuning knob and it is now visible in our own code.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { env, isProduction, isTest } from '../config/env.js';
import { logger } from '../common/logger.js';

/**
 * The `pg` connection pool backing Prisma.
 *
 * Pool sizing is deliberately modest. The instinct is to raise it, but Postgres
 * handles a *small* number of busy connections far better than a large number of
 * mostly-idle ones — each backend is a process with its own memory overhead.
 * With the Redis cache absorbing the redirect hot path, the API touches Postgres
 * comparatively rarely, so 10 per instance is ample.
 */
const adapter = new PrismaPg({
  connectionString: env.DATABASE_URL,
  max: 10,
  // Reclaim connections that go idle, so a traffic spike doesn't leave the pool
  // permanently inflated.
  idleTimeoutMillis: 30_000,
  // Fail fast rather than hanging a request forever when the database is
  // unreachable — a request that errors in 5s is far better than one that hangs.
  connectionTimeoutMillis: 5_000,
});

export const prisma = new PrismaClient({
  adapter,
  /**
   * Query logging is invaluable locally and ruinous in production: it doubles
   * log volume and can leak parameter values into the log store. Warnings and
   * errors are always on.
   */
  log: isProduction || isTest ? ['warn', 'error'] : ['query', 'warn', 'error'],
});

/**
 * Liveness probe for the readiness endpoint.
 *
 * `SELECT 1` is the cheapest possible round-trip that proves the connection is
 * genuinely usable — not merely that a pool object exists in memory.
 */
export async function checkDatabaseConnection(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (error) {
    logger.error({ err: error }, 'database health check failed');
    return false;
  }
}

/** Closes the pool during graceful shutdown. Called from `server.ts`. */
export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
  logger.info('database connection closed');
}
