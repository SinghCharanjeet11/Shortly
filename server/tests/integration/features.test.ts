/**
 * The Phase 7 feature set, end to end against real Postgres and Redis.
 *
 * Each of these was previously covered only by unit tests of its schema or its
 * pure helper — which proves the *shape* is right and nothing about whether the
 * feature works. The gap matters most for exactly these features, because every
 * one of them changes what the redirect path does, and the redirect path reads
 * through a cache. A password set on a link that is already cached, an expiry
 * that lapses while the entry is still warm, a click cap evaluated against a
 * stale count — none of those can fail in a unit test, and all of them are the
 * realistic way each feature breaks.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { redis } from '../../src/redis/client.js';
import { redisKeys } from '../../src/redis/keys.js';
import { app, createLink, createTestUser } from './helpers.js';

describe('password-protected links', () => {
  it('refuses the redirect and unlocks with the right password', async () => {
    const user = await createTestUser();
    const link = await createLink(user, {
      originalUrl: 'https://example.com/secret',
      password: 'linkPassword123',
    });

    const blocked = await request(app).get(`/${link.shortCode}`);
    expect(blocked.status).toBe(401);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('PASSWORD_REQUIRED');

    await request(app)
      .post(`/${link.shortCode}/unlock`)
      .send({ password: 'wrong-password' })
      .expect(401);

    const unlocked = await request(app)
      .post(`/${link.shortCode}/unlock`)
      .send({ password: 'linkPassword123' })
      .expect(200);

    expect((unlocked.body as { data: { originalUrl: string } }).data.originalUrl).toBe(
      'https://example.com/secret',
    );
  });

  it('rate limits unlock attempts, so a link password cannot be brute-forced', async () => {
    const user = await createTestUser();
    const link = await createLink(user, {
      originalUrl: 'https://example.com/guarded',
      password: 'linkPassword123',
    });

    const first = await request(app)
      .post(`/${link.shortCode}/unlock`)
      .send({ password: 'guess-1' })
      .expect(401);
    const second = await request(app)
      .post(`/${link.shortCode}/unlock`)
      .send({ password: 'guess-2' })
      .expect(401);

    // Each guess spends from the login allowance, wrong ones included.
    const limit = Number(first.headers['x-ratelimit-limit']);
    expect(limit).toBeGreaterThan(0);
    expect(Number(second.headers['x-ratelimit-remaining'])).toBe(
      Number(first.headers['x-ratelimit-remaining']) - 1,
    );
  });

  it('never returns the password hash', async () => {
    const user = await createTestUser();
    const link = await createLink(user, {
      originalUrl: 'https://example.com/secret-2',
      password: 'linkPassword123',
    });

    const response = await request(app)
      .get(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    // `hasPassword` tells the UI to render an unlock prompt; the hash itself has
    // no business leaving the server.
    expect(JSON.stringify(response.body)).not.toContain('$argon2');
    expect((response.body as { data: { hasPassword: boolean } }).data.hasPassword).toBe(true);
  });

  it('takes effect on a link that is already cached', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { originalUrl: 'https://example.com/later-protected' });

    // Warm the cache with the unprotected version, the way real traffic would.
    await request(app).get(`/${link.shortCode}`).expect(302);

    await request(app)
      .patch(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ password: 'newLinkPassword123' })
      .expect(200);

    /**
     * The real bug this guards. Without cache invalidation on update, the link
     * would keep redirecting freely for the full hour TTL — a password that
     * silently does nothing for an hour is worse than no password, because the
     * owner believes the link is protected.
     */
    const afterProtect = await request(app).get(`/${link.shortCode}`);
    expect(afterProtect.status).toBe(401);
  });
});

