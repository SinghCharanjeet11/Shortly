/**
 * Development seed data.
 *
 * Run with `npm run db:seed -w @shortly/server` (or automatically as the last
 * step of `npm run db:reset`).
 *
 * Two properties matter here:
 *
 *  1. **Idempotent.** Everything uses `upsert` keyed on a natural unique column,
 *     so running the seed twice updates rather than duplicates. A seed that only
 *     works on an empty database is a seed you stop trusting.
 *
 *  2. **Realistic.** The rows deliberately cover the awkward states — expired,
 *     disabled, password-protected, click-capped, anonymous — because those are
 *     the ones where UI and query bugs actually hide. Seeding five happy-path
 *     links would exercise nothing.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/utils/password.js';

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  throw new Error('DATABASE_URL is not set — check the root .env file.');
}

/**
 * Refuse to seed production. This is a hard stop, not a warning.
 *
 * The seed creates an account with the `ADMIN` role and a password published in
 * this file, in a public repository. Against a real database that is a handed-out
 * administrator account. It also upserts links on fixed short codes, so a
 * mistaken run would overwrite whatever real links happened to hold them.
 *
 * Both checks matter independently. `NODE_ENV` catches a deliberate production
 * run; the database-name check catches the likelier accident — a developer with
 * a production `DATABASE_URL` exported in their shell, where `NODE_ENV` is still
 * `development` and every other safeguard is looking the other way.
 */
if (process.env['NODE_ENV'] === 'production') {
  throw new Error(
    'Refusing to seed: NODE_ENV is production. This seed creates an ADMIN account with a published password.',
  );
}

