/**
 * Admin moderation, against real Postgres and Redis.
 *
 * Two things are being proven here, and the second is the one that would
 * otherwise ship broken:
 *
 *   1. The role boundary holds — an ordinary user cannot reach any of it.
 *   2. A ban actually stops the redirect. Flipping `isActive` in Postgres while
 *      Redis still serves the old value means a "banned" phishing link keeps
 *      sending people to the phishing site, and the moderator has been told it
 *      is handled. Only a real cache can prove the invalidation fires.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { redis } from '../../src/redis/client.js';
import { redisKeys } from '../../src/redis/keys.js';
import { app, createLink, createTestUser, type TestUser } from './helpers.js';

/** Promotes a user to ADMIN and returns a freshly-issued token carrying the role. */
async function createAdmin(): Promise<TestUser> {
  const user = await createTestUser();
  await prisma.user.update({ where: { id: user.userId }, data: { role: 'ADMIN' } });

  /**
   * Re-login is required, not optional.
   *
   * The role is a claim inside the access token, so the token minted at
   * registration still says USER. This is the documented trade-off of stateless
   * auth — a role change takes effect on the next token, within the 15-minute
   * TTL — and the test has to respect it rather than paper over it.
   */
  const response = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: user.password })
    .expect(200);

  return {
    ...user,
    accessToken: (response.body as { data: { accessToken: string } }).data.accessToken,
  };
}

describe('admin authorisation', () => {
  it('refuses an ordinary user', async () => {
    const user = await createTestUser();

    const response = await request(app)
      .get('/api/v1/admin/stats')
      .set('Authorization', `Bearer ${user.accessToken}`);

    // 403, not 404: they are authenticated and simply not permitted. Hiding the
    // route's existence buys nothing here — it is documented in the OpenAPI spec.
    expect(response.status).toBe(403);
  });

  it('refuses an anonymous caller', async () => {
    await request(app).get('/api/v1/admin/stats').expect(401);
  });

  it('refuses an API key even when it belongs to an admin', async () => {
    const admin = await createAdmin();

    const created = await request(app)
      .post('/api/v1/keys')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ name: 'admin automation' })
      .expect(201);

    const rawKey = (created.body as { data: { key: string } }).data.key;

    /**
     * The reason `sessionOnly` is on these routes.
     *
     * An API key is long-lived, pasted into scripts and CI config, and rarely
     * rotated. Platform-wide moderation is not something a leaked key should be
     * able to reach, so it requires an interactive session.
     */
    const response = await request(app).get('/api/v1/admin/stats').set('X-API-Key', rawKey);

    expect(response.status).toBe(401);
  });

  it('admits an admin', async () => {
    const admin = await createAdmin();

    const response = await request(app)
      .get('/api/v1/admin/stats')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const { data } = response.body as {
      data: { users: { total: number }; urls: { total: number }; clicks: { botShare: number } };
    };

    expect(data.users.total).toBeGreaterThan(0);
    // Must be a real number even with zero clicks — `0/0` is NaN, which would
    // fail the response schema and turn an empty dashboard into a 500.
    expect(Number.isNaN(data.clicks.botShare)).toBe(false);
  });
});

