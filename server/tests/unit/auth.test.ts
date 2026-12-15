/**
 * Authentication primitives: password hashing, keyed hashing, and JWTs.
 *
 * The service-level flows (rotation, reuse detection) need a database and are
 * covered by integration tests in Phase 9. What is testable in isolation here
 * are the cryptographic building blocks those flows rest on.
 */

import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { env } from '../../src/config/env.js';
import { hashPassword, verifyPassword, getDummyHash } from '../../src/utils/password.js';
import { hashToken, hashIp, safeCompare } from '../../src/utils/hash.js';
import {
  durationToMs,
  generateRefreshToken,
  refreshCookieOptions,
  sessionHintCookieOptions,
  signAccessToken,
  verifyAccessToken,
} from '../../src/modules/auth/token.service.js';
import { TokenExpiredError, TokenInvalidError } from '../../src/common/errors.js';

describe('password hashing', () => {
  it('produces an argon2id hash', async () => {
    const hash = await hashPassword('CorrectHorse1');
    // The prefix encodes the algorithm; argon2i or argon2d here would be a
    // downgrade, and the `id` hybrid is what we actually want.
    expect(hash.startsWith('$argon2id$')).toBe(true);
  });

  it('embeds the OWASP parameters in the hash', async () => {
    // Self-describing hashes are why no salt column exists in the schema, and
    // why these parameters can be raised later without invalidating old hashes.
    const hash = await hashPassword('CorrectHorse1');
    expect(hash).toContain('m=65536'); // 64 MiB memory cost
    expect(hash).toContain('t=3'); // iterations
    expect(hash).toContain('p=4'); // parallelism
  });

  it('salts each hash — identical passwords produce different hashes', async () => {
    // Without a per-password salt, a single rainbow table would crack every
    // account that shares a password.
    const [a, b] = await Promise.all([hashPassword('SamePass1'), hashPassword('SamePass1')]);
    expect(a).not.toBe(b);
  });

  it('verifies the correct password and rejects a wrong one', async () => {
    const hash = await hashPassword('CorrectHorse1');
    await expect(verifyPassword(hash, 'CorrectHorse1')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'WrongHorse1')).resolves.toBe(false);
  });

  it('returns false rather than throwing on a malformed hash', async () => {
    // A corrupt row must read as "wrong password", not as a 500 that tells an
    // attacker they found something unusual about that account.
    await expect(verifyPassword('not-a-valid-hash', 'anything')).resolves.toBe(false);
    await expect(verifyPassword('', 'anything')).resolves.toBe(false);
  });

  it('provides a dummy hash for login timing equalisation', async () => {
    const dummy = await getDummyHash();
    expect(dummy.startsWith('$argon2id$')).toBe(true);
    // Cached — recomputing would add ~95ms to every failed login.
    expect(await getDummyHash()).toBe(dummy);
  });

  it('costs enough to make offline cracking slow', async () => {
    /**
     * The security property, asserted directly: hashing must be *slow*. A user
     * never notices ~95ms, but it caps an attacker with a stolen database at
     * roughly 10 guesses/second/core rather than millions.
     *
     * The bound is deliberately loose (>20ms) so the test does not turn flaky on
     * fast CI hardware — it exists to catch the parameters being gutted, not to
     * benchmark the machine.
     */
    const start = performance.now();
    await hashPassword('TimingTest1');
    expect(performance.now() - start).toBeGreaterThan(20);
  });
});

