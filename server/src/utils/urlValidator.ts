/**
 * SSRF-safe destination URL validation.
 *
 * ## Why a URL shortener needs this
 *
 * A shortener accepts a URL from an anonymous user and later makes that URL
 * reachable from our infrastructure. Two distinct attacks follow:
 *
 *  1. **Server-Side Request Forgery.** Any feature that fetches the destination
 *     — link-preview scraping, favicon fetching, safe-browsing checks — becomes
 *     an open proxy into our private network. `http://169.254.169.254/` is the
 *     cloud metadata endpoint on AWS, GCP and Azure; on a misconfigured instance
 *     it hands out IAM credentials to anyone who can make us request it.
 *
 *  2. **Redirect laundering.** `https://our-trusted-domain/abc123` that lands on
 *     `http://192.168.1.1/admin?action=reset` borrows our domain's reputation to
 *     bypass a victim's network controls.
 *
 * ## Why a hostname blocklist alone is not enough
 *
 * Blocking the string "localhost" stops nothing. All of these reach loopback:
 *
 *     http://127.0.0.1        http://2130706433      (decimal-encoded IPv4)
 *     http://[::1]            http://[::ffff:127.0.0.1]  (IPv4-mapped IPv6)
 *     http://127.1            http://attacker.com    (A record → 127.0.0.1)
 *
 * The last one is the decisive case: an attacker controls DNS, so *any*
 * hostname can point at a private address. That is why this module resolves the
 * hostname and checks **every returned address**, rather than pattern-matching
 * the URL text.
 *
 * ## The gap we are honest about
 *
 * This is validate-time checking. A determined attacker can still win a DNS
 * rebinding race — pass validation with a public IP, then flip DNS to
 * 127.0.0.1 before the fetch. The real fix is to pin the validated IP and
 * connect to *that*, at fetch time. Nothing in Shortly fetches destinations yet;
 * when link-preview scraping arrives, it must pin the address rather than
 * re-resolve. Recorded in docs/DESIGN.md.
 */

import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { BlockedUrlError, InvalidUrlError } from '../common/errors.js';
import { env } from '../config/env.js';
import { logger } from '../common/logger.js';

/** Only these ever become redirect targets. `javascript:` and `data:` are XSS. */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Hostnames rejected before we even resolve them.
 *
 * This is a fast path and a defence-in-depth layer, never the primary control —
 * the IP checks below are what actually make this safe.
 */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  // Cloud metadata services, by name.
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

/**
 * Blocked IPv4 ranges, as [first octet-matching predicate] rules.
 *
 * Every entry is here for a reason, not for completeness:
 *   0.0.0.0/8        "this network" — 0.0.0.0 often means "all interfaces"
 *   10/8, 172.16/12, 192.168/16   RFC 1918 private
 *   100.64/10        CGNAT — carrier-internal, still not public
 *   127/8            loopback (note: the WHOLE /8, not just 127.0.0.1)
 *   169.254/16       link-local — contains the 169.254.169.254 metadata endpoint
 *   192.0.0/24       IETF protocol assignments
 *   192.0.2, 198.51.100, 203.0.113   documentation ranges
 *   198.18/15        benchmarking
 *   224/4            multicast
 *   240/4            reserved, includes 255.255.255.255 broadcast
 */
function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    // Unparseable as IPv4 — treat as blocked rather than assume it is safe.
    return true;
  }
  const [a, b] = parts as [number, number, number, number];

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 + 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51) return true; // 198.51.100.0/24
  if (a === 203 && b === 0) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224/4 multicast + 240/4 reserved

  return false;
}

/**
 * Blocked IPv6 ranges.
 *
 * The IPv4-mapped case (`::ffff:127.0.0.1`) is the one that catches people: it
 * is an IPv6 address that routes to an IPv4 destination, so it must be unwrapped
 * and re-checked against the IPv4 rules or loopback slips straight through.
 */
function isBlockedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');

  if (normalized === '::1' || normalized === '::') return true; // loopback / unspecified

  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible — unwrap and re-check.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped?.[1]) return isBlockedIPv4(mapped[1]);

  // Some resolvers emit the mapped form in hex (::ffff:7f00:1).
  if (normalized.startsWith('::ffff:')) return true;

  const firstGroup = normalized.split(':')[0] ?? '';
  if (firstGroup.startsWith('fc') || firstGroup.startsWith('fd')) return true; // fc00::/7 ULA
  if (firstGroup.startsWith('fe8') || firstGroup.startsWith('fe9')) return true; // fe80::/10
  if (firstGroup.startsWith('fea') || firstGroup.startsWith('feb')) return true; // fe80::/10
  if (firstGroup.startsWith('ff')) return true; // ff00::/8 multicast

  return false;
}

