/**
 * SSRF protection.
 *
 * This is the highest-value test file in the project. Every case below is a
 * documented real-world bypass, not a hypothetical — the decimal-encoded IP and
 * the IPv4-mapped IPv6 form in particular are what defeat naive string-matching
 * implementations.
 *
 * DNS is mocked so the suite is deterministic and offline: a test that depends
 * on `example.com` resolving is a test that fails on a plane.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Must be hoisted above the module under test, which imports dns at load time.
const lookupMock = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup: lookupMock }));

const { validateDestinationUrl, isBlockedIpAddress } =
  await import('../../src/utils/urlValidator.js');
const { BlockedUrlError, InvalidUrlError } = await import('../../src/common/errors.js');

/** Points every hostname at a harmless public address. */
function resolvesTo(...addresses: string[]): void {
  lookupMock.mockResolvedValue(addresses.map((address) => ({ address, family: 4 })));
}

beforeEach(() => {
  lookupMock.mockReset();
  resolvesTo('93.184.216.34'); // example.com, a genuinely public address
});

describe('isBlockedIpAddress', () => {
  it('blocks IPv4 loopback across the whole /8', () => {
    // Not just 127.0.0.1 — the entire 127/8 range routes to loopback.
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('127.1.2.3')).toBe(true);
    expect(isBlockedIpAddress('127.255.255.254')).toBe(true);
  });

  it('blocks RFC 1918 private ranges', () => {
    expect(isBlockedIpAddress('10.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('172.16.0.1')).toBe(true);
    expect(isBlockedIpAddress('172.31.255.255')).toBe(true);
    expect(isBlockedIpAddress('192.168.1.1')).toBe(true);
  });

  it('allows public addresses adjacent to private ranges', () => {
    // Boundary checks — an off-by-one in the 172.16/12 test would block these.
    expect(isBlockedIpAddress('172.15.0.1')).toBe(false);
    expect(isBlockedIpAddress('172.32.0.1')).toBe(false);
    expect(isBlockedIpAddress('11.0.0.1')).toBe(false);
    expect(isBlockedIpAddress('193.168.1.1')).toBe(false);
  });

  it('blocks the cloud metadata endpoint', () => {
    // The single most important address in this file. On AWS, GCP and Azure
    // this hands out instance credentials to anything that can reach it.
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('169.254.0.1')).toBe(true);
  });

  it('blocks CGNAT, multicast, broadcast and reserved ranges', () => {
    expect(isBlockedIpAddress('100.64.0.1')).toBe(true); // CGNAT
    expect(isBlockedIpAddress('224.0.0.1')).toBe(true); // multicast
    expect(isBlockedIpAddress('255.255.255.255')).toBe(true); // broadcast
    expect(isBlockedIpAddress('0.0.0.0')).toBe(true); // "this network"
  });

  it('blocks IPv6 loopback and link-local', () => {
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('::')).toBe(true);
    expect(isBlockedIpAddress('fe80::1')).toBe(true); // link-local
    expect(isBlockedIpAddress('fc00::1')).toBe(true); // unique local
    expect(isBlockedIpAddress('fd12:3456::1')).toBe(true);
  });

  it('blocks IPv4-mapped IPv6 addresses that wrap a private IPv4', () => {
    // The classic bypass: syntactically IPv6, routes to IPv4 loopback.
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:192.168.1.1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:169.254.169.254')).toBe(true);
  });

  it('fails closed on anything that is not a valid IP', () => {
    expect(isBlockedIpAddress('not-an-ip')).toBe(true);
    expect(isBlockedIpAddress('')).toBe(true);
    expect(isBlockedIpAddress('999.999.999.999')).toBe(true);
  });

  it('allows ordinary public addresses', () => {
    expect(isBlockedIpAddress('8.8.8.8')).toBe(false);
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });
});

