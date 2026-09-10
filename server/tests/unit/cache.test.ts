/**
 * Cache key construction and the cacheability rule.
 *
 * The live cache behaviour (population, invalidation, negative entries) needs a
 * real Redis and is covered by integration tests in Phase 9. What is worth
 * pinning down in isolation are the invariants that silently break things when
 * violated — a mistyped key never errors, it just never hits.
 */

import { describe, expect, it } from 'vitest';
import { redisKeys, CACHE_MISS_SENTINEL } from '../../src/redis/keys.js';

describe('redisKeys', () => {
  it('namespaces and versions every key', () => {
    // The version segment is what lets a change to the cached shape retire every
    // existing entry at once, with no migration and no risk of deserialising a
    // stale structure.
    expect(redisKeys.url('abc123')).toBe('shortly:v1:url:abc123');
    expect(redisKeys.rateLimit('create', 'ip:1.2.3.4')).toBe('shortly:v1:rl:create:ip:1.2.3.4');
  });

  it('is deterministic — the same input always yields the same key', () => {
    // A key that varied between calls would be a permanent, silent cache miss.
    expect(redisKeys.url('abc123')).toBe(redisKeys.url('abc123'));
  });

  it('keeps different short codes in different keys', () => {
    expect(redisKeys.url('abc123')).not.toBe(redisKeys.url('abc124'));
  });

  it('keeps rate-limit tiers separate', () => {
    // Sharing a key across tiers would let link creation consume the login
    // allowance, and vice versa.
    expect(redisKeys.rateLimit('create', 'user:1')).not.toBe(redisKeys.rateLimit('auth', 'user:1'));
  });

  it('distinguishes an IP identity from a user identity', () => {
    // The prefixes prevent a user whose id happens to look like an address from
    // colliding with a real IP bucket.
    expect(redisKeys.rateLimit('create', 'ip:1.2.3.4')).not.toBe(
      redisKeys.rateLimit('create', 'user:1.2.3.4'),
    );
  });
});

describe('negative cache sentinel', () => {
  it('cannot be confused with a serialised link', () => {
    /**
     * The sentinel marks "this code does not exist". If it were a value that
     * `JSON.stringify` could produce, a cached miss could be parsed as a cached
     * hit — which would mean redirecting to garbage.
     */
    expect(() => JSON.parse(CACHE_MISS_SENTINEL) as unknown).toThrow();
    expect(CACHE_MISS_SENTINEL).not.toBe('');
    expect(CACHE_MISS_SENTINEL.startsWith('{')).toBe(false);
  });
});
