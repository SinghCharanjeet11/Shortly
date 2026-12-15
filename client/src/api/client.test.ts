/**
 * The API client's token-refresh behaviour.
 *
 * This is the highest-risk code in the frontend, and the risk is not obvious:
 * getting it wrong does not produce a broken request, it produces a user being
 * silently logged out because the *server* concluded their token was stolen.
 *
 * `fetch` is stubbed so every scenario is deterministic and offline.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, getAccessToken, setAccessToken } from './client.js';

/** Builds a Response-like object for the stub. */
function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: () => Promise.resolve(body),
  } as Response;
}

const success = (data: unknown) => jsonResponse(200, { success: true, data });
const failure = (status: number, code: string, message = 'error') =>
  jsonResponse(status, { success: false, error: { code, message }, requestId: 'req-1' });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  setAccessToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('request basics', () => {
  it('unwraps the success envelope', async () => {
    fetchMock.mockResolvedValueOnce(success({ id: '1', name: 'Link' }));

    await expect(apiRequest('/urls/1')).resolves.toEqual({ id: '1', name: 'Link' });
  });

  it('attaches the bearer token when one is set', async () => {
    setAccessToken('token-abc');
    fetchMock.mockResolvedValueOnce(success({}));

    await apiRequest('/urls');

    // Asserted against the serialised call, which avoids narrowing vitest's
    // loosely-typed `mock.calls` and reads just as clearly.
    expect(JSON.stringify(fetchMock.mock.calls[0])).toContain('Bearer token-abc');
  });

  it('sends credentials on every request', async () => {
    fetchMock.mockResolvedValueOnce(success({}));
    await apiRequest('/urls');

    // Required for the httpOnly refresh cookie to be included at all.
    expect(JSON.stringify(fetchMock.mock.calls[0])).toContain('"credentials":"include"');
  });

  it('throws an ApiError carrying the server code', async () => {
    fetchMock.mockResolvedValueOnce(failure(404, 'URL_NOT_FOUND', 'No such link'));

    await expect(apiRequest('/urls/missing')).rejects.toMatchObject({
      code: 'URL_NOT_FOUND',
      status: 404,
      message: 'No such link',
    });
  });

  it('returns undefined for 204 without parsing a body', async () => {
    // No `json` method at all — if the client tried to parse a 204 it would
    // throw here, which is exactly the regression this guards against.
    fetchMock.mockResolvedValueOnce({ status: 204, ok: true });

    await expect(apiRequest('/urls/1')).resolves.toBeUndefined();
  });
});

