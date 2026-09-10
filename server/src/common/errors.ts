/**
 * The application's error hierarchy.
 *
 * The problem this solves: without it, a service layer that wants to signal
 * "this link is gone" either has to know about HTTP status codes (coupling
 * business logic to the transport) or return an awkward `{ ok: false }` union
 * that every caller must unwrap. Here a service simply throws `new GoneError(…)`
 * and the single error-handling middleware turns it into the right response.
 *
 * The critical distinction is **operational vs programmer error**:
 *
 *   • Operational — expected in normal running: a bad request, a missing row, a
 *     rate limit. The client caused it, the message is safe to show them, and
 *     the process is perfectly healthy.
 *
 *   • Programmer — a bug: a null dereference, a failed invariant. The client
 *     must be told nothing beyond "internal error", because the message may
 *     contain a stack trace, a query, or a connection string.
 *
 * `isOperational` is what lets one middleware make that call correctly every
 * time, instead of relying on each throw site to remember.
 */

import { ERROR_CODES, type ApiErrorDetail, type ErrorCode } from '@shortly/shared';

export abstract class AppError extends Error {
  /** HTTP status this maps to. */
  abstract readonly statusCode: number;
  /** Stable, machine-readable code the client can branch on. */
  abstract readonly code: ErrorCode;

  /**
   * True when this error is an expected part of normal operation, and therefore
   * safe to describe to the caller. Anything false is reported as a generic 500.
   */
  readonly isOperational: boolean = true;

  /** Optional per-field breakdown, so a form can highlight the right input. */
  readonly details?: ApiErrorDetail[];

  constructor(message: string, details?: ApiErrorDetail[]) {
    super(message);
    // Restores the prototype chain, which TypeScript breaks when extending
    // built-ins. Without it `instanceof AppError` returns false and the error
    // handler silently treats every custom error as an unknown 500.
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = new.target.name;
    if (details) this.details = details;
    // Omits this constructor from the stack trace, so the trace starts at the
    // line that actually threw.
    Error.captureStackTrace(this, new.target);
  }
}

// ---------------------------------------------------------------------------
// 400 — the request itself is malformed
// ---------------------------------------------------------------------------

export class ValidationError extends AppError {
  readonly statusCode = 400;
  readonly code = ERROR_CODES.VALIDATION_ERROR;
}

/** The submitted URL is syntactically unusable. */
export class InvalidUrlError extends AppError {
  readonly statusCode = 400;
  readonly code = ERROR_CODES.INVALID_URL;
}

/**
 * The URL is well-formed but points somewhere we refuse to shorten — a private
 * address, loopback, or a cloud metadata endpoint. See `utils/urlValidator.ts`
 * for why this is a security control rather than a policy preference.
 */
export class BlockedUrlError extends AppError {
  readonly statusCode = 400;
  readonly code = ERROR_CODES.BLOCKED_URL;
}

// ---------------------------------------------------------------------------
// 401 / 403 — identity and permission
// ---------------------------------------------------------------------------

export class UnauthenticatedError extends AppError {
  readonly statusCode = 401;
  readonly code = ERROR_CODES.UNAUTHENTICATED;

  constructor(message = 'Authentication required') {
    super(message);
  }
}

/**
 * The access token is past its expiry.
 *
 * Kept distinct from {@link TokenInvalidError} so a client can tell "refresh
 * silently" from "log in again". Collapsing them would force a full re-login
 * every fifteen minutes.
 */
export class TokenExpiredError extends AppError {
  readonly statusCode = 401;
  readonly code = ERROR_CODES.TOKEN_EXPIRED;

  constructor(message = 'Your session has expired') {
    super(message);
  }
}

/** The token is malformed, forged, or of the wrong type. */
export class TokenInvalidError extends AppError {
  readonly statusCode = 401;
  readonly code = ERROR_CODES.TOKEN_INVALID;

  constructor(message = 'Invalid authentication token') {
    super(message);
  }
}

/**
 * Login failed.
 *
 * The message never says whether it was the email or the password that was
 * wrong. "No account with that email" is a user-enumeration oracle — it hands an
 * attacker a verified list of addresses to target.
 */
export class InvalidCredentialsError extends AppError {
  readonly statusCode = 401;
  readonly code = ERROR_CODES.INVALID_CREDENTIALS;

  constructor(message = 'Incorrect email or password') {
    super(message);
  }
}

/** Registration attempted with an address that already has an account. */
export class EmailTakenError extends AppError {
  readonly statusCode = 409;
  readonly code = ERROR_CODES.EMAIL_TAKEN;

  constructor(message = 'An account with that email already exists') {
    super(message);
  }
}

export class ForbiddenError extends AppError {
  readonly statusCode = 403;
  readonly code = ERROR_CODES.FORBIDDEN;

  constructor(message = 'You do not have permission to perform this action') {
    super(message);
  }
}

/** A password-protected link was opened without a valid password. */
export class PasswordRequiredError extends AppError {
  readonly statusCode = 401;
  readonly code = ERROR_CODES.PASSWORD_REQUIRED;

