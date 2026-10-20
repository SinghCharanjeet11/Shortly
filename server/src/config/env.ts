/**
 * Environment configuration — validated once, at boot.
 *
 * The rule this file enforces: **the process must not start with invalid
 * configuration.** A missing JWT secret should crash the container on startup
 * (where an orchestrator notices and refuses the rollout), not surface as an
 * `undefined` three hours later when the first user tries to log in.
 *
 * Everything downstream imports the frozen, fully-typed `env` object. No module
 * anywhere else in the codebase reads `process.env` directly — that is what makes
 * the whole configuration surface auditable from a single file.
 */

import { z } from 'zod';
import { SHORT_CODE_LENGTH } from '@shortly/shared';

/**
 * Duration strings accepted by the JWT library, e.g. `15m`, `7d`, `900s`.
 * Validating the *format* here means a typo like `15mins` fails at boot rather
 * than producing a token with a silently wrong lifetime.
 */
const durationSchema = z.string().regex(/^\d+[smhd]$/, {
  error: 'Must be a duration like 30s, 15m, 24h or 7d',
});

const envSchema = z.object({
  // --- Runtime -----------------------------------------------------------
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  // 'silent' disables logging entirely — used by the test suite so runs are not
  // buried under log output. It is a real Pino level, not a special case.
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // --- Public origins ----------------------------------------------------
  /**
   * The origin short links are served from — this is what gets prefixed to a
   * short code to build `shortUrl`. Kept server-side so the client never has to
   * guess, and so custom domains can slot in later without a frontend change.
   */
  BASE_URL: z.url().default('http://localhost:4000'),
  /** The frontend origin. Used as the CORS allowlist — never `*`, because we send credentials. */
  CLIENT_URL: z.url().default('http://localhost:5173'),

  // --- Data stores -------------------------------------------------------
  DATABASE_URL: z.url({ error: 'DATABASE_URL must be a valid postgresql:// connection string' }),
  REDIS_URL: z.url({ error: 'REDIS_URL must be a valid redis:// connection string' }),

  // --- Auth --------------------------------------------------------------
  /**
   * Two *different* secrets on purpose. If the access-token secret leaks, an
   * attacker can forge short-lived access tokens but cannot mint refresh tokens,
   * so the compromise expires on its own instead of being self-renewing.
   *
   * 32 characters is the enforced floor; generate with:
   *   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   */
  JWT_ACCESS_SECRET: z
    .string()
    .min(32, { error: 'JWT_ACCESS_SECRET must be at least 32 characters' }),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32, { error: 'JWT_REFRESH_SECRET must be at least 32 characters' }),
  /** Short by design: a stolen access token is only useful for this long. */
  JWT_ACCESS_TTL: durationSchema.default('15m'),
  /** Long-lived but single-use — rotated on every refresh, so reuse is detectable. */
  JWT_REFRESH_TTL: durationSchema.default('7d'),

  // --- Privacy -----------------------------------------------------------
  /**
   * Server-side pepper mixed into `sha256(ip + pepper)` before a click is stored.
   * Without it, the IP space is small enough to brute-force a hash back to the
   * original address, which would make "we don't store IPs" untrue.
   */
  IP_HASH_PEPPER: z.string().min(32, { error: 'IP_HASH_PEPPER must be at least 32 characters' }),

  // --- SSRF protection ---------------------------------------------------
  /**
   * Allows shortening URLs that point at private/loopback addresses.
   *
   * Defaults to **false** so the secure behaviour is what ships. Local
   * development is the only legitimate reason to enable it — shortening
   * `http://localhost:3000` is otherwise correctly rejected.
   *
   * Turning this on in production re-opens the SSRF hole described in
   * `utils/urlValidator.ts`. It exists as an explicit, greppable opt-in rather
   * than as a silent `NODE_ENV === 'development'` branch, because the latter is
   * the kind of implicit weakening that reaches production unnoticed.
   */
  SSRF_ALLOW_PRIVATE_HOSTS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),

  /**
   * Fetch each new link's destination to fill in its title.
   *
   * On by default — it is what makes a dashboard readable — but it is the one
   * feature that makes this server request arbitrary third-party URLs, so an
   * operator who wants no outbound traffic at all can turn it off here. The
   * fetch itself is SSRF-hardened either way; see `utils/safeFetch.ts`.
   */
  LINK_PREVIEW_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // --- Short codes -------------------------------------------------------
  SHORT_CODE_STRATEGY: z.enum(['random', 'hash']).default('random'),
  SHORT_CODE_LENGTH: z.coerce.number().int().min(4).max(16).default(SHORT_CODE_LENGTH),
  /**
   * Bounded retry on a unique-constraint collision. Five attempts is effectively
   * unreachable at our key-space size; the bound exists so that a genuine bug
   * (an exhausted keyspace, a broken RNG) fails loudly instead of looping forever.
   */
  SHORT_CODE_MAX_RETRIES: z.coerce.number().int().min(1).max(10).default(5),

  // --- Cache -------------------------------------------------------------
  /** How long a resolved link stays hot in Redis. Invalidated eagerly on update/delete. */
  CACHE_URL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  /**
   * Negative caching: remember "this code does not exist" briefly so a bot walking
   * random codes hits Redis instead of Postgres. Deliberately short, so a newly
   * created link never appears broken for long.
   */
  CACHE_NEGATIVE_TTL_SECONDS: z.coerce.number().int().positive().default(60),

  // --- Rate limits -------------------------------------------------------
  RATE_LIMIT_ANON_CREATE_PER_HOUR: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_AUTH_CREATE_PER_HOUR: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_LOGIN_PER_15MIN: z.coerce.number().int().positive().default(5),

  // --- Infrastructure ----------------------------------------------------
  /**
   * Number of reverse proxies in front of the app. Express uses this to decide
   * which entry in `X-Forwarded-For` is the real client IP.
   *
   * Getting this wrong is a real vulnerability, not a config nit: too permissive
   * and a client can spoof the header to defeat per-IP rate limiting.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
});

/** The validated shape of our configuration. */
export type Env = z.infer<typeof envSchema>;

/**
 * Parses `process.env` and exits the process on failure.
 *
 * We print every problem at once rather than failing on the first — someone
 * setting up the project locally should learn about all four missing variables
 * in one run, not across four restarts.
 */
function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  • ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');

    // Deliberately console.error, not the logger: the logger is configured *from*
    // this object, so it does not exist yet at this point in the boot sequence.
    console.error(`\n✖ Invalid environment configuration:\n\n${issues}\n`);
    console.error('  Copy .env.example to .env and fill in the missing values.\n');
    process.exit(1);
  }

  return result.data;
}

/**
 * Frozen so that no module can mutate configuration at runtime — config drift
 * between two parts of a running process is close to impossible to debug.
 */
export const env: Readonly<Env> = Object.freeze(loadEnv());

// Convenience flags. These read better at call sites than string comparisons,
// and they keep the literal 'production' from being scattered across the codebase.
export const isProduction = env.NODE_ENV === 'production';
export const isDevelopment = env.NODE_ENV === 'development';
export const isTest = env.NODE_ENV === 'test';
