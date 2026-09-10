import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests — a real browser against the real stack.
 *
 * ## What these catch that nothing else does
 *
 * Integration tests drive the API in-process; they never execute a line of
 * frontend code. Component tests render React but stub the network. Only these
 * exercise the whole path a user actually takes: browser → Vite → proxy → API →
 * Postgres/Redis, including the parts that only exist in a browser — cookies
 * being stored and re-sent, client-side routing, and forms actually submitting.
 *
 * Requires `npm run docker:up` first. Playwright starts the API and the client
 * itself via `webServer` below.
 */
export default defineConfig({
  testDir: './e2e',

  // Real browser work is slower than an in-process request.
  timeout: 30_000,
  expect: { timeout: 10_000 },

  /**
   * Serial, deliberately.
   *
   * The suite shares one database. Parallel workers would race each other's
   * fixtures and produce failures that move between runs — the hardest kind to
   * trust. E2E coverage is broad rather than numerous, so the wall-clock cost of
   * running in order is small.
   */
  fullyParallel: false,
  workers: 1,

  // Never let a `.only` left in a file silently skip the rest of the suite in CI.
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 2 : 0,

  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : [['list']],

  use: {
    baseURL: 'http://localhost:5173',
    // Artefacts only for failures — capturing everything makes the output noisy
    // and slow, and nobody looks at a trace for a test that passed.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],

  /**
   * Playwright boots both processes and waits for them.
   *
   * `reuseExistingServer` locally means an already-running `npm run dev` is used
   * as-is, so the suite does not fight for ports during development. In CI it
   * always starts clean.
   */
  webServer: [
    {
      command: 'npm run serve -w @shortly/server',
      url: 'http://localhost:4000/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
      /**
       * Rate limits are raised for the E2E run, and only for it.
       *
       * The auth tier allows 5 registrations per 15 minutes per IP — correct in
       * production, and fatal here: every test registers a fresh account from
       * the same address, so the suite throttles itself after the fourth test
       * and the failures look like broken auth rather than a working defence.
       *
       * The limiter itself is covered properly by the unit and integration
       * suites; re-testing it through a browser would only make this suite
       * flaky and slow.
       */
      env: {
        ...process.env,
        RATE_LIMIT_ANON_CREATE_PER_HOUR: '100000',
        RATE_LIMIT_AUTH_CREATE_PER_HOUR: '100000',
        RATE_LIMIT_LOGIN_PER_15MIN: '100000',
      },
    },
    {
      command: 'npm run dev -w @shortly/client',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
