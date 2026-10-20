import { defineConfig } from 'vitest/config';
import { coverageScope } from './coverage.config.js';

/**
 * Integration tests — run against **real** Postgres and Redis.
 *
 * ## Why not mocks
 *
 * A mocked database asserts that our code calls the methods we think it calls.
 * It cannot catch a unique-constraint violation, a wrong index, a cascade that
 * does not fire, a transaction that does not roll back, or SQL that is simply
 * invalid — which is the entire category of bug that reaches production. Every
 * one of those is caught here and by nothing else.
 *
 * Requires `npm run docker:up`. See `tests/integration/setup.ts` for how the
 * schema is created and isolated between tests.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['tests/integration/**/*.test.ts'],

    /**
     * Single-threaded, and this is load-bearing.
     *
     * The tests share one database and truncate between cases. Running files in
     * parallel would let one suite wipe another's fixtures mid-assertion,
     * producing failures that move around between runs — the worst kind to debug.
     */
    // Vitest 4 moved the old `poolOptions.forks.*` settings to the top level.
    fileParallelism: false,
    pool: 'forks',
    maxForks: 1,
    minForks: 1,

    // Real I/O is slower than a mock; the default 5s is tight for a suite that
    // migrates a schema on first run.
    testTimeout: 20_000,
    hookTimeout: 60_000,

    setupFiles: ['./tests/integration/setup.ts'],

    // Only collected with `--coverage`. JSON alone: this report exists to be
    // merged with the unit one, not read on its own.
    coverage: {
      ...coverageScope,
      reportsDirectory: 'coverage/integration',
      reporter: ['json', 'text-summary'],
    },

    env: {
      NODE_ENV: 'test',
      // A SEPARATE database. Pointing at the dev one would let a test truncate
      // the data you were looking at in the UI.
      DATABASE_URL:
        'postgresql://shortly:shortly_dev_password@localhost:5433/shortly_test?schema=public',
      // Overridable because 6379 is often taken by another project's Redis.
      // The setup refuses to flush an instance holding foreign keys either way.
      REDIS_URL: process.env['TEST_REDIS_URL'] ?? 'redis://localhost:6379',
      BASE_URL: 'http://localhost:4000',
      CLIENT_URL: 'http://localhost:5173',
      JWT_ACCESS_SECRET: 'integration-test-access-secret-at-least-32-chars',
      JWT_REFRESH_SECRET: 'integration-test-refresh-secret-different-32-chars',
      IP_HASH_PEPPER: 'integration-test-ip-pepper-at-least-32-characters',
      LOG_LEVEL: 'silent',
      // Keeps rate limiting from interfering with tests that make many calls.
      RATE_LIMIT_ANON_CREATE_PER_HOUR: '10000',
      RATE_LIMIT_AUTH_CREATE_PER_HOUR: '10000',
      RATE_LIMIT_LOGIN_PER_15MIN: '10000',
    },
  },
});
