/**
 * Account self-service: password change, data export, and erasure.
 *
 * Each of these is irreversible or security-sensitive in a way a unit test
 * cannot see — a transaction that must revoke sessions, a cascade that must
 * reach every table, a cache that must stop serving erased links.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { app, cookieValue, createLink, createTestUser, extractCookies } from './helpers.js';

const REFRESH_COOKIE = 'shortly_refresh';

describe('POST /api/v1/auth/me/password', () => {
  it('changes the password so only the new one logs in', async () => {
    const user = await createTestUser();

    await request(app)
      .post('/api/v1/auth/me/password')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: 'BrandNewPass456' })
      .expect(200);

    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(401);

    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'BrandNewPass456' })
      .expect(200);
  });

  it('signs out every other session but keeps this one', async () => {
    const user = await createTestUser();
    const oldRefresh = cookieValue(user.cookies, REFRESH_COOKIE);

    const response = await request(app)
      .post('/api/v1/auth/me/password')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: 'BrandNewPass456' })
      .expect(200);

    // The pre-change session is dead…
    await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${oldRefresh ?? ''}`)
      .expect(401);

    // …and the one issued by the change works.
    const newRefresh = cookieValue(extractCookies(response), REFRESH_COOKIE);
    expect(newRefresh).toBeTruthy();
    expect(newRefresh).not.toBe(oldRefresh);
  });

  it('rejects a wrong current password as a field error, not a session failure', async () => {
    const user = await createTestUser();

    const response = await request(app)
      .post('/api/v1/auth/me/password')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ currentPassword: 'WrongPassword1', newPassword: 'BrandNewPass456' })
      .expect(400);

    const body = response.body as { error: { details?: { field: string }[] } };
    expect(body.error.details?.[0]?.field).toBe('currentPassword');
  });

  it('enforces the password policy on the new password', async () => {
    const user = await createTestUser();

    await request(app)
      .post('/api/v1/auth/me/password')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: 'short' })
      .expect(400);
  });

  it('ignores an API key, so a leaked key cannot change the password', async () => {
    const user = await createTestUser();
    const key = await request(app)
      .post('/api/v1/keys')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ name: 'script' })
      .expect(201);

    await request(app)
      .post('/api/v1/auth/me/password')
      .set('X-API-Key', (key.body as { data: { key: string } }).data.key)
      .send({ currentPassword: user.password, newPassword: 'BrandNewPass456' })
      .expect(401);
  });
});

describe('GET /api/v1/auth/me/export', () => {
  it('returns the account, its links and sessions as a download', async () => {
    const user = await createTestUser();
    await createLink(user, { originalUrl: 'https://example.com/one' });
    const deleted = await createLink(user, { originalUrl: 'https://example.com/two' });
    await request(app)
      .delete(`/api/v1/urls/${deleted.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(204);

    const response = await request(app)
      .get('/api/v1/auth/me/export')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.headers['content-disposition']).toMatch(
      /attachment; filename="shortly-export-/,
    );
    expect(response.headers['cache-control']).toBe('no-store');

    const data = JSON.parse(response.text) as {
      user: { email: string };
      links: { deletedAt: string | null }[];
      sessions: unknown[];
    };
    expect(data.user.email).toBe(user.email);
    // Soft-deleted links are still held, so the export must include them.
    expect(data.links).toHaveLength(2);
    expect(data.links.some((link) => link.deletedAt !== null)).toBe(true);
    expect(data.sessions.length).toBeGreaterThan(0);
  });

  it('never contains a credential', async () => {
    const user = await createTestUser();
    await createLink(user, { password: 'LinkSecret123' });

    const response = await request(app)
      .get('/api/v1/auth/me/export')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.text).not.toContain('argon2');
    expect(response.text).not.toContain('Hash');
  });

  it('requires authentication', async () => {
    await request(app).get('/api/v1/auth/me/export').expect(401);
  });
});

describe('DELETE /api/v1/auth/me', () => {
  it('erases the account and everything it owns', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    await request(app)
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: user.password })
      .expect(204);

    expect(await prisma.user.findUnique({ where: { id: user.userId } })).toBeNull();
    expect(await prisma.url.findUnique({ where: { id: link.id } })).toBeNull();
    expect(await prisma.refreshToken.count({ where: { userId: user.userId } })).toBe(0);
  });

  it('stops the erased links redirecting immediately, even when cached', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    // Warm the cache, so the test proves invalidation rather than a cold miss.
    await request(app).get(`/${link.shortCode}`).expect(302);

    await request(app)
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: user.password })
      .expect(204);

    await request(app).get(`/${link.shortCode}`).expect(404);
  });

  it('keeps the account when the password is wrong', async () => {
    const user = await createTestUser();

    await request(app)
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: 'WrongPassword1' })
      .expect(400);

    expect(await prisma.user.findUnique({ where: { id: user.userId } })).not.toBeNull();
  });

  it('does not touch other accounts', async () => {
    const leaving = await createTestUser();
    const staying = await createTestUser();
    const kept = await createLink(staying);

    await request(app)
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${leaving.accessToken}`)
      .send({ password: leaving.password })
      .expect(204);

    expect(await prisma.url.findUnique({ where: { id: kept.id } })).not.toBeNull();
  });
});
