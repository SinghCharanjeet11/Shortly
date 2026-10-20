/**
 * Authentication, against a real database.
 *
 * The rotation and reuse-detection tests are the reason this file exists. They
 * involve three sequential writes and a transaction, and no mock can tell you
 * whether that actually behaves correctly under a real Postgres.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { app, cookieValue, createTestUser, extractCookies } from './helpers.js';

const REFRESH_COOKIE = 'shortly_refresh';

describe('POST /api/v1/auth/register', () => {
  it('creates a user and issues a token pair', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'new@test.dev', password: 'ValidPass123', name: 'New User' })
      .expect(201);

    const body = response.body as { data: { user: { email: string }; accessToken: string } };
    expect(body.data.user.email).toBe('new@test.dev');
    expect(body.data.accessToken).toBeTruthy();
  });

  it('never returns the password hash', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'hash@test.dev', password: 'ValidPass123', name: 'H' })
      .expect(201);

    // Asserted against the whole serialised body, not just the user object —
    // that catches a leak anywhere in the response, including nested.
    expect(JSON.stringify(response.body)).not.toContain('argon2');
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');
  });

  it('stores an argon2id hash, never the plaintext', async () => {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'stored@test.dev', password: 'ValidPass123', name: 'S' })
      .expect(201);

    const user = await prisma.user.findUnique({ where: { email: 'stored@test.dev' } });
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user?.passwordHash).not.toContain('ValidPass123');
  });

  it('normalises the email before storing it', async () => {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ email: '  MiXeD@Test.DEV  ', password: 'ValidPass123', name: 'M' })
      .expect(201);

    // Proves the `.pipe()` ordering in emailSchema works end to end: trimmed and
    // lowercased *before* validation, not after.
    expect(await prisma.user.findUnique({ where: { email: 'mixed@test.dev' } })).not.toBeNull();
  });

  it('rejects a duplicate email', async () => {
    const user = await createTestUser();
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: user.email, password: 'ValidPass123', name: 'Dup' })
      .expect(409);

    expect((response.body as { error: { code: string } }).error.code).toBe('EMAIL_TAKEN');
  });
});

describe('POST /api/v1/auth/login', () => {
  it('returns identical errors for a wrong password and an unknown email', async () => {
    const user = await createTestUser();

    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'WrongPassword123' })
      .expect(401);

    const unknownEmail = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@test.dev', password: 'WrongPassword123' })
      .expect(401);

    /**
     * Identical error payloads, deliberately. Any difference — a distinct code,
     * a different message — turns login into a user-enumeration oracle, handing
     * an attacker a verified list of addresses to target.
     *
     * `requestId` is excluded because it is unique per request by design; it
     * carries no information about whether the account exists.
     */
    const wrongBody = wrongPassword.body as { error: unknown };
    const unknownBody = unknownEmail.body as { error: unknown };
    expect(wrongBody.error).toEqual(unknownBody.error);
  });

  it('takes comparable time whether or not the account exists', async () => {
    /**
     * The other half of enumeration defence, and the one a payload comparison
     * cannot catch.
     *
     * Returning early on "no such user" would make that path ~1ms while a wrong
     * password costs a full argon2 verification (~95ms). That gap is trivially
     * measurable over a few requests. The service verifies against a dummy hash
     * when no user is found, so both paths pay the same cost.
     *
     * The bound is loose — a ratio, not an absolute — because absolute timings
     * on shared CI hardware are far too noisy to assert on.
     */
    const user = await createTestUser();

    const time = async (email: string): Promise<number> => {
      const start = performance.now();
      await request(app).post('/api/v1/auth/login').send({ email, password: 'WrongPassword123' });
      return performance.now() - start;
    };

    // Warm up, so argon2's first-call cost lands outside the measurement.
    await time(user.email);

    const existing = await time(user.email);
    const missing = await time('definitely-not-a-user@test.dev');

    // Neither path may be more than 3x the other.
    const ratio = Math.max(existing, missing) / Math.min(existing, missing);
    expect(ratio, `existing=${existing.toFixed(0)}ms missing=${missing.toFixed(0)}ms`).toBeLessThan(
      3,
    );
  });

  it('sets a hardened refresh cookie', async () => {
    const user = await createTestUser();
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(200);

    const cookie = extractCookies(response).find((c) => c.startsWith(REFRESH_COOKIE));
    expect(cookie).toBeDefined();
    // HttpOnly: unreadable by an XSS payload. SameSite=Strict: the CSRF defence.
    // Path: limits the cookie to the three endpoints that need it.
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/v1/auth');
  });

  it('never puts the refresh token in the response body', async () => {
    const user = await createTestUser();
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(200);

    // If it were in the body, JavaScript could read it — defeating the entire
    // point of the httpOnly cookie.
    expect(JSON.stringify(response.body)).not.toContain('refreshToken');
  });
});

