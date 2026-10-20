/**
 * Country and city resolution.
 *
 * ## Why there is no GeoIP database here
 *
 * The obvious implementation bundles MaxMind GeoLite2 or `geoip-lite` and looks
 * the address up in-process. We deliberately do not, for three reasons:
 *
 *   1. **Size.** The dataset is tens of megabytes and inflates every container
 *      image and cold start, for one string per click.
 *   2. **Staleness.** IP-to-country allocations change constantly. A bundled
 *      database is wrong the moment it ships and needs a recurring update job.
 *   3. **It is usually already done.** Anything deployed behind Cloudflare,
 *      Vercel, Fastly or AWS CloudFront receives the country as a request
 *      header — resolved by infrastructure with a live dataset, for free.
 *
 * So we read the header the edge already set. When there is no CDN in front
 * (local development, a bare VM), country is simply `null` and the analytics UI
 * shows "Unknown" — which is the honest answer rather than a fabricated one.
 *
 * Dropping in a MaxMind lookup later means implementing this one function.
 */

/**
 * Country headers, in priority order.
 *
 * Each is set by the edge provider itself and cannot be forged by a client —
 * provided the app is genuinely behind that provider. See `TRUST_PROXY_HOPS`:
 * the same caveat that applies to `req.ip` applies here.
 */
const COUNTRY_HEADERS = [
  'cf-ipcountry', // Cloudflare
  'x-vercel-ip-country', // Vercel
  'x-country-code', // Fastly and several others
  'cloudfront-viewer-country', // AWS CloudFront
] as const;

/** ISO 3166-1 alpha-2: exactly two letters. Matches the `VARCHAR(2)` column. */
const ISO_ALPHA2 = /^[A-Z]{2}$/;

/**
 * Resolves a country code from edge headers.
 *
 * @param headers  A lookup function over the request headers.
 * @returns Uppercase ISO alpha-2, or null when unavailable or malformed.
 */
export function resolveCountry(headers: (name: string) => string | undefined): string | null {
  for (const header of COUNTRY_HEADERS) {
    const value = headers(header)?.trim().toUpperCase();

    // Cloudflare sends 'XX' for anonymised or unknown addresses (Tor, some
    // VPNs). Treated as unknown rather than stored as a fake country.
    if (!value || value === 'XX' || value === 'T1') continue;

    // Validated rather than trusted: an unexpected value would otherwise
    // overflow the VARCHAR(2) column and fail the insert for the whole batch.
    if (ISO_ALPHA2.test(value)) return value;
  }

  return null;
}

/**
 * City headers, in priority order.
 *
 * Fewer providers send a city than a country, and Cloudflare only does so with
 * its "Add visitor location headers" managed transform switched on. Fastly's
 * `x-country-code` has no city counterpart, so it is absent here.
 */
const CITY_HEADERS = [
  'cf-ipcity', // Cloudflare (managed transform)
  'x-vercel-ip-city', // Vercel - percent-encoded, e.g. `S%C3%A3o%20Paulo`
  'cloudfront-viewer-city', // AWS CloudFront
] as const;

/**
 * Long enough for any real place name, short enough that a hostile header
 * cannot bloat the clicks table. The longest official city names run to ~85
 * characters; anything past 100 is not a city.
 */
const MAX_CITY_LENGTH = 100;

/**
 * Letters in any script, plus the punctuation real place names use:
 * `Saint-Etienne`, `St. John's`, `Washington, D.C.`. Anything else - markup,
 * control characters - is rejected rather than stored and later rendered.
 */
const CITY_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M}\s.'\u2019,()-]*$/u;

/** Decodes Vercel's percent-encoding, tolerating headers that are not encoded. */
function decodeHeader(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A stray `%` in an unencoded value - use it as-is and let validation decide.
    return value;
  }
}

/**
 * Resolves a city name from edge headers.
 *
 * @returns The city as the edge reported it, or null when unavailable or
 *   implausible.
 */
export function resolveCity(headers: (name: string) => string | undefined): string | null {
  for (const header of CITY_HEADERS) {
    const raw = headers(header);
    if (!raw) continue;

    const value = decodeHeader(raw).trim();
    if (value && value.length <= MAX_CITY_LENGTH && CITY_PATTERN.test(value)) return value;
  }

  return null;
}