/** True when an IP literal is in any range we refuse to reach. */
export function isBlockedIpAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIPv4(ip);
  if (version === 6) return isBlockedIPv6(ip);
  // Not a valid IP at all — fail closed.
  return true;
}

export interface ValidatedUrl {
  /** The URL after normalisation, safe to persist. */
  normalizedUrl: string;
  hostname: string;
}

/**
 * Validates and normalises a destination URL.
 *
 * @throws {InvalidUrlError} the URL cannot be parsed or uses a rejected protocol
 * @throws {BlockedUrlError} the URL resolves to an address we refuse to reach
 */
export async function validateDestinationUrl(rawUrl: string): Promise<ValidatedUrl> {
  // --- 1. Parse -----------------------------------------------------------
  // `URL.parse` returns null instead of throwing (Node 22+), so a malformed URL
  // is an ordinary branch rather than a try/catch.
  const parsed = URL.parse(rawUrl.trim());
  if (!parsed) {
    throw new InvalidUrlError('That does not look like a valid URL');
  }

  // --- 2. Protocol allowlist ---------------------------------------------
  // Re-checked here even though the Zod schema already enforces it: this
  // function is the security boundary, and it must hold on its own for any
  // caller — including future internal ones that never touch a request schema.
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new InvalidUrlError('Only http:// and https:// URLs can be shortened');
  }

  // --- 3. Credentials in the URL -----------------------------------------
  // `https://user:pass@host/` would persist someone's credentials in our
  // database and leak them in every analytics view and referrer header.
  if (parsed.username || parsed.password) {
    throw new InvalidUrlError('URLs containing credentials cannot be shortened');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    throw new InvalidUrlError('URL must include a hostname');
  }

  /**
   * Strip the brackets from an IPv6 host.
   *
   * The WHATWG URL parser **keeps** them: `new URL('http://[::1]:3000').hostname`
   * is the string `'[::1]'`, not `'::1'`. That matters a great deal here —
   * `isIP('[::1]')` returns 0, so a bracketed address would sail past the
   * literal-IP branch below and fall through to DNS resolution, which is exactly
   * the bypass this whole module exists to prevent.
   */
  const bareHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

  /**
   * Escape hatch for local development, where `http://localhost:3000` is a
   * perfectly reasonable thing to shorten. Defaults to **false**, so the secure
   * behaviour is what ships unless someone opts out explicitly.
   */
  if (env.SSRF_ALLOW_PRIVATE_HOSTS) {
    return { normalizedUrl: parsed.toString(), hostname };
  }

  // --- 4. Hostname blocklist (fast path) ---------------------------------
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new BlockedUrlError('URLs pointing to internal hosts cannot be shortened');
  }
  // `.localhost` and `.internal` are reserved TLDs that resolve internally.
  if (hostname.endsWith('.localhost') || hostname.endsWith('.internal')) {
    throw new BlockedUrlError('URLs pointing to internal hosts cannot be shortened');
  }

  // --- 5. Literal IP addresses -------------------------------------------
  // When the host is already an IP there is nothing to resolve; check directly.
  // Uses `bareHost` so bracketed IPv6 literals are recognised — see above.
  if (isIP(bareHost) !== 0) {
    if (isBlockedIpAddress(bareHost)) {
      throw new BlockedUrlError(
        'URLs pointing to private or reserved IP addresses cannot be shortened',
      );
    }
    return { normalizedUrl: parsed.toString(), hostname };
  }

  // --- 6. Resolve DNS and check EVERY address ----------------------------
  // This is the check that actually matters. A hostname the attacker controls
  // can have an A record pointing at 127.0.0.1, so the name tells us nothing —
  // only the resolved addresses do. `all: true` because a host with several
  // records must be rejected if *any* of them is internal.
  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(hostname, { all: true });
  } catch (error) {
    // NXDOMAIN and friends. We deliberately reject rather than allow: a link to
    // a domain that does not resolve is useless anyway, and failing closed is
    // the right default for a security check.
    logger.debug({ hostname, err: error }, 'DNS lookup failed during URL validation');
    throw new BlockedUrlError('The destination hostname could not be resolved');
  }

  if (addresses.length === 0) {
    throw new BlockedUrlError('The destination hostname could not be resolved');
  }

  for (const { address } of addresses) {
    if (isBlockedIpAddress(address)) {
      logger.warn(
        { hostname, resolvedTo: address },
        'blocked URL resolving to a private address (possible SSRF attempt)',
      );
      throw new BlockedUrlError(
        'URLs pointing to private or reserved IP addresses cannot be shortened',
      );
    }
  }

  return { normalizedUrl: parsed.toString(), hostname };
}
