/**
 * Typed API calls.
 *
 * Every return type comes from `@shortly/shared` — the same Zod schemas the
 * server validates with. That is the payoff of the contract package: rename a
 * field on the backend and these calls stop compiling, rather than failing at
 * runtime in front of a user.
 */

import type {
  AdminListUrlsQuery,
  AdminStatsResponse,
  AdminUrlResponse,
  AnalyticsOverview,
  ApiKeyCreated,
  ApiKeyResponse,
  AuthResponse,
  ChangePasswordInput,
  CreateUrlInput,
  ListUrlsQuery,
  LoginInput,
  PaginationMeta,
  PublicUser,
  RegisterInput,
  UpdateUrlInput,
  UrlAnalytics,
  UrlResponse,
} from '@shortly/shared';
import { api, apiBlob, apiRequest } from './client.js';

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const authApi = {
  register: (input: RegisterInput) => api.post<AuthResponse>('/auth/register', input),
  login: (input: LoginInput) => api.post<AuthResponse>('/auth/login', input),
  logout: () => api.post<{ message: string }>('/auth/logout'),
  me: () => api.get<PublicUser>('/auth/me'),

  /**
   * Called once on app boot to restore a session from the httpOnly cookie.
   *
   * Uses the raw request rather than the `api` helper so a 401 here is an
   * ordinary "not signed in" answer rather than triggering the refresh-retry
   * path — this *is* the refresh.
   */
  refresh: () => apiRequest<AuthResponse>('/auth/refresh', { method: 'POST' }),

  /** Responds like a login: every other session is ended, this one renewed. */
  changePassword: (input: ChangePasswordInput) =>
    api.post<AuthResponse>('/auth/me/password', input),

  /** The full account export, as a file the caller saves. */
  exportAccount: () => apiBlob('/auth/me/export'),

  /** Irreversible. The password is required even with a live session. */
  deleteAccount: (password: string) => api.delete<void>('/auth/me', { password }),
};

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/** A list response, with its pagination metadata. */
export interface PaginatedUrls {
  items: UrlResponse[];
  meta: PaginationMeta;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const urlsApi = {
  create: (input: CreateUrlInput) => api.post<UrlResponse>('/urls', input),

  /**
   * Uses `api.list` rather than `api.get`, because list endpoints carry `meta`
   * alongside `data` and the pagination controls need it.
   */
  list: async (query: Partial<ListUrlsQuery> = {}): Promise<PaginatedUrls> => {
    const result = await api.list<UrlResponse[]>(`/urls${buildQuery(query)}`);
    return { items: result.data, meta: result.meta! };
  },

  get: (id: string) => api.get<UrlResponse>(`/urls/${id}`),
  update: (id: string, input: UpdateUrlInput) => api.patch<UrlResponse>(`/urls/${id}`, input),
  remove: (id: string) => api.delete<void>(`/urls/${id}`),

  /**
   * QR codes are images, but behind authentication — so they are fetched as
   * Blobs with the access token rather than pointed at by `<img src>`, which
   * cannot send it. See `apiBlob`.
   */
  qr: (id: string, format: 'png' | 'svg' = 'png', size = 300) =>
    apiBlob(`/urls/${id}/qr${buildQuery({ format, size })}`),
};

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export const analyticsApi = {
  overview: (range = '7d') => api.get<AnalyticsOverview>(`/analytics/overview?range=${range}`),
  forUrl: (id: string, range = '7d', includeBots = false) =>
    api.get<UrlAnalytics>(`/analytics/urls/${id}${buildQuery({ range, includeBots })}`),
  exportCsv: (id: string, range = '7d') => apiBlob(`/analytics/urls/${id}/export?range=${range}`),
};

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

export const keysApi = {
  create: (name: string) => api.post<ApiKeyCreated>('/keys', { name }),
  list: () => api.get<ApiKeyResponse[]>('/keys'),
  revoke: (id: string) => api.delete<void>(`/keys/${id}`),
};

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export const publicApi = {
  /**
   * Submits the password for a protected link and receives its destination.
   *
   * `absolute: true` because unlock lives at the application root
   * (`POST /:code/unlock`), alongside the redirect, rather than under `/api/v1`.
   */
  unlock: (code: string, password: string) =>
    apiRequest<{ originalUrl: string }>(`/${code}/unlock`, {
      method: 'POST',
      body: { password },
      absolute: true,
    }),
};

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** An admin link listing, with its pagination metadata. */
export interface PaginatedAdminUrls {
  items: AdminUrlResponse[];
  meta: PaginationMeta;
}

/**
 * Every call here requires the ADMIN role and a real session — the server
 * rejects API keys on these routes. A non-admin receives 403, which the page
 * surfaces rather than hides: silently rendering an empty dashboard would look
 * like a bug rather than a permission boundary.
 */
export const adminApi = {
  stats: () => api.get<AdminStatsResponse>('/admin/stats'),

  listUrls: async (query: Partial<AdminListUrlsQuery> = {}): Promise<PaginatedAdminUrls> => {
    const result = await api.list<AdminUrlResponse[]>(`/admin/urls${buildQuery(query)}`);
    return { items: result.data, meta: result.meta! };
  },

  ban: (id: string, reason: string) =>
    api.post<AdminUrlResponse>(`/admin/urls/${id}/ban`, { reason }),

  unban: (id: string, reason: string) =>
    api.post<AdminUrlResponse>(`/admin/urls/${id}/unban`, { reason }),
};
