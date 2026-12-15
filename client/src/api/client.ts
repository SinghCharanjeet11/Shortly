/**
 * The HTTP client — and the trickiest piece of the frontend.
 *
 * ## Where the access token lives, and why
 *
 * In a module-scoped variable. **Not** localStorage, not sessionStorage, not a
 * readable cookie. Anything an XSS payload can read, it can exfiltrate; a plain
 * variable dies with the page and cannot be reached by injected script from
 * another context.
 *
 * The cost is that a page refresh loses the token. That is what the refresh
 * cookie is for: it is httpOnly, so JavaScript cannot read it either, and on
 * boot the app exchanges it for a fresh access token. Users stay signed in
 * without any credential ever being scriptable.
 *
 * ## The refresh stampede, and why the queue exists
 *
 * When an access token expires, several in-flight requests 401 at once. Naively
 * each retries by refreshing — so five requests fire five refreshes. With
 * rotation, the first consumes the token and the rest present one that is now
 * revoked, which the server correctly reads as **token theft** and revokes every
 * session. The user is logged out by their own dashboard loading.
 *
 * So exactly one refresh may be in flight. Everything else waits on that same
 * promise and retries once it settles.
 */

import type { ApiErrorDetail, ApiResponse, PaginationMeta } from '@shortly/shared';

const API_BASE = '/api/v1';

/** In memory only — see the note above. */
let accessToken: string | null = null;

/** Notifies the app when the session ends, so the UI can redirect to login. */
type SessionEndedHandler = () => void;
let onSessionEnded: SessionEndedHandler | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setSessionEndedHandler(handler: SessionEndedHandler): void {
  onSessionEnded = handler;
}

/** A failed request, carrying the server's machine-readable code. */
export class ApiError extends Error {
  constructor(
    /**
     * Typed as `string`, not `ErrorCode`, on purpose.
     *
     * The deployed API may be a version ahead of this bundle and send a code
     * this build has never heard of. Narrowing to the union would make that a
     * type lie; `string` keeps the client tolerant of version skew, and every
     * comparison against a known `ErrorCode` still type-checks.
     */
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: ApiErrorDetail[],
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** True when the error names a specific form field the UI can highlight. */
  fieldError(field: string): string | undefined {
    return this.details?.find((d) => d.field === field)?.message;
  }
}

/**
 * The single in-flight refresh, or null.
 *
 * This variable *is* the stampede guard: concurrent 401s all await the same
 * promise rather than starting their own refresh.
 */
/**
 * Reads the JSON envelope, or turns a non-JSON body into an `ApiError`.
 *
 * Not every response comes from the API. During a deploy, or when the API is
 * down, the reverse proxy answers with its own HTML error page (a 502 or 504);
 * a network middlebox may too. `response.json()` on that throws a bare
 * `SyntaxError`, which every caller then reported as "Something went wrong"
 * with nothing to go on. This keeps the status and says what happened.
 */
async function readEnvelope<T>(response: Response): Promise<ApiResponse<T>> {
  try {
    return (await response.json()) as ApiResponse<T>;
  } catch {
    const unavailable =
      response.status === 502 || response.status === 503 || response.status === 504;
    throw new ApiError(
      unavailable ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR',
      unavailable
        ? 'Shortly is restarting or unavailable. Please try again in a moment.'
        : `Unexpected response from the server (${String(response.status)}).`,
      response.status,
    );
  }
}

let refreshPromise: Promise<boolean> | null = null;

async function performRefresh(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      // Required for the httpOnly refresh cookie to be sent at all.
      credentials: 'include',
    });

    if (!response.ok) return false;

    const body = (await response.json()) as ApiResponse<{ accessToken: string }>;
    if (!body.success) return false;

    accessToken = body.data.accessToken;
    return true;
  } catch {
    // Network failure. Treated as "could not refresh" rather than throwing, so
    // the caller surfaces a normal error instead of an unhandled rejection.
    return false;
  }
}

/** Starts a refresh, or joins the one already running. */
function refreshAccessToken(): Promise<boolean> {
  refreshPromise ??= performRefresh().finally(() => {
    // Cleared only after settling, so late arrivals join this attempt rather
    // than starting a new one.
    refreshPromise = null;
  });

  return refreshPromise;
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /**
   * Treat `path` as an absolute URL instead of prefixing `/api/v1`.
   *
   * Needed only by the redirect-adjacent routes (`POST /:code/unlock`), which
   * live at the application root so that short links stay short.
   */
  absolute?: boolean;
  /** Internal: prevents infinite recursion when a retried request 401s again. */
  _isRetry?: boolean;
}