describe('token refresh', () => {
  it('refreshes once on TOKEN_EXPIRED and retries the original request', async () => {
    setAccessToken('expired-token');

    fetchMock
      .mockResolvedValueOnce(failure(401, 'TOKEN_EXPIRED')) // original
      .mockResolvedValueOnce(success({ accessToken: 'fresh-token' })) // refresh
      .mockResolvedValueOnce(success({ id: '1' })); // retry

    await expect(apiRequest('/urls/1')).resolves.toEqual({ id: '1' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getAccessToken()).toBe('fresh-token');
  });

  it('does NOT refresh on TOKEN_INVALID', async () => {
    setAccessToken('bad-token');
    fetchMock.mockResolvedValueOnce(failure(401, 'TOKEN_INVALID'));

    await expect(apiRequest('/urls/1')).rejects.toBeInstanceOf(ApiError);

    /**
     * The distinction matters more than it looks.
     *
     * `TOKEN_INVALID` means forged, malformed — or a session the server already
     * revoked after detecting token reuse. Refreshing in that state is not just
     * futile, it is actively wrong: it would present a revoked refresh token and
     * confirm the theft signal a second time.
     */
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries only once, then surfaces the error', async () => {
    setAccessToken('expired-token');

    fetchMock
      .mockResolvedValueOnce(failure(401, 'TOKEN_EXPIRED'))
      .mockResolvedValueOnce(success({ accessToken: 'fresh' }))
      .mockResolvedValueOnce(failure(401, 'TOKEN_EXPIRED')); // still expired

    await expect(apiRequest('/urls/1')).rejects.toBeInstanceOf(ApiError);

    // Original + refresh + retry. No infinite recursion.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clears the token when the refresh itself fails', async () => {
    setAccessToken('expired-token');

    fetchMock
      .mockResolvedValueOnce(failure(401, 'TOKEN_EXPIRED'))
      .mockResolvedValueOnce(jsonResponse(401, { success: false, error: {} })); // refresh fails

    await expect(apiRequest('/urls/1')).rejects.toBeInstanceOf(ApiError);
    expect(getAccessToken()).toBeNull();
  });

  it('issues exactly ONE refresh for many concurrent 401s', async () => {
    setAccessToken('expired-token');

    /**
     * The single most important test in this file.
     *
     * When a token expires, every in-flight request 401s at once. If each one
     * refreshed independently, the first would consume the refresh token and the
     * rest would present an already-rotated one — which the server correctly
     * reads as **token theft** and responds to by revoking every session. The
     * user gets logged out by their own dashboard loading.
     *
     * So concurrent 401s must all wait on a single in-flight refresh.
     */
    let refreshCalls = 0;

    // Typed as returning `unknown` so the mock's promise return is not read as a
    // misused async callback — vitest's mock signature expects a sync shape here.
    fetchMock.mockImplementation((url: string): unknown => {
      if (url.includes('/auth/refresh')) {
        refreshCalls += 1;
        return Promise.resolve(success({ accessToken: 'fresh-token' }));
      }
      // Every original request 401s; retries (which carry the fresh token) pass.
      return Promise.resolve(
        getAccessToken() === 'fresh-token' ? success({ ok: true }) : failure(401, 'TOKEN_EXPIRED'),
      );
    });

    await Promise.all([
      apiRequest('/urls/1'),
      apiRequest('/urls/2'),
      apiRequest('/urls/3'),
      apiRequest('/urls/4'),
      apiRequest('/urls/5'),
    ]);

    expect(refreshCalls).toBe(1);
  });

  it('starts a fresh refresh after the previous one settles', async () => {
    setAccessToken('expired');
    let refreshCalls = 0;

    // Typed as returning `unknown` so the mock's promise return is not read as a
    // misused async callback — vitest's mock signature expects a sync shape here.
    fetchMock.mockImplementation((url: string): unknown => {
      if (url.includes('/auth/refresh')) {
        refreshCalls += 1;
        return Promise.resolve(success({ accessToken: `token-${String(refreshCalls)}` }));
      }
      return Promise.resolve(
        getAccessToken()?.startsWith('token-')
          ? success({ ok: true })
          : failure(401, 'TOKEN_EXPIRED'),
      );
    });

    await apiRequest('/urls/1');
    // Expire again — the guard must not permanently latch after the first use.
    setAccessToken('expired');
    await apiRequest('/urls/2');

    expect(refreshCalls).toBe(2);
  });
});

describe('ApiError', () => {
  it('exposes field-level details for form highlighting', () => {
    const error = new ApiError('VALIDATION_ERROR', 'Invalid', 400, [
      { field: 'originalUrl', message: 'Enter a valid URL' },
    ]);

    expect(error.fieldError('originalUrl')).toBe('Enter a valid URL');
    expect(error.fieldError('customAlias')).toBeUndefined();
  });
});

describe('responses that are not the JSON envelope', () => {
  /** A proxy's HTML error page: `json()` rejects, as it does in a browser. */
  const htmlResponse = (status: number) =>
    ({
      status,
      ok: false,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    }) as Response;

  it('turns a proxy 502 into an ApiError that says the service is unavailable', async () => {
    fetchMock.mockResolvedValueOnce(htmlResponse(502));

    const error = await apiRequest('/urls').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);
    expect((error as ApiError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('keeps the status of any other unreadable response', async () => {
    fetchMock.mockResolvedValueOnce(htmlResponse(500));

    const error = await apiRequest('/urls').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(500);
  });
});
