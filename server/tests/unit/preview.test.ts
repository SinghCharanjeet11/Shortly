/**
 * Link previews: title extraction, and the SSRF refusals of the page fetcher.
 *
 * The fetcher's happy path needs a real HTTP server on loopback, which these
 * refusals exist to block — so it lives in `safeFetch.test.ts`, which opts into
 * private hosts. This file runs with the production default: private hosts off.
 */

import { describe, expect, it } from 'vitest';
import { MAX_TITLE_LENGTH } from '@shortly/shared';
import { decodeEntities, extractTitle } from '../../src/utils/htmlMeta.js';
import { fetchHtml, pinnedLookup, UnsafeDestinationError } from '../../src/utils/safeFetch.js';
import { BlockedUrlError } from '../../src/common/errors.js';

describe('extractTitle', () => {
  it('prefers og:title over <title>', () => {
    const html = `<html><head>
      <title>Launch notes | Example Blog — Ideas worth sharing</title>
      <meta property="og:title" content="Launch notes">
    </head></html>`;
    expect(extractTitle(html)).toBe('Launch notes');
  });

  it('falls back to twitter:title, then <title>', () => {
    expect(extractTitle('<head><meta name="twitter:title" content="Tweeted"></head>')).toBe(
      'Tweeted',
    );
    expect(extractTitle('<head><title>Plain title</title></head>')).toBe('Plain title');
  });

  it('accepts attributes in any order and quoting style', () => {
    expect(extractTitle(`<head><meta content='Single quoted' property=og:title></head>`)).toBe(
      'Single quoted',
    );
  });

  it('skips an empty og:title rather than returning nothing', () => {
    const html = '<head><meta property="og:title" content="   "><title>Fallback</title></head>';
    expect(extractTitle(html)).toBe('Fallback');
  });

  it('decodes entities and collapses whitespace', () => {
    expect(
      extractTitle('<head><title>\n  Tom &amp; Jerry&#x27;s\t &mdash; Ep. 1 </title></head>'),
    ).toBe("Tom & Jerry's — Ep. 1");
  });

  it('ignores a <title> outside the head', () => {
    // An inline SVG's <title> is a tooltip, not the page title.
    const html = '<head></head><body><svg><title>Icon</title></svg></body>';
    expect(extractTitle(html)).toBeNull();
  });

  it('strips control characters', () => {
    expect(extractTitle('<head><title>Bad\u0000\u0007Title</title></head>')).toBe('Bad Title');
  });

  it('caps the length on a code-point boundary', () => {
    const title = extractTitle(`<head><title>${'\u{1F600}'.repeat(200)}</title></head>`);
    expect(title).not.toBeNull();
    expect(Array.from(title ?? '')).toHaveLength(MAX_TITLE_LENGTH);
    expect(title?.endsWith('…')).toBe(true);
    // No lone surrogate: every code point survives a round trip.
    expect(title).toBe(Array.from(title ?? '').join(''));
  });

  it('returns null for a page with no title at all', () => {
    expect(extractTitle('<html><head></head><body>hi</body></html>')).toBeNull();
  });
});

describe('decodeEntities', () => {
  it('leaves unknown and invalid entities untouched', () => {
    expect(decodeEntities('&bogus; &#xD800; &#0;')).toBe('&bogus; &#xD800; &#0;');
  });
});

describe('fetchHtml refusals', () => {
  it('refuses a private IP literal before opening a socket', async () => {
    await expect(fetchHtml('http://127.0.0.1:1/')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(fetchHtml('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(
      BlockedUrlError,
    );
  });

  it('refuses non-HTTP schemes', async () => {
    await expect(fetchHtml('file:///etc/passwd')).rejects.toThrow();
  });
});

describe('pinnedLookup', () => {
  it('refuses at connect time when a name resolves privately', async () => {
    // `localhost` stands in for an attacker's domain whose A record was flipped
    // to 127.0.0.1 after validation — the rebinding case.
    const error = await new Promise<unknown>((resolve) => {
      pinnedLookup('localhost', {}, (err) => {
        resolve(err);
      });
    });
    expect(error).toBeInstanceOf(UnsafeDestinationError);
  });
});
