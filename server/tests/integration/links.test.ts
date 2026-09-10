/**
 * Link management and the redirect path, against real Postgres and Redis.
 *
 * This is where the cross-user isolation guarantees are actually proven. A unit
 * test can assert that a service throws when ids do not match; only this can
 * prove that two real accounts with real rows cannot see each other's data.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { redis } from '../../src/redis/client.js';
import { redisKeys } from '../../src/redis/keys.js';
import { app, createLink, createTestUser } from './helpers.js';

describe('POST /api/v1/urls', () => {
  it('creates an anonymous link with no owner', async () => {
    const response = await request(app)
      .post('/api/v1/urls')
      .send({ originalUrl: 'https://example.com/anon' })
      .expect(201);

    const { shortCode } = (response.body as { data: { shortCode: string } }).data;
    const row = await prisma.url.findUnique({ where: { shortCode } });
    expect(row?.userId).toBeNull();
  });

  it('attaches the link to the caller when authenticated', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    const row = await prisma.url.findUnique({ where: { shortCode: link.shortCode } });
    expect(row?.userId).toBe(user.userId);
  });

  it('rejects an invalid token even though auth is optional here', async () => {
    // Presenting a *broken* credential is an error, distinct from presenting none.
    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', 'Bearer not-a-real-token')
      .send({ originalUrl: 'https://example.com' })
      .expect(401);
  });

  it('blocks SSRF targets end to end', async () => {
    for (const originalUrl of [
      'http://169.254.169.254/latest/meta-data/', // cloud metadata
      'http://127.0.0.1:8080/admin',
      'http://[::1]:3000',
      'http://192.168.1.1/',
      'http://localhost:3000',
    ]) {
      const response = await request(app).post('/api/v1/urls').send({ originalUrl }).expect(400);
      expect((response.body as { error: { code: string } }).error.code).toBe('BLOCKED_URL');
    }

    // Nothing was persisted by any of them.
    expect(await prisma.url.count()).toBe(0);
  });

  it('enforces alias uniqueness and the reserved list', async () => {
    const user = await createTestUser();
    await createLink(user, { customAlias: 'my-alias' });

    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/other', customAlias: 'my-alias' })
      .expect(409);

    // A reserved alias would shadow a real route — `/api` most obviously.
    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/x', customAlias: 'api' })
      .expect(409);
  });

  it('hashes a link password and never returns it', async () => {
    const user = await createTestUser();
    const response = await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/secret', password: 'LinkPass123' })
      .expect(201);

    expect((response.body as { data: { hasPassword: boolean } }).data.hasPassword).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain('LinkPass123');
    expect(JSON.stringify(response.body)).not.toContain('argon2');

    const row = await prisma.url.findFirst({ where: { userId: user.userId } });
    expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
  });
});

describe('ownership isolation', () => {
  it('hides another user’s link behind a 404, never a 403', async () => {
    const alice = await createTestUser();
    const victor = await createTestUser();
    const link = await createLink(alice);

    const auth = { Authorization: `Bearer ${victor.accessToken}` };

    /**
     * 404, not 403, on every verb.
     *
     * A 403 confirms the resource exists — "this is real, but not yours". 404
     * for both "no such link" and "not yours" means an unauthorised caller
     * learns nothing at all.
     */
    await request(app).get(`/api/v1/urls/${link.id}`).set(auth).expect(404);
    await request(app).patch(`/api/v1/urls/${link.id}`).set(auth).send({ title: 'x' }).expect(404);
    await request(app).delete(`/api/v1/urls/${link.id}`).set(auth).expect(404);
    await request(app).get(`/api/v1/urls/${link.id}/qr`).set(auth).expect(404);
    await request(app).get(`/api/v1/analytics/urls/${link.id}`).set(auth).expect(404);

    // And the owner is unaffected.
    await request(app)
      .get(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .expect(200);
  });

  it('lists only the caller’s own links', async () => {
    const alice = await createTestUser();
    const victor = await createTestUser();
    await createLink(alice);
    await createLink(alice);

    const response = await request(app)
      .get('/api/v1/urls')
      .set('Authorization', `Bearer ${victor.accessToken}`)
      .expect(200);

    expect((response.body as { data: unknown[] }).data).toHaveLength(0);
  });

  it('requires authentication for management routes', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    await request(app).get('/api/v1/urls').expect(401);
    await request(app).get(`/api/v1/urls/${link.id}`).expect(401);
    await request(app).delete(`/api/v1/urls/${link.id}`).expect(401);
  });
});

