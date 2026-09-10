/**
 * Link management contract rules.
 *
 * These are the schema-level guarantees the service depends on. Ownership
 * enforcement and the database interactions need a live Postgres and are covered
 * by integration tests in Phase 9; what is testable in isolation are the rules
 * that decide what a valid management request even looks like.
 */

import { describe, expect, it } from 'vitest';
import {
  listUrlsQuerySchema,
  updateUrlSchema,
  unlockUrlSchema,
  RESERVED_SHORT_CODES,
  MAX_PAGE_SIZE,
} from '@shortly/shared';

describe('updateUrlSchema', () => {
  it('rejects an empty patch', () => {
    // A PATCH with no fields is almost always a client bug. Failing loudly beats
    // a silent no-op that looks like success.
    expect(updateUrlSchema.safeParse({}).success).toBe(false);
  });

  it('has no originalUrl field — a link cannot be repointed', () => {
    /**
     * The most important assertion in this file.
     *
     * A short link is a promise about where it goes. If the destination could be
     * changed after distribution, every link ever shared becomes a bait-and-switch
     * vector: share something innocuous, wait for it to spread, then repoint it.
     * Zod strips unknown keys, so the field simply does not survive parsing.
     */
    const parsed = updateUrlSchema.parse({
      title: 'Still here',
      originalUrl: 'https://evil.example.com',
    });
    expect(parsed).not.toHaveProperty('originalUrl');
  });

  it('distinguishes an explicit null from an absent key', () => {
    // This drives the whole update path: `null` clears a column, an omitted key
    // leaves it untouched. Prisma's semantics match exactly, which is why the
    // service needs no translation layer.
    const cleared = updateUrlSchema.parse({ expiresAt: null });
    expect(cleared.expiresAt).toBeNull();
    expect('expiresAt' in cleared).toBe(true);

    const untouched = updateUrlSchema.parse({ title: 'x' });
    expect('expiresAt' in untouched).toBe(false);
  });

  it('accepts clearing a password with null and setting one with a string', () => {
    expect(updateUrlSchema.parse({ password: null }).password).toBeNull();
    expect(updateUrlSchema.parse({ password: 'LinkPass123' }).password).toBe('LinkPass123');
  });

  it('still enforces alias and expiry rules on update', () => {
    expect(updateUrlSchema.safeParse({ customAlias: 'ab' }).success).toBe(false);
    expect(updateUrlSchema.safeParse({ customAlias: 'has/slash' }).success).toBe(false);

    const past = new Date(Date.now() - 60_000).toISOString();
    expect(updateUrlSchema.safeParse({ expiresAt: past }).success).toBe(false);
  });

  it('rejects a password below the minimum length', () => {
    expect(updateUrlSchema.safeParse({ password: 'short' }).success).toBe(false);
  });
});

describe('listUrlsQuerySchema', () => {
  it('applies defaults for an empty query', () => {
    const parsed = listUrlsQuerySchema.parse({});
    expect(parsed).toMatchObject({
      page: 1,
      pageSize: 20,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
  });

  it('coerces query strings to their real types', () => {
    // Everything in a query string is a string; handlers must receive real types.
    const parsed = listUrlsQuerySchema.parse({ page: '3', pageSize: '50', isActive: 'true' });
    expect(parsed.page).toBe(3);
    expect(parsed.pageSize).toBe(50);
    expect(parsed.isActive).toBe(true);
  });

  it('caps pageSize so one request cannot dump the table', () => {
    // Without an upper bound, `?pageSize=1000000` is a cheap denial-of-service.
    expect(listUrlsQuerySchema.safeParse({ pageSize: String(MAX_PAGE_SIZE + 1) }).success).toBe(
      false,
    );
    expect(listUrlsQuerySchema.safeParse({ pageSize: String(MAX_PAGE_SIZE) }).success).toBe(true);
  });

  it('rejects a page below 1', () => {
    expect(listUrlsQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(listUrlsQuerySchema.safeParse({ page: '-1' }).success).toBe(false);
  });

  it('restricts sortBy to indexed columns', () => {
    // An open sort field would let a caller order by an unindexed column and
    // force a sequential scan on every request.
    for (const sortBy of ['createdAt', 'clickCount', 'expiresAt']) {
      expect(listUrlsQuerySchema.safeParse({ sortBy }).success).toBe(true);
    }
    expect(listUrlsQuerySchema.safeParse({ sortBy: 'passwordHash' }).success).toBe(false);
    expect(listUrlsQuerySchema.safeParse({ sortBy: 'originalUrl' }).success).toBe(false);
  });

  it('bounds the search term', () => {
    expect(listUrlsQuerySchema.safeParse({ search: 'x'.repeat(101) }).success).toBe(false);
  });
});

describe('unlockUrlSchema', () => {
  it('requires a non-empty password', () => {
    expect(unlockUrlSchema.safeParse({ password: '' }).success).toBe(false);
    expect(unlockUrlSchema.safeParse({}).success).toBe(false);
  });

  it('does not apply account-password complexity rules', () => {
    // Link passwords are set by the owner and shared out of band; imposing the
    // account policy here would reject perfectly valid existing links.
    expect(unlockUrlSchema.safeParse({ password: 'simple' }).success).toBe(true);
  });
});

describe('reserved short codes', () => {
  it('covers every route that would otherwise be shadowed by /:code', () => {
    // The redirect handler sits at the application root, so any of these claimed
    // as an alias would shadow a real endpoint.
    for (const route of ['api', 'health', 'ready', 'metrics', 'docs', 'admin', 'login']) {
      expect(RESERVED_SHORT_CODES).toContain(route);
    }
  });

  it('reserves the well-known browser paths', () => {
    expect(RESERVED_SHORT_CODES).toContain('favicon.ico');
    expect(RESERVED_SHORT_CODES).toContain('robots.txt');
  });
});
