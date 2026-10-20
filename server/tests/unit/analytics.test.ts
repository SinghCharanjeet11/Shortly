/**
 * Analytics primitives: User-Agent parsing, bot detection, geo resolution and
 * range handling.
 *
 * The pipeline itself (queue → worker → batched insert) needs Redis, Postgres
 * and a running worker; it is covered by integration tests in Phase 9. What is
 * testable in isolation is the classification logic that decides what each click
 * row actually says.
 */

import { describe, expect, it } from 'vitest';
import { isBotUserAgent, parseUserAgent, normalizeReferrer } from '../../src/utils/userAgent.js';
import { resolveCity, resolveCountry } from '../../src/utils/geo.js';
import {
  rangeToBucket,
  rangeToStartDate,
} from '../../src/modules/analytics/analytics.repository.js';

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

describe('bot detection', () => {
  it('flags link-preview crawlers', () => {
    /**
     * These are the ones that actually distort a link's numbers. Post a URL in
     * Slack and Slackbot fetches it immediately; without filtering, the owner
     * sees "clicks" nobody made.
     */
    expect(isBotUserAgent('Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)')).toBe(true);
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Discordbot/2.0)')).toBe(true);
    expect(isBotUserAgent('Twitterbot/1.0')).toBe(true);
    expect(isBotUserAgent('facebookexternalhit/1.1')).toBe(true);
    expect(isBotUserAgent('WhatsApp/2.23')).toBe(true);
  });

  it('flags search-engine crawlers', () => {
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isBotUserAgent('Mozilla/5.0 (compatible; bingbot/2.0)')).toBe(true);
  });

  it('flags scripted HTTP clients', () => {
    expect(isBotUserAgent('curl/8.4.0')).toBe(true);
    expect(isBotUserAgent('Wget/1.21.3')).toBe(true);
    expect(isBotUserAgent('python-requests/2.31.0')).toBe(true);
    expect(isBotUserAgent('axios/1.6.0')).toBe(true);
    expect(isBotUserAgent('Go-http-client/2.0')).toBe(true);
  });

  it('treats a missing User-Agent as a bot', () => {
    // Every mainstream browser sends one. Scripts and scanners are what omit it.
    expect(isBotUserAgent(null)).toBe(true);
    expect(isBotUserAgent(undefined)).toBe(true);
    expect(isBotUserAgent('')).toBe(true);
  });

  it('does not flag real browsers', () => {
    // The costly false positive: silently discarding genuine traffic.
    expect(isBotUserAgent(CHROME)).toBe(false);
    expect(isBotUserAgent(IPHONE)).toBe(false);
    expect(isBotUserAgent('Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/121.0')).toBe(
      false,
    );
  });

  it('matches case-insensitively', () => {
    expect(isBotUserAgent('SLACKBOT')).toBe(true);
    expect(isBotUserAgent('CURL/8.0')).toBe(true);
  });
});

describe('parseUserAgent', () => {
  it('extracts desktop browser and OS', () => {
    const parsed = parseUserAgent(CHROME);
    expect(parsed.browser).toBe('Chrome');
    expect(parsed.os).toBe('Windows');
    // ua-parser-js leaves device.type undefined for desktops; we default it so
    // charts never render an unlabelled slice.
    expect(parsed.deviceType).toBe('desktop');
    expect(parsed.isBot).toBe(false);
  });

  it('identifies mobile devices', () => {
    const parsed = parseUserAgent(IPHONE);
    expect(parsed.deviceType).toBe('mobile');
    expect(parsed.os).toBe('iOS');
    expect(parsed.isBot).toBe(false);
  });

  it('returns Unknown rather than null for unparseable input', () => {
    // Null would produce an unlabelled group in every breakdown.
    const parsed = parseUserAgent('some-nonsense-string');
    expect(parsed.browser).toBe('Unknown');
    expect(parsed.os).toBe('Unknown');
  });

  it('handles a missing User-Agent without throwing', () => {
    const parsed = parseUserAgent(null);
    expect(parsed).toEqual({
      deviceType: 'Unknown',
      browser: 'Unknown',
      os: 'Unknown',
      isBot: true,
    });
  });
});

describe('normalizeReferrer', () => {
  it('reduces a referrer to its hostname', () => {
    // The useful question is which *site* sends traffic, not which exact page.
    expect(normalizeReferrer('https://twitter.com/user/status/123')).toBe('twitter.com');
    expect(normalizeReferrer('https://news.ycombinator.com/item?id=1')).toBe(
      'news.ycombinator.com',
    );
  });

  it('discards query strings, which can carry tokens or search terms', () => {
    // A full referrer often contains session identifiers we have no business
    // storing. Keeping only the host removes that risk entirely.
    const normalized = normalizeReferrer('https://example.com/page?session=secret&q=private');
    expect(normalized).toBe('example.com');
    expect(normalized).not.toContain('secret');
    expect(normalized).not.toContain('private');
  });

  it('returns null for a direct visit or malformed value', () => {
    expect(normalizeReferrer(null)).toBeNull();
    expect(normalizeReferrer('')).toBeNull();
    expect(normalizeReferrer('not a url')).toBeNull();
  });
});