describe('GET /:code — the redirect path', () => {
  it('redirects with 302 and forbids caching', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { originalUrl: 'https://example.com/destination' });

    const response = await request(app).get(`/${link.shortCode}`).expect(302);

    expect(response.headers['location']).toBe('https://example.com/destination');
    /**
     * 302, never 301: a permanent redirect is cached by the browser forever,
     * which would stop analytics recording and make the link impossible to
     * revoke. The no-store header stops intermediary proxies doing the same.
     */
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it('distinguishes every terminal state', async () => {
    const user = await createTestUser();

    const disabled = await createLink(user);
    await prisma.url.update({ where: { id: disabled.id }, data: { isActive: false } });

    const expired = await createLink(user);
    await prisma.url.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const capped = await createLink(user, { maxClicks: 1 });
    await request(app).get(`/${capped.shortCode}`).expect(302); // consumes the only click

    const protectedLink = await createLink(user, { password: 'LinkPass123' });

    // 410 Gone, not 404: the link existed and is deliberately finished, which
    // tells the user they did not mistype and tells crawlers to stop retrying.
    await request(app).get(`/${disabled.shortCode}`).expect(410);
    await request(app).get(`/${expired.shortCode}`).expect(410);
    await request(app).get(`/${capped.shortCode}`).expect(410);
    await request(app).get(`/${protectedLink.shortCode}`).expect(401);
    await request(app).get('/nonexistent').expect(404);
  });

  it('holds the click cap exactly, even served from cache', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { maxClicks: 3 });

    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const response = await request(app).get(`/${link.shortCode}`);
      codes.push(response.status);
    }

    // Exactly three redirects, then gone — the atomic Redis check-and-increment
    // is what makes this exact rather than approximate.
    expect(codes).toEqual([302, 302, 302, 410, 410, 410]);
  });

  it('does not over-count rejected clicks', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { maxClicks: 2 });

    for (let i = 0; i < 5; i += 1) await request(app).get(`/${link.shortCode}`);

    /**
     * The counter must record *allowed* clicks only.
     *
     * Incrementing before the cap check would leave the Redis delta at 5 while
     * only 2 redirects happened — and the dashboard would then disagree with
     * the analytics page for the same link.
     */
    const pending = await redis.get(`shortly:v1:clicks:pending:${link.id}`);
    expect(Number(pending)).toBe(2);
  });
});

describe('cache invalidation', () => {
  it('caches a resolved link and clears it on update', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    await request(app).get(`/${link.shortCode}`).expect(302);
    expect(await redis.exists(redisKeys.url(link.shortCode))).toBe(1);

    await request(app)
      .patch(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ isActive: false })
      .expect(200);

    // The cache entry must go, or a disabled link keeps redirecting until its
    // TTL lapses — the worst bug caching can introduce.
    expect(await redis.exists(redisKeys.url(link.shortCode))).toBe(0);
    await request(app).get(`/${link.shortCode}`).expect(410);
  });

  it('clears the cache on delete', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    await request(app).get(`/${link.shortCode}`).expect(302);
    await request(app)
      .delete(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(204);

    expect(await redis.exists(redisKeys.url(link.shortCode))).toBe(0);
    await request(app).get(`/${link.shortCode}`).expect(404);
  });

  it('caches misses, and clears them when the alias is claimed', async () => {
    const user = await createTestUser();

    await request(app).get('/futurecode').expect(404);
    // Negative caching: a scanner walking random codes hits Redis, not Postgres.
    expect(await redis.exists(redisKeys.url('futurecode'))).toBe(1);

    await createLink(user, { customAlias: 'futurecode' });

    // The stale negative entry must be cleared, or the brand-new link would 404
    // until the entry expired.
    await request(app).get('/futurecode').expect(302);
  });

  it('soft-deletes, preserving click history', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    await request(app).get(`/${link.shortCode}`).expect(302);
    await prisma.click.create({ data: { urlId: link.id } });

    await request(app)
      .delete(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(204);

    // The row survives with deletedAt set, and the clicks with it — a hard
    // delete would cascade away exactly the data a user still wants.
    const row = await prisma.url.findUnique({ where: { id: link.id } });
    expect(row).not.toBeNull();
    expect(row?.deletedAt).not.toBeNull();
    expect(await prisma.click.count({ where: { urlId: link.id } })).toBe(1);
  });
});

describe('pagination and search', () => {
  it('paginates with correct metadata', async () => {
    const user = await createTestUser();
    for (let i = 0; i < 5; i += 1) {
      await createLink(user, { originalUrl: `https://example.com/page-${String(i)}` });
    }

    const response = await request(app)
      .get('/api/v1/urls?page=1&pageSize=2')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    const body = response.body as {
      data: unknown[];
      meta: { total: number; totalPages: number; hasNext: boolean; hasPrev: boolean };
    };

    expect(body.data).toHaveLength(2);
    expect(body.meta.total).toBe(5);
    expect(body.meta.totalPages).toBe(3);
    expect(body.meta.hasNext).toBe(true);
    expect(body.meta.hasPrev).toBe(false);
  });

  it('searches across code, title and destination', async () => {
    const user = await createTestUser();
    /**
     * Both hostnames must actually resolve.
     *
     * The SSRF validator fails closed on an NXDOMAIN, so a made-up subdomain
     * like `findme.example.com` is rejected with 400 before it is ever stored —
     * which is correct behaviour, and a reminder that fixtures have to be real.
     * The distinguishing text therefore lives in the path.
     */
    await createLink(user, { originalUrl: 'https://example.com/findme-unique', title: 'Findable' });
    await createLink(user, { originalUrl: 'https://example.org/other-thing', title: 'Other' });

    const byTitle = await request(app)
      .get('/api/v1/urls?search=Findable')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect((byTitle.body as { data: unknown[] }).data).toHaveLength(1);

    const byUrl = await request(app)
      .get('/api/v1/urls?search=findme-unique')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect((byUrl.body as { data: unknown[] }).data).toHaveLength(1);
  });
});