  constructor(message = 'This link is password protected') {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// 404 — no such thing
// ---------------------------------------------------------------------------

export class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = ERROR_CODES.NOT_FOUND;

  constructor(message = 'Resource not found') {
    super(message);
  }
}

export class UrlNotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = ERROR_CODES.URL_NOT_FOUND;

  constructor(message = 'This short link does not exist') {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// 409 — the request conflicts with existing state
// ---------------------------------------------------------------------------

export class ConflictError extends AppError {
  readonly statusCode = 409;
  readonly code: ErrorCode = ERROR_CODES.ALIAS_TAKEN;

  constructor(message: string, code?: ErrorCode) {
    super(message);
    if (code) this.code = code;
  }
}

/**
 * The same `Idempotency-Key` is already being processed.
 *
 * 409 rather than 202 or a silent wait: the honest answer is "your first attempt
 * is still running, ask again shortly". Holding the second request open until
 * the first finishes would tie up a connection and turn one slow request into
 * two.
 */
export class IdempotentRequestInProgressError extends AppError {
  readonly statusCode = 409;
  readonly code = ERROR_CODES.IDEMPOTENT_REQUEST_IN_PROGRESS;

  constructor() {
    super('A request with this Idempotency-Key is already in progress. Retry shortly.');
  }
}

/**
 * An `Idempotency-Key` was reused with a different request body.
 *
 * 422, following the IETF idempotency-key draft. Neither available behaviour is
 * acceptable, which is why this must be an error rather than a choice: replaying
 * the stored response would hand back a link for the wrong destination, and
 * honouring the new body would silently void the guarantee the key exists to
 * provide.
 */
export class IdempotencyKeyReusedError extends AppError {
  readonly statusCode = 422;
  readonly code = ERROR_CODES.IDEMPOTENCY_KEY_REUSED;

  constructor() {
    super('This Idempotency-Key was already used with a different request body.');
  }
}

export class AliasTakenError extends AppError {
  readonly statusCode = 409;
  readonly code = ERROR_CODES.ALIAS_TAKEN;

  constructor(alias: string) {
    super(`The alias "${alias}" is already taken`);
  }
}

export class AliasReservedError extends AppError {
  readonly statusCode = 409;
  readonly code = ERROR_CODES.ALIAS_RESERVED;

  constructor(alias: string) {
    super(`The alias "${alias}" is reserved and cannot be used`);
  }
}

// ---------------------------------------------------------------------------
// 410 — it existed, and deliberately no longer resolves
// ---------------------------------------------------------------------------

/**
 * 410 Gone rather than 404, for all three cases below.
 *
 * The distinction is real and worth keeping: 404 means "never existed", 410
 * means "existed and is intentionally finished". It tells the user their link
 * wasn't mistyped, and it tells crawlers to stop retrying.
 */
export class UrlExpiredError extends AppError {
  readonly statusCode = 410;
  readonly code = ERROR_CODES.URL_EXPIRED;

  constructor(message = 'This link has expired') {
    super(message);
  }
}

export class UrlDisabledError extends AppError {
  readonly statusCode = 410;
  readonly code = ERROR_CODES.URL_DISABLED;

  constructor(message = 'This link has been disabled') {
    super(message);
  }
}

export class ClickLimitReachedError extends AppError {
  readonly statusCode = 410;
  readonly code = ERROR_CODES.CLICK_LIMIT_REACHED;

  constructor(message = 'This link has reached its click limit') {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// 429 / 5xx
// ---------------------------------------------------------------------------

export class RateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = ERROR_CODES.RATE_LIMITED;

  /** Seconds until the caller may retry — becomes the `Retry-After` header. */
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message = 'Too many requests') {
    super(message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * A genuine internal fault.
 *
 * `isOperational = false` is the important part: the error handler will log the
 * full detail server-side but return only a generic message to the client.
 */
export class InternalError extends AppError {
  readonly statusCode = 500;
  readonly code = ERROR_CODES.INTERNAL_ERROR;
  override readonly isOperational = false;

  constructor(message = 'An unexpected error occurred') {
    super(message);
  }
}

/**
 * A feature that is planned but not yet built.
 *
 * Exists so an unfinished capability fails loudly instead of being silently
 * ignored — the difference between a user learning that password protection is
 * unavailable and a user believing their link is protected when it is not.
 * Every use of this is temporary and disappears with the phase that implements it.
 */
export class NotImplementedError extends AppError {
  readonly statusCode = 501;
  readonly code = ERROR_CODES.NOT_IMPLEMENTED;

  constructor(message = 'This feature is not available yet') {
    super(message);
  }
}

/** A dependency (database, cache, queue) is unreachable. */
export class ServiceUnavailableError extends AppError {
  readonly statusCode = 503;
  readonly code = ERROR_CODES.SERVICE_UNAVAILABLE;

  constructor(message = 'Service temporarily unavailable') {
    super(message);
  }
}

/** Narrows an unknown caught value to our hierarchy. */
export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
