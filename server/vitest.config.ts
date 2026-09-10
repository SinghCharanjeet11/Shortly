import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Node, not jsdom — this is a server. jsdom would add a browser global
    // environment that hides Node-only mistakes.
    environment: 'node',
    globals: false, // explicit imports from 'vitest'; no implicit globals

    /**
     * `tests/unit/**` specifically, NOT `tests/**`.
     *
     * The broader glob also matched `tests/integration/**`, which meant
     * `npm test` silently ran the integration suite with this file's
     * environment — the wrong database credentials and production-tier rate
     * limits, producing a wall of 429s. Unit and integration have separate
     * configs precisely because they need different environments.
     */
    include: ['tests/unit/**/*.test.ts'],

    /**
     * Environment variables required by `config/env.ts`, which validates at
     * import time and calls `process.exit(1)` on failure. Without these, merely
     * importing any module that transitively reaches the config would kill the
     * test runner with no useful message.
     *
     * These are throwaway values for tests only — never real secrets.
     */
    env: {
      NODE_ENV: 'test',

      /**
       * BASE_URL must be set explicitly here, and the reason is a genuine trap.
       *
       * Vite (which Vitest is built on) defines its own `BASE_URL` — the public
       * base path, default `'/'` — and it leaks into `process.env`. Our config
       * expects a full origin, so leaving this unset does not fall back to the
       * schema default: it picks up `'/'` and fails validation with a confusing
       * "Invalid URL". Setting it explicitly removes the collision.
       */
      BASE_URL: 'http://localhost:4000',
      CLIENT_URL: 'http://localhost:5173',

      DATABASE_URL: 'postgresql://test:test@localhost:5433/shortly_test?schema=public',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-characters-long',
      JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-characters-different',
      IP_HASH_PEPPER: 'test-ip-hash-pepper-at-least-32-characters-long',
      LOG_LEVEL: 'silent',
    },

    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/generated/**', // machine-written Prisma Client
        'src/**/*.d.ts',
        'src/server.ts', // process bootstrap; exercised by running the app, not unit tests
        'src/workers/**', // long-running processes, covered by integration tests
      ],
      reporter: ['text', 'html', 'lcov'],

      /**
       * ## Why the global numbers look low
       *
       * This report covers the **unit** suite only. Controllers, repositories,
       * the cache and the Express wiring are deliberately covered by the
       * integration suite instead — testing them with mocks would assert that
       * our code calls the methods we think it calls, which is not the same as
       * asserting it works. Their unit coverage is therefore ~0 by design, and
       * that drags the global average down.
       *
       * Merging the two reports (`--coverage.reportsDirectory` per suite, then
       * a merge step) would give a truer figure. Noted in docs/DESIGN.md as the
       * improvement; the per-file thresholds below are what actually protect
       * the code that matters in the meantime.
       *
       * Every number is set just under the current measurement, so a real
       * regression fails CI. Aspirational thresholds nobody can meet get
       * disabled, and a disabled threshold protects nothing.
       */
      thresholds: {
        lines: 20,
        functions: 16,
        branches: 25,
        statements: 20,

        /**
         * The modules that must not regress, whatever the global average does.
         *
         * These are the security- and correctness-critical pure-logic files:
         * SSRF validation and short-code generation. A global percentage can
         * hide a drop inside one file; a per-file threshold cannot.
         */
        'src/utils/urlValidator.ts': { lines: 90, functions: 95, branches: 80, statements: 85 },
        'src/utils/shortCode/index.ts': {
          lines: 90,
          functions: 95,
          branches: 70,
          statements: 90,
        },
      },
    },
  },
});
