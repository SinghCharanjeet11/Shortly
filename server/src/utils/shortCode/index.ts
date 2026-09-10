/**
 * Short-code generation strategies and the factory that selects one.
 *
 * See `./types.ts` for the trade-off table behind these choices.
 */

import { createHash } from 'node:crypto';
import { BASE62_ALPHABET } from '@shortly/shared';
import { generateRandomBase62 } from '../base62.js';
import { env } from '../../config/env.js';
import type { ShortCodeGenerator, ShortCodeInput } from './types.js';

export type { ShortCodeGenerator, ShortCodeInput } from './types.js';

/**
 * Cryptographically random codes — the default.
 *
 * Stateless, unguessable, needs no coordination between instances. Its only
 * weakness is the possibility of a collision, which the service layer handles
 * by retrying against the database's unique constraint.
 *
 * The collision maths, for a 7-character code (62^7 ≈ 3.52 × 10^12): with one
 * billion links already stored, the chance any single insert collides is about
 * 1e9 / 3.52e12 ≈ 0.03%. Five retries reduces the odds of total failure to
 * roughly 2.4e-18 — far below the probability of a hardware fault.
 */
export class RandomShortCodeGenerator implements ShortCodeGenerator {
  readonly strategy = 'random';

  constructor(private readonly length: number) {}

  generate(_input: ShortCodeInput): string {
    // The input is intentionally unused: independence from the URL is precisely
    // what makes these codes unguessable and non-enumerable.
    return generateRandomBase62(this.length);
  }
}

/**
 * Deterministic codes derived from the destination URL.
 *
 * The appeal is deduplication — shortening the same URL twice yields one code
 * and one row. The cost is a genuine privacy leak: because the mapping is
 * deterministic, anyone can hash a candidate URL and check whether *somebody*
 * has already shortened it. That is why this is not the default.
 *
 * The secret salt blunts the attack (an attacker cannot compute codes offline
 * without it) but does not remove it, since our own endpoint will confirm a
 * guess. Choose this strategy only when deduplication genuinely outweighs that.
 */
export class HashShortCodeGenerator implements ShortCodeGenerator {
  readonly strategy = 'hash';

  constructor(
    private readonly length: number,
    private readonly salt: string,
  ) {}

  generate({ originalUrl, attempt }: ShortCodeInput): string {
    // `attempt` is mixed in so a collision produces a *different* code on the
    // next try. Without it a deterministic hash would return the same colliding
    // value forever and the retry loop could never succeed.
    const material = attempt === 0 ? originalUrl : `${originalUrl}:${String(attempt)}`;
    const digest = createHash('sha256').update(`${this.salt}:${material}`).digest();

    // Map the digest bytes onto the alphabet. A modulo bias exists here in
    // principle, but unlike the random strategy it is irrelevant: the output is
    // a deterministic fingerprint, not a secret drawn from a distribution.
    let out = '';
    for (let i = 0; i < this.length; i += 1) {
      out += BASE62_ALPHABET[digest[i]! % BASE62_ALPHABET.length]!;
    }
    return out;
  }
}

/**
 * Builds the generator named by `SHORT_CODE_STRATEGY`.
 *
 * Reusing the JWT refresh secret as the hash salt is safe — it is never exposed
 * and never leaves the process — and it avoids adding one more secret to
 * provision for a non-default code path.
 */
export function createShortCodeGenerator(): ShortCodeGenerator {
  switch (env.SHORT_CODE_STRATEGY) {
    case 'hash':
      return new HashShortCodeGenerator(env.SHORT_CODE_LENGTH, env.JWT_REFRESH_SECRET);
    case 'random':
      return new RandomShortCodeGenerator(env.SHORT_CODE_LENGTH);
  }
}

/**
 * The process-wide generator.
 *
 * Built once at import time: the strategy cannot change while the process runs,
 * so rebuilding it per request would be pure overhead.
 */
export const shortCodeGenerator: ShortCodeGenerator = createShortCodeGenerator();