if (/prod/i.test(connectionString)) {
  throw new Error(
    `Refusing to seed: DATABASE_URL looks like a production database (${connectionString.replace(/:[^:@]*@/, ':***@')}).`,
  );
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/**
 * The password every seeded account shares.
 *
 * Development-only, and the seed refuses to run against production (see the
 * guard in `main`), so a well-known value here is a convenience rather than a
 * credential.
 */
const DEMO_PASSWORD = 'Password123';

/**
 * Hashed with the real hashing service.
 *
 * This used to be a hardcoded string ending `PLACEHOLDER_REPLACED_IN_PHASE_3`,
 * written when the auth module did not exist yet — and never replaced once it
 * did. The effect was quiet and total: the hash was not a valid argon2 digest,
 * so every seeded account failed verification and nobody could log in as the
 * demo or admin user. Seeding appeared to succeed, which is why it survived.
 *
 * Computed once and reused, because argon2id is deliberately expensive; hashing
 * per row would make the seed noticeably slow for no benefit.
 */
const DEMO_PASSWORD_HASH = await hashPassword(DEMO_PASSWORD);

/** Deterministic short codes so seeded links are stable across resets. */
const SEED_CODES = {
  github: 'gh00001',
  docs: 'dev-docs',
  expired: 'exp0001',
  disabled: 'dis0001',
  protected: 'sec0001',
  capped: 'cap0001',
  anonymous: 'anon001',
} as const;

const DAY_MS = 86_400_000;

async function main(): Promise<void> {
  console.log('Seeding database…');

  // --- Users -------------------------------------------------------------
  const demoUser = await prisma.user.upsert({
    where: { email: 'demo@shortly.dev' },
    /**
     * The password is refreshed on every run, rather than `update: {}`.
     *
     * An empty update makes the seed a no-op for an account that already exists,
     * which is exactly what hid the placeholder-hash bug: re-seeding reported
     * success and left the unusable credential in place. Rewriting the hash means
     * re-running the seed genuinely repairs a broken login.
     */
    update: { passwordHash: DEMO_PASSWORD_HASH },
    create: {
      email: 'demo@shortly.dev',
      name: 'Demo User',
      passwordHash: DEMO_PASSWORD_HASH,
      role: 'USER',
      emailVerified: true,
    },
  });

  const adminUser = await prisma.user.upsert({
    where: { email: 'admin@shortly.dev' },
    // Role as well as password: an account demoted by hand during testing is
    // restored, so the admin console is always reachable after a seed.
    update: { passwordHash: DEMO_PASSWORD_HASH, role: 'ADMIN' },
    create: {
      email: 'admin@shortly.dev',
      name: 'Admin User',
      passwordHash: DEMO_PASSWORD_HASH,
      role: 'ADMIN',
      emailVerified: true,
    },
  });

  console.log(`  users: ${demoUser.email}, ${adminUser.email}`);

  // --- Links, one per interesting state -----------------------------------
  const now = Date.now();

  const links = [
    {
      shortCode: SEED_CODES.github,
      originalUrl: 'https://github.com/SinghCharanjeet11/Shortly',
      title: 'Shortly on GitHub',
      userId: demoUser.id,
      clickCount: 128,
    },
    {
      shortCode: SEED_CODES.docs,
      originalUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/302',
      title: 'MDN — 302 Found',
      userId: demoUser.id,
      clickCount: 42,
    },
    {
      // Already expired: the redirect must answer 410 Gone, not 302.
      shortCode: SEED_CODES.expired,
      originalUrl: 'https://example.com/black-friday-sale',
      title: 'Expired campaign',
      userId: demoUser.id,
      expiresAt: new Date(now - 2 * DAY_MS),
      clickCount: 310,
    },
    {
      // Manually paused. Distinct from expired, and from deleted.
      shortCode: SEED_CODES.disabled,
      originalUrl: 'https://example.com/paused-landing-page',
      title: 'Paused link',
      userId: demoUser.id,
      isActive: false,
      clickCount: 7,
    },
    {
      // Password-protected: the redirect must challenge before resolving.
      shortCode: SEED_CODES.protected,
      originalUrl: 'https://example.com/confidential-report',
      title: 'Password-protected link',
      userId: demoUser.id,
      passwordHash: DEMO_PASSWORD_HASH,
      clickCount: 3,
    },
    {
      // Click cap already reached — should behave as exhausted, not as expired.
      shortCode: SEED_CODES.capped,
      originalUrl: 'https://example.com/limited-offer',
      title: 'Click-capped link',
      userId: demoUser.id,
      maxClicks: 50,
      clickCount: 50,
    },
    {
      // Anonymous: userId stays null. Proves the dashboard's ownership filter
      // never accidentally surfaces links that belong to nobody.
      shortCode: SEED_CODES.anonymous,
      originalUrl: 'https://example.com/shared-without-an-account',
      title: null,
      userId: null,
      clickCount: 15,
    },
  ];

  for (const link of links) {
    await prisma.url.upsert({
      where: { shortCode: link.shortCode },
      update: {},
      create: link,
    });
  }

  console.log(`  links: ${links.length} across active/expired/disabled/protected/capped/anonymous`);

  // --- Clicks -------------------------------------------------------------
  // Backfill 30 days of history on one link so the analytics time-series chart
  // has a realistic shape to render as soon as Phase 6 lands.
  const analyticsTarget = await prisma.url.findUnique({
    where: { shortCode: SEED_CODES.github },
  });

  if (analyticsTarget) {
    // Replace rather than append, so re-running the seed doesn't inflate counts.
    await prisma.click.deleteMany({ where: { urlId: analyticsTarget.id } });

    const countries = ['US', 'IN', 'GB', 'DE', 'BR'] as const;
    const devices = ['desktop', 'mobile', 'tablet'] as const;
    const browsers = ['Chrome', 'Firefox', 'Safari', 'Edge'] as const;

    const clicks = Array.from({ length: 120 }, (_, i) => {
      const daysAgo = Math.floor((i / 120) * 30);
      return {
        urlId: analyticsTarget.id,
        clickedAt: new Date(now - daysAgo * DAY_MS - (i % 24) * 3_600_000),
        // Deliberately a fake fixed-length value, not a hash of a real IP — the
        // seed must never invent plausible personal data.
        ipHash: `seed${String(i).padStart(60, '0')}`,
        country: countries[i % countries.length]!,
        deviceType: devices[i % devices.length]!,
        browser: browsers[i % browsers.length]!,
        os: 'Windows',
        referrer: i % 3 === 0 ? 'https://twitter.com/' : null,
        isBot: i % 20 === 0,
      };
    });

    // One statement instead of 120 round-trips.
    await prisma.click.createMany({ data: clicks });
    console.log(`  clicks: ${clicks.length} over 30 days on /${SEED_CODES.github}`);
  }

  console.log('Seed complete.');
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    // Non-zero exit so a failed seed fails CI instead of passing silently.
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
