/**
 * Constants that BOTH the server and the client must agree on.
 *
 * Anything in here is a contract, not a preference. If the server enforces a
 * 2048-character URL limit but the client's form allows 4096, users hit a
 * server-side rejection they could have been warned about while typing. Defining
 * the limit once removes that entire class of drift.
 */

// ---------------------------------------------------------------------------
// Short codes
// ---------------------------------------------------------------------------

/**
 * Base62 alphabet: digits + uppercase + lowercase.
 *
 * Base62 (not base64) because a short code travels inside a URL path, and
 * base64's `+` and `/` would require percent-encoding — which defeats the entire
 * purpose of a *short* link.
 */
export const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Default generated code length.
 *
 * 62^7 ≈ 3.52 trillion combinations. At a sustained 1M new links/day that is
 * roughly 9,600 years of headroom, and with 1 billion links stored the collision
 * probability on any single insert is about 0.03% — low enough that a bounded
 * retry against the unique constraint is a complete solution.
 */
export const SHORT_CODE_LENGTH = 7;

/** Custom aliases may be shorter than generated codes, but not absurdly so. */
export const MIN_CUSTOM_ALIAS_LENGTH = 3;
export const MAX_CUSTOM_ALIAS_LENGTH = 32;

/**
 * A custom alias may contain letters, digits, hyphens and underscores only.
 *
 * Excluding dots avoids ambiguity with file extensions, and excluding slashes
 * keeps a code to exactly one path segment.
 */
export const CUSTOM_ALIAS_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * Paths that can never be claimed as a custom alias.
 *
 * The redirect handler lives at the application root (`GET /:code`) so that links
 * stay short. That means an alias like "api" would shadow the real `/api` router.
 * This blocklist is the boundary between user-controlled and system-owned paths.
 */
export const RESERVED_SHORT_CODES: readonly string[] = [
  'api',
  'admin',
  'auth',
  'login',
  'logout',
  'register',
  'signup',
  'signin',
  'dashboard',
  'settings',
  'account',
  'profile',
  'health',
  'ready',
  'metrics',
  'docs',
  'static',
  'assets',
  'public',
  'favicon.ico',
  'robots.txt',
  'sitemap.xml',
  'about',
  'pricing',
  'terms',
  'privacy',
  'support',
  'help',
  'contact',
  'new',
  'edit',
  'delete',
  'qr',
  'analytics',
  'stats',
  'unlock',
  'www',
  'app',
] as const;

// ---------------------------------------------------------------------------
// Field limits
// ---------------------------------------------------------------------------

/**
 * 2048 characters is the practical ceiling: it is the historical Internet
 * Explorer address-bar limit and remains the de-facto safe maximum that every
 * browser, proxy and CDN handles without truncation.
 */
export const MAX_URL_LENGTH = 2048;
export const MAX_TITLE_LENGTH = 120;

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_EMAIL_LENGTH = 254; // RFC 5321 maximum path length
export const MAX_NAME_LENGTH = 80;

/** Upper bound on a single bulk-create request, to keep one call from monopolising a worker. */
export const MAX_BULK_URLS = 100;

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export const USER_ROLES = ['USER', 'ADMIN'] as const;
