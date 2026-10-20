/**
 * Integration test harness.
 *
 * Responsibilities:
 *   1. push the current schema to the test database, once per run;
 *   2. wipe all data between tests, so each starts from a known state;
 *   3. clear Redis, so a cached link or rate-limit counter cannot leak across
 *      test boundaries;
 *   4. close every connection at the end, or the runner hangs.
 */

import { execSync } from 'node:child_process';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { prisma } from '../../src/db/prisma.js';
import { redis } from '../../src/redis/client.js';

beforeAll(() => {
  const databaseUrl = process.env['DATABASE_URL'];

  /**
   * Guard against ever pushing to the development database.
   *
   * `prisma.config.ts` loads the root `.env`, which points at `shortly` (dev).
   * Without the explicit `--url` below, `db push --accept-data-loss` would
   * happily reshape the database you have the UI open against. Refusing to run
   * unless the target name ends in `_test` makes that mistake impossible rather
   * than merely unlikely.
   */
  if (!databaseUrl?.includes('_test')) {
    throw new Error(
      `Refusing to run integration tests against a non-test database: ${databaseUrl ?? '(unset)'}`,
    );
  }

  /**
   * `migrate deploy`, deliberately — not `db push`.
   *
   * Three reasons, in order of importance:
   *
   *  1. **It is non-destructive.** `db push --accept-data-loss` drops and
   *     reshapes whatever it finds; deploy only applies pending migrations. On a
   *     test database that difference is mostly theoretical, but a command that
   *     cannot destroy data is the right one to have wired into a script that
   *     runs automatically. (Prisma 7 also gates `--accept-data-loss` behind an
   *     explicit human-consent check for exactly this reason.)
   *
   *  2. **It tests the real migration path.** Production runs `migrate deploy`.
   *     Using it here means a migration that fails to apply cleanly breaks the
   *     test suite rather than the deploy — `db push` would silently paper over
   *     a broken migration by building the schema a different way.
   *
   *  3. It is idempotent, so re-running the suite costs nothing.
   *
   * Targeting is via the inherited environment, not a `--url` flag, which
   * `migrate deploy` does not accept. That works because `prisma.config.ts`
   * loads the root `.env` with dotenv, and dotenv does **not** overwrite a
   * variable that is already set — so the test URL vitest injected wins over the
   * dev URL in the file. The guard above is what makes that safe to rely on.
   */
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
});

/**
 * Refuse to run against a Redis that holds anything but Shortly's own keys.
 *
 * `beforeEach` below runs `FLUSHDB`. The database guard above protects Postgres,
 * but Redis had no equivalent — and port 6379 is the most contended port on a
 * developer machine. Another project's Redis (or a Redis-compatible store such
 * as FalkorDB) answering there would be silently wiped on the first test.
 * Every key this application writes starts with `shortly:`, so one foreign key
 * is proof the URL points somewhere it should not.
 */
beforeAll(async () => {
  const [, sample] = await redis.scan('0', 'COUNT', 1000);
  const foreign = sample.find((key) => !key.startsWith('shortly:'));
  if (foreign) {
    throw new Error(
      `Refusing to run integration tests: Redis at ${process.env['REDIS_URL'] ?? '(unset)'} ` +
        `holds a key Shortly did not write ("${foreign}"), and the suite flushes it. ` +
        'Point TEST_REDIS_URL at a dedicated instance.',
    );
  }
});

beforeEach(async () => {
  /**
   * Truncate rather than delete, and in one statement.
   *
   * `TRUNCATE ... CASCADE` respects foreign keys without needing a manual
   * ordering, and `RESTART IDENTITY` resets the bigserial on `clicks` so ids are
   * predictable per test. Deleting row-by-row would be far slower and would
   * leave sequences advancing across the whole suite.
   */
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE clicks, refresh_tokens, api_keys, urls, users RESTART IDENTITY CASCADE',
  );

  /**
   * Flush Redis too.
   *
   * Without this, a link cached by one test still resolves after the row behind
   * it has been truncated — and the next test sees a redirect that should be a
   * 404. Rate-limit counters would likewise accumulate across cases.
   */
  await redis.flushdb();
});

afterAll(async () => {
  // Vitest will not exit while these sockets are open.
  await prisma.$disconnect();
  await redis.quit();
});
