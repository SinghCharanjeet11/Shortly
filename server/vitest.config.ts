import { defineConfig } from 'vitest/config';
import { coverageScope } from './coverage.config.js';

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
      ...coverageScope,
      // Its own directory, so the integration run cannot overwrite it and the
      // merge step can read both. `json` is the format the merge consumes.
      reportsDirectory: 'coverage/unit',
      reporter: ['text', 'html', 'lcov', 'json'],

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
       * The truer figure comes from merging both suites:
       * `npm run test:coverage:merged` writes it to `coverage/merged` and
       * enforces its own thresholds (see `scripts/merge-coverage.mjs`). The
       * per-file thresholds below still guard the security-critical pure logic
       * on every unit run, which needs no database.
       *
       * Every number is set just under the current measurement, so a real
       * regression fails CI. Aspirational thresholds nobody can meet get
       * disabled, and a disabled threshold protects nothing.
       */
      thresholds: {
        /**
         * Ratcheted after the link-preview, city and account suites landed.
         *
         * Measured 26.39 lines / 22.25 functions / 32.13 branches / 26.91
         * statements, so each sits just below its actual. Leaving them at the
         * old 21/18/26/21 would have meant new tests raised real coverage while
         * the gate stayed where it was — and a gate with slack in it stops being
         * a gate. Raise these whenever coverage genuinely improves.
         */
        lines: 26,
        functions: 22,
        branches: 32,
        statements: 26,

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

        /**
         * The CORS allowlist and the CSP.
         *
         * Nothing about this file fails loudly when it regresses: widen the
         * allowlist or drop a directive and every test still passes, the app
         * still works, and the only evidence is a header nobody reads. A
         * per-file gate is the one thing that notices.
         */
        'src/middleware/security.ts': {
          lines: 95,
          functions: 95,
          branches: 70,
          statements: 95,
        },

        /**
         * The route-label cardinality guard lives here.
         *
         * If `routeLabel` ever regresses to using a raw path, the tests that
         * catch it are in metrics.test.ts — and this threshold is what stops
         * someone deleting them to make a change go green.
         */
        'src/common/metrics.ts': {
          lines: 70,
          functions: 75,
          branches: 70,
          statements: 70,
        },

        /**
         * Deliberately NOT gated per file: `middleware/idempotency.ts`.
         *
         * It reads 0% here, exactly like the controllers and repositories,
         * because its whole behaviour is Redis round trips and it is covered by
         * the five integration tests in `idempotency.test.ts` instead. A unit
         * test would have to mock `SET NX` — asserting that we call the method
         * we think we call, which is not the same as proving two concurrent
         * retries produce one link. A threshold here would only invite mocks
         * that prove nothing.
         */
      },
    },
  },
});
