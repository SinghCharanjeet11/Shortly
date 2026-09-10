/**
 * Password hashing.
 *
 * ## Why argon2id and not bcrypt
 *
 * bcrypt is *CPU*-hard but cheap on memory, so a GPU or ASIC farm can run
 * enormous numbers of guesses in parallel. argon2id is **memory**-hard: every
 * guess must allocate the configured memory, which is the one resource an
 * attacker cannot parallelise cheaply. It won the Password Hashing Competition
 * and is the current OWASP recommendation.
 *
 * The `id` variant specifically is a hybrid: argon2i resists side-channel
 * attacks, argon2d resists GPU cracking, and argon2id gets both.
 */

import argon2 from 'argon2';
import { logger } from '../common/logger.js';

/**
 * OWASP's recommended argon2id parameters.
 *
 * The trade-off being made: this costs ~95ms per hash on a typical machine.
 * That is deliberately slow. A user logging in never notices 95ms, but an
 * attacker with a stolen database is limited to roughly 10 guesses per second
 * per core instead of the millions per second a fast hash like SHA-256 allows.
 *
 * Do not lower these to make tests faster — a weakened default has a habit of
 * reaching production.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  /** 64 MiB. The memory-hardness parameter, and the main defence against GPUs. */
  memoryCost: 65_536,
  /** Iterations over that memory. */
  timeCost: 3,
  /** Lanes of parallelism. */
  parallelism: 4,
} as const;

/**
 * Hashes a plaintext password.
 *
 * The returned string is self-describing — it embeds the algorithm, parameters
 * and a per-password random salt, e.g.
 * `$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>`. That is why no salt column
 * exists in the schema, and why parameters can be raised later without
 * invalidating existing hashes: each hash carries the settings it was made with.
 */
export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

/**
 * Verifies a password against a stored hash.
 *
 * Returns `false` rather than throwing on a malformed hash. A corrupt row must
 * read as "wrong password" — not as a 500 that tells an attacker they found
 * something unusual about that particular account.
 */
export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext);
  } catch (error) {
    logger.error({ err: error }, 'password verification failed — malformed hash?');
    return false;
  }
}

/**
 * A pre-computed hash of a throwaway value, used to equalise login timing.
 *
 * Without this, "no such email" returns in ~1ms while "wrong password" takes
 * ~95ms, and the difference is trivially measurable. That turns the login
 * endpoint into a user-enumeration oracle: an attacker learns which addresses
 * hold accounts, which is exactly what a credential-stuffing campaign needs.
 *
 * The auth service verifies against this when no user is found, so both paths
 * cost the same. Computed lazily and cached, because hashing at import time
 * would add ~95ms to every process start.
 */
let dummyHashCache: string | null = null;

export async function getDummyHash(): Promise<string> {
  dummyHashCache ??= await hashPassword('shortly-timing-equalisation-placeholder');
  return dummyHashCache;
}