/** A success envelope including its optional pagination metadata. */
export interface ApiResult<TData> {
  data: TData;
  meta?: PaginationMeta;
}

/**
 * Issues an API request, refreshing the access token once on a 401.
 *
 * Returns the full envelope so list endpoints can read `meta`. Most callers
 * want only the payload and use {@link apiRequest} instead.
 */
export async function apiRequestWithMeta<TData>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResult<TData>> {
  const { body, _isRetry = false, absolute = false, headers, ...rest } = options;

  const response = await fetch(absolute ? path : `${API_BASE}${path}`, {
    ...rest,
    credentials: 'include',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

  // 204 has no body to parse.
  if (response.status === 204) return { data: undefined as TData };

  const payload = await readEnvelope<TData>(response);

  if (payload.success) {
    return payload.meta ? { data: payload.data, meta: payload.meta } : { data: payload.data };
  }

  const { code, message, details } = payload.error;

  /**
   * Refresh exactly once, and only for an *expired* token.
   *
   * `TOKEN_INVALID` means forged, malformed, or a revoked session — refreshing
   * would not help and, after reuse detection has fired, would be actively
   * wrong. Only `TOKEN_EXPIRED` is recoverable.
   */
  if (response.status === 401 && code === 'TOKEN_EXPIRED' && !_isRetry) {
    const refreshed = await refreshAccessToken();

    if (refreshed) {
      return apiRequestWithMeta<TData>(path, { ...options, _isRetry: true });
    }

    accessToken = null;
    onSessionEnded?.();
  }

  throw new ApiError(code, message, response.status, details, payload.requestId);
}

/** The common case: just the payload. */
export async function apiRequest<TData>(
  path: string,
  options: RequestOptions = {},
): Promise<TData> {
  return (await apiRequestWithMeta<TData>(path, options)).data;
}

/**
 * Fetches a binary response — a QR image, a CSV or JSON download — as a Blob.
 *
 * ## Why this exists
 *
 * Those endpoints require the access token, and the access token lives in
 * memory and travels as an `Authorization` header. A plain `<img src>` or
 * `<a href download>` sends cookies but never that header, so pointing one at
 * the endpoint gets a 401: a broken image, a download of an error envelope.
 * Fetching through here attaches the token (with the same one-shot refresh as
 * every other call), and the caller turns the Blob into an object URL.
 */
export async function apiBlob(path: string, _isRetry = false): Promise<Blob> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });

  if (response.ok) return response.blob();

  // Errors still arrive as the JSON envelope, whatever the success type is.
  const payload = await readEnvelope<never>(response);
  const { code, message, details } = payload.success
    ? { code: 'INTERNAL_ERROR' as const, message: 'Unexpected response', details: undefined }
    : payload.error;

  if (response.status === 401 && code === 'TOKEN_EXPIRED' && !_isRetry) {
    if (await refreshAccessToken()) return apiBlob(path, true);
    accessToken = null;
    onSessionEnded?.();
  }

  throw new ApiError(
    code,
    message,
    response.status,
    details,
    payload.success ? undefined : payload.requestId,
  );
}

/**
 * Saves a Blob as a file. The object URL is revoked on the next tick — long
 * enough for the click to start the download, short enough not to leak memory.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

/**
 * Reads a Blob as a `data:` URL, for showing a fetched image inline.
 *
 * A `data:` URL rather than `URL.createObjectURL`: the CSP allows
 * `img-src 'self' data:`, and a `blob:` source would mean widening it.
 */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      // `readAsDataURL` always yields a string; the check narrows the
      // `string | ArrayBuffer | null` that FileReader is typed as.
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read the image'));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Could not read the image'));
    };
    reader.readAsDataURL(blob);
  });
}

/** Convenience wrappers, so call sites read as verbs. */
export const api = {
  get: <T>(path: string) => apiRequest<T>(path),
  list: <T>(path: string) => apiRequestWithMeta<T>(path),
  post: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'PATCH', body }),
  delete: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'DELETE', body }),
};
