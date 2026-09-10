/**
 * Phase 7 features: QR generation, API key contract, bulk limits.
 *
 * The stateful parts (key verification, the maintenance sweep) need a database
 * and are covered by integration tests in Phase 9.
 */

import { describe, expect, it } from 'vitest';
import {
  API_KEY_PREFIX,
  bulkCreateUrlSchema,
  createApiKeySchema,
  qrQuerySchema,
  MAX_BULK_URLS,
} from '@shortly/shared';
import { generateQrPng, generateQrSvg } from '../../src/modules/urls/qr.service.js';

describe('qrQuerySchema', () => {
  it('defaults to a PNG at 300px with medium error correction', () => {
    expect(qrQuerySchema.parse({})).toEqual({
      format: 'png',
      size: 300,
      errorCorrection: 'M',
    });
  });

  it('coerces query-string numbers', () => {
    expect(qrQuerySchema.parse({ size: '512' }).size).toBe(512);
  });

  it('bounds the size', () => {
    // Unbounded, `?size=100000` would ask the server to render a ~10GB bitmap.
    expect(qrQuerySchema.safeParse({ size: '99999' }).success).toBe(false);
    expect(qrQuerySchema.safeParse({ size: '10' }).success).toBe(false);
    expect(qrQuerySchema.safeParse({ size: '1024' }).success).toBe(true);
  });

  it('restricts format and error-correction level', () => {
    expect(qrQuerySchema.safeParse({ format: 'gif' }).success).toBe(false);
    expect(qrQuerySchema.safeParse({ errorCorrection: 'Z' }).success).toBe(false);
    for (const level of ['L', 'M', 'Q', 'H']) {
      expect(qrQuerySchema.safeParse({ errorCorrection: level }).success).toBe(true);
    }
  });
});

describe('QR generation', () => {
  const options = qrQuerySchema.parse({});

  it('produces a valid PNG', async () => {
    const png = await generateQrPng('https://shortly.dev/abc123', options);
    // PNG magic number: 89 50 4E 47 0D 0A 1A 0A
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.length).toBeGreaterThan(100);
  });

  it('produces a valid SVG', async () => {
    const svg = await generateQrSvg('https://shortly.dev/abc123', { ...options, format: 'svg' });
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
  });

  it('encodes different URLs differently', async () => {
    const [a, b] = await Promise.all([
      generateQrPng('https://shortly.dev/aaa', options),
      generateQrPng('https://shortly.dev/bbb', options),
    ]);
    expect(a.equals(b)).toBe(false);
  });

  it('is deterministic — the same URL yields identical bytes', async () => {
    // This is why QR codes are generated on demand and never stored: the output
    // is a pure function of the input, so caching the bytes would be storing
    // something recomputable in a millisecond.
    const [a, b] = await Promise.all([
      generateQrPng('https://shortly.dev/same', options),
      generateQrPng('https://shortly.dev/same', options),
    ]);
    expect(a.equals(b)).toBe(true);
  });

  it('produces a larger image at a higher error-correction level', async () => {
    // Higher correction adds redundancy data, so the pattern gets denser. 'H'
    // survives ~30% damage and is the level to use behind a centre logo.
    const low = await generateQrPng('https://shortly.dev/abc123', {
      ...options,
      errorCorrection: 'L',
    });
    const high = await generateQrPng('https://shortly.dev/abc123', {
      ...options,
      errorCorrection: 'H',
    });
    expect(high.length).toBeGreaterThan(low.length);
  });
});

describe('API key contract', () => {
  it('uses a recognisable prefix', () => {
    // Secret scanners key off exactly this kind of marker, so a key pasted into
    // a public repository can be spotted and revoked automatically.
    expect(API_KEY_PREFIX).toBe('sk_shortly_');
  });

  it('requires a name', () => {
    // Without a label, a user with five keys cannot tell which to revoke.
    expect(createApiKeySchema.safeParse({}).success).toBe(false);
    expect(createApiKeySchema.safeParse({ name: '' }).success).toBe(false);
    expect(createApiKeySchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(createApiKeySchema.safeParse({ name: 'CI pipeline' }).success).toBe(true);
  });

  it('trims and bounds the name', () => {
    expect(createApiKeySchema.parse({ name: '  laptop  ' }).name).toBe('laptop');
    expect(createApiKeySchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
  });
});

describe('bulkCreateUrlSchema', () => {
  const url = { originalUrl: 'https://example.com' };

  it('accepts up to the documented maximum', () => {
    expect(bulkCreateUrlSchema.safeParse({ urls: [url] }).success).toBe(true);
    expect(
      bulkCreateUrlSchema.safeParse({ urls: Array.from({ length: MAX_BULK_URLS }, () => url) })
        .success,
    ).toBe(true);
  });

  it('rejects more than the maximum', () => {
    // Each entry costs a DNS lookup for SSRF validation, so an unbounded batch
    // is a cheap way to tie up a worker.
    expect(
      bulkCreateUrlSchema.safeParse({
        urls: Array.from({ length: MAX_BULK_URLS + 1 }, () => url),
      }).success,
    ).toBe(false);
  });

  it('rejects an empty batch', () => {
    expect(bulkCreateUrlSchema.safeParse({ urls: [] }).success).toBe(false);
  });

  it('applies the same URL validation to every entry', () => {
    expect(
      bulkCreateUrlSchema.safeParse({ urls: [url, { originalUrl: 'javascript:alert(1)' }] })
        .success,
    ).toBe(false);
  });
});
