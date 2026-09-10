/**
 * The short-code generation contract.
 *
 * Code generation is the single most-discussed design decision in a URL
 * shortener, so it is deliberately modelled as a **strategy** rather than a
 * hardcoded helper. Swapping approaches is a config change, and the trade-offs
 * stay visible in the type system instead of buried in one function.
 *
 * | Strategy | Collisions | Guessable | Dedupes URLs | Coordination |
 * |----------|-----------|-----------|--------------|--------------|
 * | random   | rare, retried | no     | no           | none         |
 * | hash     | possible, probed | no  | yes          | none         |
 * | counter  | never     | **yes**   | no           | needs a sequence |
 * | KGS      | never     | no        | no           | needs a key service |
 *
 * We ship `random` by default. `counter` is excluded from the shipped options
 * on purpose: sequential codes let anyone enumerate every link in the system by
 * counting, which is a privacy failure no amount of speed justifies.
 */

export interface ShortCodeInput {
  /** The destination. Only the hash strategy uses it; random ignores it. */
  originalUrl: string;
  /**
   * 0 on the first try, incremented on each collision retry.
   *
   * This is what lets a *deterministic* strategy escape a collision: a pure
   * hash of the URL would return the same colliding code forever, so the
   * attempt number is mixed in to probe for the next free slot.
   */
  attempt: number;
}

export interface ShortCodeGenerator {
  /** Identifies the active strategy in logs and diagnostics. */
  readonly strategy: string;
  generate(input: ShortCodeInput): string;
}