describe('POST /api/v1/auth/refresh — rotation and theft detection', () => {
  it('rotates the token, invalidating the one presented', async () => {
    const user = await createTestUser();
    const first = cookieValue(user.cookies, REFRESH_COOKIE);
    expect(first).toBeDefined();

    const response = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${first!}`)
      .expect(200);

    const second = cookieValue(extractCookies(response), REFRESH_COOKIE);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it('links the rotation chain in the database', async () => {
    const user = await createTestUser();
    const first = cookieValue(user.cookies, REFRESH_COOKIE)!;

    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${first}`)
      .expect(200);

    const tokens = await prisma.refreshToken.findMany({
      where: { userId: user.userId },
      orderBy: { createdAt: 'asc' },
    });

    expect(tokens).toHaveLength(2);
    // The consumed token is revoked and points at its replacement — that chain
    // is what makes replay detectable.
    expect(tokens[0]?.revokedAt).not.toBeNull();
    expect(tokens[0]?.replacedById).toBe(tokens[1]?.id);
    expect(tokens[1]?.revokedAt).toBeNull();
  });

  it('revokes every session when a consumed token is replayed', async () => {
    const user = await createTestUser();
    const stolen = cookieValue(user.cookies, REFRESH_COOKIE)!;

    // The attacker uses the stolen token first.
    const rotated = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${stolen}`)
      .expect(200);

    const attackerToken = cookieValue(extractCookies(rotated), REFRESH_COOKIE)!;

    // The real user then presents the original — they never saw the replacement.
    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${stolen}`)
      .expect(401);

    /**
     * The decisive assertion: the *attacker's* token is dead too.
     *
     * Rotation guarantees single use, so a revoked token being presented can
     * only mean a copy exists. We cannot tell victim from attacker, so the whole
     * chain dies and the password becomes the only way back in.
     */
    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${attackerToken}`)
      .expect(401);

    const live = await prisma.refreshToken.count({
      where: { userId: user.userId, revokedAt: null },
    });
    expect(live).toBe(0);
  });

  it('rejects an unknown refresh token', async () => {
    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=totally-made-up-token`)
      .expect(401);
  });

  it('requires a cookie at all', async () => {
    await request(app).post('/api/v1/auth/refresh').expect(401);
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('revokes the session and is idempotent', async () => {
    const user = await createTestUser();
    const token = cookieValue(user.cookies, REFRESH_COOKIE)!;

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', `${REFRESH_COOKIE}=${token}`)
      .expect(200);

    expect(
      await prisma.refreshToken.count({ where: { userId: user.userId, revokedAt: null } }),
    ).toBe(0);

    // Clicking log out twice, or with a stale cookie, must not error — the user
    // should end up logged out either way.
    await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', `${REFRESH_COOKIE}=${token}`)
      .expect(200);
  });
});

describe('GET /api/v1/auth/me', () => {
  it('returns the caller and rejects bad credentials', async () => {
    const user = await createTestUser();

    const response = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect((response.body as { data: { email: string } }).data.email).toBe(user.email);

    await request(app).get('/api/v1/auth/me').expect(401);
    await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer nonsense').expect(401);
  });
});

describe('session hint cookie', () => {
  const HINT_COOKIE = 'shortly_session';

  it('is set beside the refresh cookie, readable by script and site-wide', async () => {
    const user = await createTestUser();
    const hint = user.cookies.find((cookie) => cookie.startsWith(`${HINT_COOKIE}=`));

    expect(hint).toBeDefined();
    // Readable is the point: the SPA checks it before attempting a refresh.
    expect(hint).not.toMatch(/HttpOnly/i);
    expect(hint).toMatch(/Path=\//);
    expect(hint).toMatch(/SameSite=Strict/i);
  });

  it('is cleared on logout', async () => {
    const user = await createTestUser();
    const refresh = cookieValue(user.cookies, REFRESH_COOKIE) ?? '';

    const response = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', `${REFRESH_COOKIE}=${refresh}`)
      .expect(200);

    expect(extractCookies(response).some((c) => c.startsWith(`${HINT_COOKIE}=;`))).toBe(true);
  });

  it('is cleared when a refresh fails, so the client stops retrying', async () => {
    const response = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=not-a-real-token; ${HINT_COOKIE}=1`)
      .expect(401);

    const cleared = extractCookies(response);
    expect(cleared.some((c) => c.startsWith(`${HINT_COOKIE}=;`))).toBe(true);
    expect(cleared.some((c) => c.startsWith(`${REFRESH_COOKIE}=;`))).toBe(true);
  });
});
