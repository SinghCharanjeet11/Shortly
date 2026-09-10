/**
 * Short-code generation strategies.
 *
 * The behavioural contracts that matter:
 *   • random  — never repeats, ignores the URL (that is what makes it unguessable)
 *   • hash    — stable for the same URL, and *changes* on retry (or the collision
 *               loop could never make progress)
 */

import { describe, expect, it } from 'vitest';
import { BASE62_ALPHABET } from '@shortly/shared';
import {
  HashShortCodeGenerator,
  RandomShortCodeGenerator,
} from '../../src/utils/shortCode/index.js';

const LENGTH = 7;

describe('RandomShortCodeGenerator', () => {
  const generator = new RandomShortCodeGenerator(LENGTH);

  it('reports its strategy name', () => {
    expect(generator.strategy).toBe('random');
  });

  it('generates codes of the configured length using only base62 characters', () => {
    const code = generator.generate({ originalUrl: 'https://example.com', attempt: 0 });
    expect(code).toHaveLength(LENGTH);
    for (const char of code) expect(BASE62_ALPHABET).toContain(char);
  });

  it('ignores the URL — the same input yields different codes', () => {
    // This is the security property: codes reveal nothing about their target
    // and cannot be predicted by anyone who knows the destination.
    const input = { originalUrl: 'https://example.com', attempt: 0 };
    const codes = new Set(Array.from({ length: 100 }, () => generator.generate(input)));
    expect(codes.size).toBe(100);
  });

  it('does not collide across many draws', () => {
    const codes = new Set(
      Array.from({ length: 5000 }, () =>
        generator.generate({ originalUrl: 'https://example.com', attempt: 0 }),
      ),
    );
    expect(codes.size).toBe(5000);
  });
});

describe('HashShortCodeGenerator', () => {
  const generator = new HashShortCodeGenerator(LENGTH, 'a-test-salt');

  it('reports its strategy name', () => {
    expect(generator.strategy).toBe('hash');
  });

  it('is deterministic for the same URL — this is what enables deduplication', () => {
    const a = generator.generate({ originalUrl: 'https://example.com', attempt: 0 });
    const b = generator.generate({ originalUrl: 'https://example.com', attempt: 0 });
    expect(a).toBe(b);
  });

  it('produces different codes for different URLs', () => {
    const a = generator.generate({ originalUrl: 'https://example.com', attempt: 0 });
    const b = generator.generate({ originalUrl: 'https://example.org', attempt: 0 });
    expect(a).not.toBe(b);
  });

  it('changes on retry so the collision loop can make progress', () => {
    /**
     * Without mixing `attempt` into the hash input, a deterministic strategy
     * would return the same colliding code forever and the retry loop in
     * url.service.ts would spin until it gave up.
     */
    const first = generator.generate({ originalUrl: 'https://example.com', attempt: 0 });
    const second = generator.generate({ originalUrl: 'https://example.com', attempt: 1 });
    const third = generator.generate({ originalUrl: 'https://example.com', attempt: 2 });

    expect(new Set([first, second, third]).size).toBe(3);
  });

  it('produces different codes under a different salt', () => {
    // The salt is what stops an attacker computing our codes offline.
    const other = new HashShortCodeGenerator(LENGTH, 'a-different-salt');
    const input = { originalUrl: 'https://example.com', attempt: 0 };
    expect(generator.generate(input)).not.toBe(other.generate(input));
  });

  it('respects the configured length and alphabet', () => {
    for (const length of [4, 7, 12]) {
      const gen = new HashShortCodeGenerator(length, 'salt');
      const code = gen.generate({ originalUrl: 'https://example.com', attempt: 0 });
      expect(code).toHaveLength(length);
      for (const char of code) expect(BASE62_ALPHABET).toContain(char);
    }
  });
});
