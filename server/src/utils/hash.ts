/**
 * Fast keyed hashing, for values that are already high-entropy.
 *
 * Deliberately NOT argon2. Slow hashing exists to make *guessing* expensive,
 * which matters for passwords because humans choose weak ones. A 384-bit random
 * token cannot be guessed at all, so paying 95ms to hash one on every request
 * would buy nothing and cost real latency.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Hashes a refresh token or API key for storage.
 *
 * The pepper is the important part. A plain `sha256(token)` is reversible by
 * anyone with a rainbow table or the ability to hash candidates; mixing in a
 * server-side secret that lives only in the environment means a stolen database
 * dump alone yields nothing usable.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(`${token}${env.JWT_REFRESH_SECRET}`).digest('hex');
}

/**
 * Hashes a client IP for analytics storage.
 *
 * Uses its own pepper (`IP_HASH_PEPPER`) rather than sharing the token pepper,
 * so the two concerns can be rotated independently — and rotating this one
 * deliberately makes historical click rows unlinkable to any address.
 *
 * Peppering is what makes this meaningful: the IPv4 space is only ~4 billion
 * values, so an unpeppered hash can be brute-forced back to the original address
 * in seconds, which would make "we do not store IPs" untrue.
 */
export function hashIp(ip: string): string {
  return createHash('sha256').update(`${ip}${env.IP_HASH_PEPPER}`).digest('hex');
}

/**
 * Constant-time string comparison.
 *
 * `a === b` short-circuits at the first differing byte, so how long it takes
 * leaks how many leading characters matched. Repeated over many requests that
 * is enough to reconstruct a secret one character at a time.
 *
 * The length check before comparing is safe: length is not secret, and
 * `timingSafeEqual` throws on mismatched buffer sizes.
 */
export function safeCompare(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, 'utf8');
  const bufferB = Buffer.from(b, 'utf8');
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}