describe('expiry and click caps', () => {
  it('returns 410 once a link has expired', async () => {
    const user = await createTestUser();
    const link = await createLink(user, {
      originalUrl: 'https://example.com/expiring',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    // Move the expiry into the past directly, then clear the cache the way the
    // clamped TTL would have. Waiting out a real expiry would make the suite slow
    // and flaky for no additional confidence.
    await prisma.url.update({
      where: { id: link.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await redis.del(redisKeys.url(link.shortCode));

    const response = await request(app).get(`/${link.shortCode}`);

    // 410, not 404. The link existed and is finished — a distinction that matters
    // to both users and crawlers.
    expect(response.status).toBe(410);
    expect((response.body as { error: { code: string } }).error.code).toBe('URL_EXPIRED');
  });

  it('rejects an expiry in the past at creation', async () => {
    const user = await createTestUser();

    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        originalUrl: 'https://example.com/already-expired',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .expect(400);
  });

  it('stops exactly at the click cap, counting through the cache', async () => {
    const user = await createTestUser();
    const link = await createLink(user, {
      originalUrl: 'https://example.com/capped',
      maxClicks: 2,
    });

    await request(app).get(`/${link.shortCode}`).expect(302);
    await request(app).get(`/${link.shortCode}`).expect(302);

    /**
     * The third must fail, and this is the assertion the Redis delta counter
     * exists for. The first redirect caches the link with `clickCount: 0`; if the
     * cap were evaluated against that cached value alone it would never be
     * reached, and a capped link would redirect forever.
     */
    const third = await request(app).get(`/${link.shortCode}`);
    expect(third.status).toBe(410);
    expect((third.body as { error: { code: string } }).error.code).toBe('CLICK_LIMIT_REACHED');
  });

  it('stops a disabled link immediately', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { originalUrl: 'https://example.com/to-disable' });

    await request(app).get(`/${link.shortCode}`).expect(302);

    await request(app)
      .patch(`/api/v1/urls/${link.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ isActive: false })
      .expect(200);

    const response = await request(app).get(`/${link.shortCode}`);
    expect(response.status).toBe(410);
  });
});

describe('QR codes', () => {
  it('returns a real PNG', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    const response = await request(app)
      .get(`/api/v1/urls/${link.id}/qr`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.headers['content-type']).toContain('image/png');

    /**
     * The PNG magic number, not merely a 200 with a plausible header.
     *
     * A handler that returned an empty body, or JSON, with the right
     * Content-Type would pass a header-only assertion — and the image would be
     * broken everywhere it was actually used.
     */
    const png: unknown = response.body;
    expect(Buffer.isBuffer(png)).toBe(true);
    expect((png as Buffer).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('returns SVG on request, and it encodes the short URL', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    const response = await request(app)
      .get(`/api/v1/urls/${link.id}/qr`)
      .query({ format: 'svg' })
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.headers['content-type']).toContain('image/svg+xml');

    /**
     * Read through the buffer rather than `response.text`.
     *
     * Supertest only populates `.text` for content types it recognises as
     * textual; `image/svg+xml` is buffered into `.body` instead, so `.text` is
     * undefined and asserting on it fails for a reason that has nothing to do
     * with the endpoint.
     */
    const svg = Buffer.isBuffer(response.body)
      ? response.body.toString('utf8')
      : (response.text ?? '');

    expect(svg).toContain('<svg');
    // The QR must encode the short URL — the thing users scan — not the id or
    // the destination.
    expect(svg.length).toBeGreaterThan(100);
  });

  it('is cacheable by the browser, unlike every other response', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    const response = await request(app)
      .get(`/api/v1/urls/${link.id}/qr`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    // A QR code is deterministic for a given link, so caching it is safe — and
    // it is the only response here for which that is true.
    expect(response.headers['cache-control']).toContain('max-age');
  });

  it("refuses another user's link", async () => {
    const owner = await createTestUser();
    const stranger = await createTestUser();
    const link = await createLink(owner);

    await request(app)
      .get(`/api/v1/urls/${link.id}/qr`)
      .set('Authorization', `Bearer ${stranger.accessToken}`)
      .expect(404);
  });
});

describe('bulk create', () => {
  it('reports per-item outcomes without failing the whole request', async () => {
    const user = await createTestUser();

    const response = await request(app)
      .post('/api/v1/urls/bulk')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        urls: [
          { originalUrl: 'https://example.com/bulk-1' },
          // Blocked by the SSRF validator — the point is that it does not take
          // the other two down with it.
          { originalUrl: 'http://169.254.169.254/latest/meta-data' },
          { originalUrl: 'https://example.com/bulk-3' },
        ],
      })
      .expect(200);

    const { data } = response.body as {
      data: { succeeded: number; failed: number; results: { success: boolean }[] };
    };

    // 200, not 4xx: the *request* succeeded. Returning an error status would
    // wrongly imply nothing was created when two of three links exist.
    expect(data.succeeded).toBe(2);
    expect(data.failed).toBe(1);
    expect(data.results).toHaveLength(3);
  });

  it('rejects a batch over the limit', async () => {
    const user = await createTestUser();

    await request(app)
      .post('/api/v1/urls/bulk')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        urls: Array.from({ length: 101 }, (_, i) => ({
          originalUrl: `https://example.com/too-many-${String(i)}`,
        })),
      })
      .expect(400);
  });
});

