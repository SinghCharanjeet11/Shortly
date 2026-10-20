import { describe, expect, it } from 'vitest';
import { buildUtmUrl, fromDateTimeLocal, toDateTimeLocal } from './linkForm.js';

describe('buildUtmUrl', () => {
  it('appends parameters to a bare URL', () => {
    expect(
      buildUtmUrl('https://example.com/page', { utm_source: 'news', utm_medium: 'email' }),
    ).toBe('https://example.com/page?utm_source=news&utm_medium=email');
  });

  it('keeps an existing query string and fragment intact', () => {
    expect(buildUtmUrl('https://example.com/?q=1#top', { utm_campaign: 'launch' })).toBe(
      'https://example.com/?q=1&utm_campaign=launch#top',
    );
  });

  it('replaces a parameter the URL already has instead of duplicating it', () => {
    expect(buildUtmUrl('https://example.com/?utm_source=old', { utm_source: 'new' })).toBe(
      'https://example.com/?utm_source=new',
    );
  });

  it('encodes values', () => {
    expect(buildUtmUrl('https://example.com/', { utm_campaign: 'spring sale & more' })).toBe(
      'https://example.com/?utm_campaign=spring+sale+%26+more',
    );
  });

  it('ignores blank parameters and leaves the URL alone when none are set', () => {
    expect(buildUtmUrl('https://example.com/', { utm_source: '  ', utm_term: '' })).toBe(
      'https://example.com/',
    );
  });

  it('returns unparseable input unchanged, so typing is never interrupted', () => {
    expect(buildUtmUrl('example', { utm_source: 'x' })).toBe('example');
  });
});

describe('datetime-local conversion', () => {
  it('round-trips an instant through the local wall-clock form', () => {
    const iso = '2030-06-15T09:30:00.000Z';
    expect(fromDateTimeLocal(toDateTimeLocal(iso))).toBe(iso);
  });

  it('treats empty values as no expiry', () => {
    expect(toDateTimeLocal(null)).toBe('');
    expect(fromDateTimeLocal('')).toBeNull();
  });

  it('rejects garbage rather than producing Invalid Date', () => {
    expect(toDateTimeLocal('not a date')).toBe('');
    expect(fromDateTimeLocal('nope')).toBeNull();
  });
});
