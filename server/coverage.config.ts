/**
 * What counts as "the code" for coverage, shared by both test suites.
 *
 * The unit and integration reports are merged (see `scripts/merge-coverage.mjs`),
 * and a merge is only meaningful if both suites measured the same set of files.
 * Defining the scope once is what keeps them from drifting apart.
 */
export const coverageScope = {
  provider: 'v8' as const,
  include: ['src/**/*.ts'],
  exclude: [
    'src/generated/**', // machine-written Prisma Client
    'src/**/*.d.ts',
    'src/server.ts', // process bootstrap; exercised by running the app, not by tests
    // Process wiring: a BullMQ consumer and an entrypoint with top-level side
    // effects. What they call (maintenance, previews) is covered directly.
    'src/workers/clickWorker.ts',
    'src/workers/taskWorker.ts',
  ],
};