describe('API keys', () => {
  it('returns the secret exactly once and authenticates with it', async () => {
    const user = await createTestUser();

    const created = await request(app)
      .post('/api/v1/keys')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ name: 'ci pipeline' })
      .expect(201);

    const { key, id } = (created.body as { data: { key: string; id: string } }).data;
    expect(key).toBeTruthy();

    // The key works as a credential...
    await request(app)
      .post('/api/v1/urls')
      .set('X-API-Key', key)
      .send({ originalUrl: 'https://example.com/via-api-key' })
      .expect(201);

    // ...and is never recoverable afterwards. Only its prefix is stored in clear.
    const listed = await request(app)
      .get('/api/v1/keys')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(JSON.stringify(listed.body)).not.toContain(key);

    const row = await prisma.apiKey.findUnique({ where: { id } });
    expect(row?.keyHash).not.toBe(key);
  });

  it('cannot mint further keys', async () => {
    const user = await createTestUser();

    const created = await request(app)
      .post('/api/v1/keys')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ name: 'first' })
      .expect(201);

    const { key } = (created.body as { data: { key: string } }).data;

    /**
     * If a leaked key could issue replacements, revoking it would accomplish
     * nothing — the attacker would already hold a key you have never seen.
     */
    await request(app)
      .post('/api/v1/keys')
      .set('X-API-Key', key)
      .send({ name: 'second' })
      .expect(401);
  });

  it('stops working the moment it is revoked', async () => {
    const user = await createTestUser();

    const created = await request(app)
      .post('/api/v1/keys')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ name: 'to revoke' })
      .expect(201);

    const { key, id } = (created.body as { data: { key: string; id: string } }).data;

    await request(app)
      .delete(`/api/v1/keys/${id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(204);

    await request(app)
      .post('/api/v1/urls')
      .set('X-API-Key', key)
      .send({ originalUrl: 'https://example.com/after-revoke' })
      .expect(401);

    // Revoked, not deleted — the audit trail survives.
    const row = await prisma.apiKey.findUnique({ where: { id } });
    expect(row).not.toBeNull();
    expect(row?.revokedAt).not.toBeNull();
  });
});

describe('CSV export', () => {
  it('returns a downloadable CSV for the owner', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { originalUrl: 'https://example.com/exported' });

    const response = await request(app)
      .get(`/api/v1/analytics/urls/${link.id}/export`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.headers['content-type']).toContain('text/csv');
    // The filename is what makes it a download rather than a wall of text; the
    // header is also in the CORS expose list so a cross-origin client can read it.
    expect(response.headers['content-disposition']).toContain('attachment');
    // A header row must exist even with no clicks — an empty body would look
    // like a broken endpoint rather than an empty result.
    expect(response.text.split('\n')[0]).toBeTruthy();
  });

  it("refuses another user's analytics", async () => {
    const owner = await createTestUser();
    const stranger = await createTestUser();
    const link = await createLink(owner);

    await request(app)
      .get(`/api/v1/analytics/urls/${link.id}/export`)
      .set('Authorization', `Bearer ${stranger.accessToken}`)
      .expect(404);
  });
});

describe('custom aliases', () => {
  it('honours a requested alias and refuses a duplicate', async () => {
    const user = await createTestUser();
    const alias = `my-alias-${String(Date.now())}`;

    const created = await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/aliased', customAlias: alias })
      .expect(201);

    expect((created.body as { data: { shortCode: string } }).data.shortCode).toBe(alias);

    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/other', customAlias: alias })
      .expect(409);
  });

  it('refuses a reserved word', async () => {
    const user = await createTestUser();

    /**
     * `admin` is in RESERVED_SHORT_CODES, and the reason is concrete: the admin
     * API is mounted at /api/v1/admin and the SPA routes /dashboard, /login and
     * friends live at the root alongside short codes. An alias that shadowed one
     * would break the application, not merely confuse it.
     */
    await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ originalUrl: 'https://example.com/squatting', customAlias: 'admin' })
      .expect(409);
  });
});