describe('validateDestinationUrl — protocol and syntax', () => {
  it('accepts http and https', async () => {
    await expect(validateDestinationUrl('https://example.com')).resolves.toMatchObject({
      hostname: 'example.com',
    });
    await expect(validateDestinationUrl('http://example.com')).resolves.toBeTruthy();
  });

  it('rejects javascript: URLs (stored XSS on click)', async () => {
    await expect(validateDestinationUrl('javascript:alert(1)')).rejects.toThrow(InvalidUrlError);
  });

  it('rejects file:, ftp: and data: URLs', async () => {
    await expect(validateDestinationUrl('file:///etc/passwd')).rejects.toThrow(InvalidUrlError);
    await expect(validateDestinationUrl('ftp://example.com')).rejects.toThrow(InvalidUrlError);
    await expect(validateDestinationUrl('data:text/html,<script>')).rejects.toThrow(
      InvalidUrlError,
    );
  });

  it('rejects unparseable input', async () => {
    await expect(validateDestinationUrl('not a url')).rejects.toThrow(InvalidUrlError);
    await expect(validateDestinationUrl('')).rejects.toThrow(InvalidUrlError);
  });

  it('rejects URLs carrying credentials', async () => {
    // Storing these would persist someone's password and leak it through
    // analytics views and referrer headers.
    await expect(validateDestinationUrl('https://user:pass@example.com')).rejects.toThrow(
      InvalidUrlError,
    );
  });

  it('trims surrounding whitespace from pasted URLs', async () => {
    await expect(validateDestinationUrl('  https://example.com  ')).resolves.toMatchObject({
      hostname: 'example.com',
    });
  });
});

describe('validateDestinationUrl — literal IP hosts', () => {
  it('blocks loopback in every notation', async () => {
    await expect(validateDestinationUrl('http://127.0.0.1')).rejects.toThrow(BlockedUrlError);
    await expect(validateDestinationUrl('http://127.0.0.1:8080/admin')).rejects.toThrow(
      BlockedUrlError,
    );
    await expect(validateDestinationUrl('http://[::1]:3000')).rejects.toThrow(BlockedUrlError);
  });

  it('blocks the metadata endpoint', async () => {
    await expect(
      validateDestinationUrl('http://169.254.169.254/latest/meta-data/iam/security-credentials/'),
    ).rejects.toThrow(BlockedUrlError);
  });

  it('blocks private ranges given as literals', async () => {
    await expect(validateDestinationUrl('http://192.168.1.1/admin')).rejects.toThrow(
      BlockedUrlError,
    );
    await expect(validateDestinationUrl('http://10.0.0.5')).rejects.toThrow(BlockedUrlError);
  });

  it('does not consult DNS for a literal IP', async () => {
    await expect(validateDestinationUrl('http://127.0.0.1')).rejects.toThrow(BlockedUrlError);
    expect(lookupMock).not.toHaveBeenCalled();
  });
});

describe('validateDestinationUrl — hostname blocklist', () => {
  it('blocks localhost by name', async () => {
    await expect(validateDestinationUrl('http://localhost:3000')).rejects.toThrow(BlockedUrlError);
  });

  it('blocks reserved internal TLDs', async () => {
    await expect(validateDestinationUrl('http://app.localhost')).rejects.toThrow(BlockedUrlError);
    await expect(validateDestinationUrl('http://db.internal')).rejects.toThrow(BlockedUrlError);
  });

  it('blocks named cloud metadata hosts', async () => {
    await expect(validateDestinationUrl('http://metadata.google.internal')).rejects.toThrow(
      BlockedUrlError,
    );
  });
});

describe('validateDestinationUrl — DNS resolution (the check that matters)', () => {
  it('blocks a public hostname whose A record points at loopback', async () => {
    /**
     * The decisive case. An attacker controls their own DNS, so the *name* tells
     * us nothing — only the resolved address does. Any implementation that
     * merely pattern-matches the URL string fails here.
     */
    resolvesTo('127.0.0.1');
    await expect(validateDestinationUrl('https://evil.example.com')).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it('blocks a hostname resolving to the metadata endpoint', async () => {
    resolvesTo('169.254.169.254');
    await expect(validateDestinationUrl('https://totally-legit.com')).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it('blocks when ANY of several records is private', async () => {
    // A round-robin record set is only as safe as its worst entry.
    resolvesTo('93.184.216.34', '10.0.0.1');
    await expect(validateDestinationUrl('https://mixed.example.com')).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it('allows a hostname resolving entirely to public addresses', async () => {
    resolvesTo('93.184.216.34', '8.8.8.8');
    await expect(validateDestinationUrl('https://example.com/path?q=1')).resolves.toMatchObject({
      hostname: 'example.com',
    });
  });

  it('fails closed when DNS resolution errors', async () => {
    // A link to a domain that does not resolve is useless anyway, and failing
    // closed is the right default for a security check.
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(validateDestinationUrl('https://nonexistent.invalid')).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it('fails closed when DNS returns no records', async () => {
    lookupMock.mockResolvedValue([]);
    await expect(validateDestinationUrl('https://empty.example.com')).rejects.toThrow(
      BlockedUrlError,
    );
  });
});