describe('banning a link', () => {
  it('stops the redirect immediately, not when the cache expires', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();
    const link = await createLink(owner, { originalUrl: 'https://example.com/abusive' });

    // Warm the cache the way real traffic would, so the invalidation has
    // something to invalidate.
    await request(app).get(`/${link.shortCode}`).expect(302);
    expect(await redis.get(redisKeys.url(link.shortCode))).not.toBeNull();

    await request(app)
      .post(`/api/v1/admin/urls/${link.id}/ban`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ reason: 'phishing report #1' })
      .expect(200);

    // The assertion the whole feature rests on: the very next request does not
    // redirect, rather than continuing to for up to an hour.
    const afterBan = await request(app).get(`/${link.shortCode}`);
    expect(afterBan.status).not.toBe(302);

    const row = await prisma.url.findUnique({ where: { id: link.id } });
    expect(row?.isActive).toBe(false);
  });

  it('is reversible and preserves the link and its history', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();
    const link = await createLink(owner, { originalUrl: 'https://example.com/mistaken-ban' });

    await request(app)
      .post(`/api/v1/admin/urls/${link.id}/ban`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ reason: 'reported' })
      .expect(200);

    await request(app)
      .post(`/api/v1/admin/urls/${link.id}/unban`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ reason: 'report was incorrect' })
      .expect(200);

    // Ban is a soft, reversible action — the row and its analytics survive, which
    // is what makes an appeal or a mistaken ban recoverable.
    await request(app).get(`/${link.shortCode}`).expect(302);
  });

  it('requires a reason', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();
    const link = await createLink(owner);

    // A disabled link with no stated reason is indistinguishable from one the
    // owner paused themselves.
    await request(app)
      .post(`/api/v1/admin/urls/${link.id}/ban`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({})
      .expect(400);
  });

  it('404s on a link that does not exist', async () => {
    const admin = await createAdmin();

    await request(app)
      .post('/api/v1/admin/urls/00000000-0000-7000-8000-000000000000/ban')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ reason: 'nope' })
      .expect(404);
  });
});

describe('platform-wide link listing', () => {
  it('sees links across every owner, including anonymous ones', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();

    await createLink(owner, { originalUrl: 'https://example.com/owned-by-someone' });
    await request(app)
      .post('/api/v1/urls')
      .send({ originalUrl: 'https://example.com/anonymous-link' })
      .expect(201);

    const response = await request(app)
      .get('/api/v1/admin/urls')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const { data } = response.body as {
      data: { originalUrl: string; owner: { email: string } | null }[];
    };

    const urls = data.map((row) => row.originalUrl);
    expect(urls).toContain('https://example.com/owned-by-someone');
    // The anonymous one is the point — it is invisible to every user dashboard,
    // and it is where most abuse actually lives.
    expect(urls).toContain('https://example.com/anonymous-link');

    const anonymous = data.find((r) => r.originalUrl === 'https://example.com/anonymous-link');
    expect(anonymous?.owner).toBeNull();
  });

  it('searches by destination, which is how an abuse report arrives', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();

    /**
     * Two different *hosts*, because searching by host is the real workflow: a
     * report names a domain, and the job is to find every link pointing at it.
     *
     * Both are IANA-reserved and resolvable. A made-up domain would be rejected
     * at creation by the SSRF validator, which resolves DNS before accepting a
     * destination — correct behaviour, and a reminder that fixtures here have to
     * be reachable names rather than plausible-looking strings.
     */
    await createLink(owner, { originalUrl: 'https://example.org/account/login' });
    await createLink(owner, { originalUrl: 'https://example.com/harmless' });

    const response = await request(app)
      .get('/api/v1/admin/urls')
      .query({ search: 'example.org' })
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const { data } = response.body as { data: { originalUrl: string }[] };
    expect(data).toHaveLength(1);
    expect(data[0]?.originalUrl).toBe('https://example.org/account/login');
  });

  it('never exposes a password hash', async () => {
    const admin = await createAdmin();
    const owner = await createTestUser();
    await createLink(owner, {
      originalUrl: 'https://example.com/protected',
      password: 'linkPassword123',
    });

    const response = await request(app)
      .get('/api/v1/admin/urls')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    // Moderation needs to know a link *is* protected, never what the password is.
    expect(JSON.stringify(response.body)).not.toContain('$argon2');
    const { data } = response.body as { data: { hasPassword: boolean; originalUrl: string }[] };
    const protectedLink = data.find((r) => r.originalUrl === 'https://example.com/protected');
    expect(protectedLink?.hasPassword).toBe(true);
  });
});
