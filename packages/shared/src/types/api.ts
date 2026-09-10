/**
 * The uniform response envelope.
 *
 * Every endpoint — success or failure — returns one of these two shapes. The
 * payoff is on the client: a single response interceptor can unwrap `data`,
 * surface `error.message`, and attach `requestId` to a bug report, without any
 * endpoint-specific parsing logic.
 */

/** Machine-readable error codes. The client switches on these; humans read `message`. */
export const ERROR_CODES = {
  // --- 400 ---------------------------------------------------------------
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_URL: 'INVALID_URL',
  /** The target URL resolves to a private/internal address — see the SSRF guard. */
  BLOCKED_URL: 'BLOCKED_URL',

  // --- 401 / 403 ---------------------------------------------------------
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  FORBIDDEN: 'FORBIDDEN',
  /** A password-protected link was opened without (or with a wrong) password. */
  PASSWORD_REQUIRED: 'PASSWORD_REQUIRED',

  // --- 404 ---------------------------------------------------------------
  NOT_FOUND: 'NOT_FOUND',
  URL_NOT_FOUND: 'URL_NOT_FOUND',

  // --- 409 ---------------------------------------------------------------
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  ALIAS_TAKEN: 'ALIAS_TAKEN',
  ALIAS_RESERVED: 'ALIAS_RESERVED',

  // --- 410 ---------------------------------------------------------------
  /** Distinct from NOT_FOUND on purpose: the link existed, and no longer resolves. */
  URL_EXPIRED: 'URL_EXPIRED',
  URL_DISABLED: 'URL_DISABLED',
  CLICK_LIMIT_REACHED: 'CLICK_LIMIT_REACHED',

  // --- 409 / 422 (idempotency) -------------------------------------------
  /**
   * The same `Idempotency-Key` is currently in flight.
   *
   * A retry is the correct response, which is why this is 409 rather than an
   * error: the first attempt may still succeed, and duplicating the work is
   * exactly what the key exists to prevent.
   */
  IDEMPOTENT_REQUEST_IN_PROGRESS: 'IDEMPOTENT_REQUEST_IN_PROGRESS',
  /**
   * An `Idempotency-Key` was reused with a *different* request body.
   *
   * Always a client bug, and never safe to guess at: replaying the first
   * response would return a link for the wrong destination, while processing
   * the new body would defeat the guarantee the key was meant to provide.
   */
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',

  // --- 429 / 5xx ---------------------------------------------------------
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** A planned feature that is not built yet — fails loudly rather than silently. */
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Pagination metadata attached to any list response. */
export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface ApiSuccessResponse<TData> {
  success: true;
  data: TData;
  /** Present on list endpoints; omitted for single-resource responses. */
  meta?: PaginationMeta;
}

/** One field-level validation failure, so the client can highlight the right input. */
export interface ApiErrorDetail {
  /** Dot path to the offending field, e.g. `originalUrl` or `options.expiresAt`. */
  field: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: ApiErrorDetail[];
  };
  /**
   * Correlates this exact response with the server logs. Surfaced in the UI on
   * 5xx so a user can paste it into a bug report and we can find the request.
   */
  requestId: string;
}

export type ApiResponse<TData> = ApiSuccessResponse<TData> | ApiErrorResponse;