describe('resolveCountry', () => {
  const from = (headers: Record<string, string>) => (name: string) => headers[name];

  it('reads the Cloudflare header', () => {
    expect(resolveCountry(from({ 'cf-ipcountry': 'US' }))).toBe('US');
  });

  it('supports Vercel, Fastly and CloudFront', () => {
    expect(resolveCountry(from({ 'x-vercel-ip-country': 'GB' }))).toBe('GB');
    expect(resolveCountry(from({ 'x-country-code': 'DE' }))).toBe('DE');
    expect(resolveCountry(from({ 'cloudfront-viewer-country': 'JP' }))).toBe('JP');
  });

  it('uppercases and trims', () => {
    expect(resolveCountry(from({ 'cf-ipcountry': ' in ' }))).toBe('IN');
  });

  it('treats Cloudflare anonymised codes as unknown', () => {
    // XX and T1 mean Tor or an anonymising proxy — not a real country, and
    // storing them as one would be a fabricated data point.
    expect(resolveCountry(from({ 'cf-ipcountry': 'XX' }))).toBeNull();
    expect(resolveCountry(from({ 'cf-ipcountry': 'T1' }))).toBeNull();
  });

  it('rejects anything that is not ISO alpha-2', () => {
    // The column is VARCHAR(2); an unvalidated value would fail the insert for
    // the entire batch, not just this row.
    expect(resolveCountry(from({ 'cf-ipcountry': 'UNITED STATES' }))).toBeNull();
    expect(resolveCountry(from({ 'cf-ipcountry': 'U1' }))).toBeNull();
    expect(resolveCountry(from({ 'cf-ipcountry': '12' }))).toBeNull();
  });

  it('returns null when no CDN header is present', () => {
    // Local development, or a bare VM. "Unknown" is the honest answer.
    expect(resolveCountry(from({}))).toBeNull();
  });
});

describe('resolveCity', () => {
  const from = (headers: Record<string, string>) => (name: string) => headers[name];

  it('reads Cloudflare, Vercel and CloudFront', () => {
    expect(resolveCity(from({ 'cf-ipcity': 'London' }))).toBe('London');
    expect(resolveCity(from({ 'x-vercel-ip-city': 'Berlin' }))).toBe('Berlin');
    expect(resolveCity(from({ 'cloudfront-viewer-city': 'Seattle' }))).toBe('Seattle');
  });

  it("decodes Vercel's percent-encoding", () => {
    expect(resolveCity(from({ 'x-vercel-ip-city': 'S%C3%A3o%20Paulo' }))).toBe('S\u00e3o Paulo');
  });

  it('keeps the punctuation and scripts real place names use', () => {
    expect(resolveCity(from({ 'cf-ipcity': "St. John's" }))).toBe("St. John's");
    expect(resolveCity(from({ 'cf-ipcity': 'Saint-\u00c9tienne' }))).toBe('Saint-\u00c9tienne');
    expect(resolveCity(from({ 'cf-ipcity': '\u6771\u4eac' }))).toBe('\u6771\u4eac');
  });

  it('survives a malformed percent sequence', () => {
    // `%ZZ` cannot be decoded; the raw value then fails validation on the `%`.
    expect(resolveCity(from({ 'x-vercel-ip-city': 'Bad%ZZ' }))).toBeNull();
  });

  it('rejects markup and absurd lengths', () => {
    // The value is rendered in the dashboard; it must never carry markup.
    expect(resolveCity(from({ 'cf-ipcity': '<script>alert(1)</script>' }))).toBeNull();
    expect(resolveCity(from({ 'cf-ipcity': 'a'.repeat(101) }))).toBeNull();
  });

  it('returns null when no header is present', () => {
    expect(resolveCity(from({}))).toBeNull();
  });
});

describe('analytics ranges', () => {
  it('maps each range to a window start', () => {
    const now = Date.now();
    const day = rangeToStartDate('24h');
    expect(day).not.toBeNull();
    expect(now - day!.getTime()).toBeCloseTo(86_400_000, -3);
  });

  it('returns null for "all", meaning no lower bound', () => {
    expect(rangeToStartDate('all')).toBeNull();
  });

  it('buckets hourly for 24h and daily beyond', () => {
    // A 90-day range bucketed hourly would return 2160 points — unreadable in a
    // chart and needlessly expensive to compute.
    expect(rangeToBucket('24h')).toBe('hour');
    expect(rangeToBucket('7d')).toBe('day');
    expect(rangeToBucket('90d')).toBe('day');
    expect(rangeToBucket('all')).toBe('day');
  });
});
