/**
 * Prisma CLI configuration (Prisma 7).
 *
 * This file configures the *CLI* — `prisma migrate`, `prisma generate`,
 * `prisma db seed`. It is not loaded by the running application; the app builds
 * its own client in `src/db/prisma.ts`.
 *
 * Prisma 7 no longer reads `.env` automatically, which is why dotenv is loaded
 * explicitly below. Our `.env` lives at the monorepo root rather than in
 * `server/`, so there is exactly one env file for the whole project and
 * docker-compose can read the same one.
 */

import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Resolved relative to this file, so the CLI works no matter which directory it
// is invoked from (repo root via `npm -w`, or inside `server/`).
//
// `fileURLToPath` rather than `new URL(...).pathname`: on Windows the latter
// yields "/C:/Users/..." — a leading slash that no filesystem call accepts, so
// dotenv silently loads nothing and DATABASE_URL comes back undefined.
loadEnv({ path: fileURLToPath(new URL('../.env', import.meta.url)) });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // Seeding is a separate, explicit step in v7 — migrations never trigger it.
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
