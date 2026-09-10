/**
 * Base62 encoding and unbiased random generation.
 *
 * Base62 (`0-9A-Za-z`) is the largest alphabet that is safe in a URL path with
 * no escaping. Base64 would be shorter still, but its `+` and `/` require
 * percent-encoding — which lengthens the very thing we are trying to shorten —
 * and `=` padding is worse again.
 */

import { randomBytes } from 'node:crypto';
import { BASE62_ALPHABET } from '@shortly/shared';

const BASE = BigInt(BASE62_ALPHABET.length); // 62n

/**
 * Encodes a non-negative integer to base62.
 *
 * Used by the counter-based generation strategy documented in docs/DESIGN.md.
 * `bigint` rather than `number` because a monotonic id exceeds
 * `Number.MAX_SAFE_INTEGER` long before the key space is exhausted, and silent
 * precision loss there would mint duplicate codes.
 */
export function encodeBase62(value: bigint): string {
  if (value < 0n) throw new RangeError('encodeBase62 requires a non-negative value');
  if (value === 0n) return BASE62_ALPHABET[0]!;

  let remaining = value;
  let out = '';
  while (remaining > 0n) {
    const index = Number(remaining % BASE);
    out = BASE62_ALPHABET[index]! + out;
    remaining /= BASE;
  }
  return out;
}

/** Inverse of {@link encodeBase62}. */
export function decodeBase62(encoded: string): bigint {
  let out = 0n;
  for (const char of encoded) {
    const index = BASE62_ALPHABET.indexOf(char);
    if (index === -1) throw new RangeError(`Invalid base62 character: "${char}"`);
    out = out * BASE + BigInt(index);
  }
  return out;
}

/**
 * Generates a cryptographically random base62 string of exactly `length`.
 *
 * ## Why this is not simply `bytes[i] % 62`
 *
 * A byte holds 0–255. `256 = 4×62 + 8`, so the values 0–7 are reachable from
 * four source bytes while 8–61 are reachable from only three. Naive modulo
 * therefore makes the first eight characters of the alphabet ~33% more likely
 * than the rest — a measurable, exploitable bias that shrinks the effective key
 * space and makes codes partially predictable.
 *
 * The fix is **rejection sampling**: discard any byte at or above the largest
 * exact multiple of 62 (248), and draw again. Every accepted byte is then
 * uniformly distributed over the alphabet. Roughly 3% of bytes are discarded,
 * which is a trivial cost for an unbiased result.
 */
export function generateRandomBase62(length: number): string {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError('length must be a positive integer');
  }

  const alphabetSize = BASE62_ALPHABET.length; // 62
  // Largest multiple of 62 that fits in a byte: 248. Bytes 248-255 are rejected.
  const cutoff = Math.floor(256 / alphabetSize) * alphabetSize;

  let out = '';
  while (out.length < length) {
    // Over-fetch deliberately: requesting exactly what remains would mean a new
    // syscall for nearly every rejected byte.
    const buffer = randomBytes(Math.ceil((length - out.length) * 1.3) + 8);
    for (const byte of buffer) {
      if (byte >= cutoff) continue; // reject, preserving uniformity
      out += BASE62_ALPHABET[byte % alphabetSize]!;
      if (out.length === length) break;
    }
  }
  return out;
}