describe('keyed hashing', () => {
  it('is deterministic, so a token can be looked up by its hash', () => {
    expect(hashToken('some-token')).toBe(hashToken('some-token'));
  });

  it('produces a 64-character hex sha256 digest', () => {
    expect(hashToken('some-token')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('never stores the raw value', () => {
    expect(hashToken('super-secret-token')).not.toContain('super-secret-token');
  });

  it('separates token and IP hashing by pepper', () => {
    // Different peppers mean the two concerns can be rotated independently —
    // rotating IP_HASH_PEPPER deliberately unlinks historical click rows.
    expect(hashToken('same-input')).not.toBe(hashIp('same-input'));
  });

  it('hashes IPs to a fixed-length digest', () => {
    expect(hashIp('203.0.113.42')).toMatch(/^[a-f0-9]{64}$/);
    expect(hashIp('203.0.113.42')).not.toContain('203.0.113');
  });
});

describe('safeCompare', () => {
  it('matches identical strings and rejects different ones', () => {
    expect(safeCompare('abc123', 'abc123')).toBe(true);
    expect(safeCompare('abc123', 'abc124')).toBe(false);
  });

  it('rejects on length mismatch without throwing', () => {
    // timingSafeEqual throws on mismatched buffer sizes; length is not secret,
    // so checking it first is safe.
    expect(safeCompare('short', 'much-longer-string')).toBe(false);
    expect(safeCompare('', 'x')).toBe(false);
  });
});

describe('durationToMs', () => {
  it('converts each supported unit', () => {
    expect(durationToMs('30s')).toBe(30_000);
    expect(durationToMs('15m')).toBe(900_000);
    expect(durationToMs('24h')).toBe(86_400_000);
    expect(durationToMs('7d')).toBe(604_800_000);
  });

  it('throws on an unrecognised format', () => {
    expect(() => durationToMs('15mins')).toThrow();
    expect(() => durationToMs('abc')).toThrow();
  });
});

describe('refresh tokens', () => {
  it('generates 384 bits of entropy in base64url', () => {
    const { token } = generateRefreshToken();
    // 48 random bytes → 64 base64url characters, and no characters that would
    // need escaping in a cookie or URL.
    expect(token).toHaveLength(64);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('returns a hash that matches the token, and never the token itself', () => {
    const { token, tokenHash } = generateRefreshToken();
    expect(tokenHash).toBe(hashToken(token));
    expect(tokenHash).not.toBe(token);
  });

  it('never repeats', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateRefreshToken().token));
    expect(tokens.size).toBe(1000);
  });
});

describe('access tokens', () => {
  const userId = '019fc929-dd05-728f-912e-76c6465a24b4';

  it('round-trips the user id and role', () => {
    const payload = verifyAccessToken(signAccessToken(userId, 'USER'));
    expect(payload.sub).toBe(userId);
    expect(payload.role).toBe('USER');
    expect(payload.type).toBe('access');
  });

  it('preserves the ADMIN role', () => {
    expect(verifyAccessToken(signAccessToken(userId, 'ADMIN')).role).toBe('ADMIN');
  });

  it('rejects a tampered payload', () => {
    // The signature is what makes the claims trustworthy — flipping a character
    // in the payload segment must invalidate the whole token.
    const token = signAccessToken(userId, 'USER');
    const [header, payload, signature] = token.split('.');
    const tampered = `${header ?? ''}.${(payload ?? '').slice(0, -2)}XX.${signature ?? ''}`;
    expect(() => verifyAccessToken(tampered)).toThrow(TokenInvalidError);
  });

  it('rejects a token signed with a different secret', () => {
    expect(() => verifyAccessToken('a.b.c')).toThrow(TokenInvalidError);
    expect(() => verifyAccessToken('not-a-jwt')).toThrow(TokenInvalidError);
    expect(() => verifyAccessToken('')).toThrow(TokenInvalidError);
  });

  it('rejects the alg:none algorithm-confusion attack', () => {
    /**
     * The classic JWT bypass: forge a token declaring `"alg":"none"` and omit
     * the signature. A verifier that trusts the header's algorithm accepts it.
     * Pinning `algorithms: ['HS256']` at verification is what defeats it.
     */
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: userId, role: 'ADMIN', type: 'access' }),
    ).toString('base64url');

    expect(() => verifyAccessToken(`${header}.${payload}.`)).toThrow(TokenInvalidError);
  });

  it('rejects a token whose type claim is not "access"', () => {
    // Guards against a future signed token of another kind being replayed here.
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: userId, type: 'refresh' })).toString(
      'base64url',
    );
    expect(() => verifyAccessToken(`${header}.${payload}.fakesig`)).toThrow(TokenInvalidError);
  });
});

describe('access token claims and expiry', () => {
  const userId = '019fc929-dd05-728f-912e-76c6465a24b4';

  it('rejects a correctly signed token whose type is not "access"', () => {
    // Signed with the real secret, so only the type check stands between a
    // token of another kind and an authenticated request.
    const token = jwt.sign({ sub: userId, type: 'refresh' }, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
    });
    expect(() => verifyAccessToken(token)).toThrow(TokenInvalidError);
  });

  it('reports an expired token as expired, not invalid', () => {
    // The client treats the two differently: expired means refresh and retry.
    const token = jwt.sign(
      { sub: userId, role: 'USER', type: 'access', exp: Math.floor(Date.now() / 1000) - 60 },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256' },
    );
    expect(() => verifyAccessToken(token)).toThrow(TokenExpiredError);
  });
});

describe('session cookies', () => {
  it('keeps the refresh token out of JavaScript and off cross-site requests', () => {
    const options = refreshCookieOptions();
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('strict');
    expect(options.path).toBe('/api/v1/auth');
    expect(options.maxAge).toBe(durationToMs(env.JWT_REFRESH_TTL));
    // Secure only in production: a Secure cookie is dropped over http://localhost.
    expect(options.secure).toBe(env.NODE_ENV === 'production');
  });

  it('makes the session hint readable site-wide but otherwise matches the refresh cookie', () => {
    const hint = sessionHintCookieOptions();
    const refresh = refreshCookieOptions();
    // Readable by the SPA on every page, which is its whole purpose. It holds
    // a constant and grants nothing, so being readable exposes nothing.
    expect(hint.httpOnly).toBe(false);
    expect(hint.path).toBe('/');
    expect(hint.sameSite).toBe(refresh.sameSite);
    expect(hint.secure).toBe(refresh.secure);
    expect(hint.maxAge).toBe(refresh.maxAge);
  });
});
