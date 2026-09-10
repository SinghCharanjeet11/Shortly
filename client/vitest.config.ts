import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    env: {
      // Vite injects its own BASE_URL ('/'), which collides with ours — see the
      // note in server/vitest.config.ts. Not needed by the client, but set for
      // consistency if a test ever imports shared config.
      BASE_URL: 'http://localhost:4000',
    },
  },
});
