/**
 * The parts of a link's life that had no end-to-end test: editing it after
 * creation, the unlock endpoint's guards, what a *browser* sees when a link
 * cannot redirect, the dashboard overview, and the link-preview job.
 *
 * Merged coverage showed every one of these as unexercised. Each is a path a
 * real user hits, and several (an alias change, a password removed) change what
 * the cached redirect does — the class of bug only a real Redis can show.
 */

import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { app, createLink, createTestUser, type TestUser } from './helpers.js';

vi.mock('../../src/utils/safeFetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SafeFetchModule>();
  return { ...actual, fetchHtml: vi.fn() };
});

import type * as SafeFetchModule from '../../src/utils/safeFetch.js';
import { fetchHtml, UnsafeDestinationError } from '../../src/utils/safeFetch.js';
import { previewService } from '../../src/modules/urls/preview.service.js';

const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

function patch(user: TestUser, id: string, body: Record<string, unknown>) {
  return request(app)
    .patch(`/api/v1/urls/${id}`)
    .set('Authorization', `Bearer ${user.accessToken}`)
    .send(body);
}

describe('editing a link', () => {
  it('updates title, click limit and expiry, and clears them with null', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

    const set = await patch(user, link.id, { title: 'Docs', maxClicks: 5, expiresAt }).expect(200);
    expect(set.body).toMatchObject({ data: { title: 'Docs', maxClicks: 5, expiresAt } });

    const cleared = await patch(user, link.id, { title: null, maxClicks: null, expiresAt: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ data: { title: null, maxClicks: null, expiresAt: null } });
  });

  it('moves a link to a new alias, retiring the old one even when cached', async () => {
    const user = await createTestUser();
    const link = await createLink(user);

    // Warm the cache on the old code first.
    await request(app).get(`/${link.shortCode}`).expect(302);

    await patch(user, link.id, { customAlias: 'moved-here' }).expect(200);

    await request(app).get(`/${link.shortCode}`).expect(404);
    await request(app).get('/moved-here').expect(302);
  });

  it('treats re-submitting the current alias as a no-op, not a conflict', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { customAlias: 'mine-already' });

    await patch(user, link.id, { customAlias: 'mine-already', title: 'x' }).expect(200);
  });

  it('refuses an alias that is taken or reserved', async () => {
    const user = await createTestUser();
    await createLink(user, { customAlias: 'taken-one' });
    const link = await createLink(user);

    await patch(user, link.id, { customAlias: 'taken-one' }).expect(409);
    await patch(user, link.id, { customAlias: 'admin' }).expect(409);
  });

  it('adds and removes password protection, through the cache', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    await request(app).get(`/${link.shortCode}`).expect(302);

    await patch(user, link.id, { password: 'NewSecret123' }).expect(200);
    await request(app).get(`/${link.shortCode}`).expect(401);

    await patch(user, link.id, { password: null }).expect(200);
    await request(app).get(`/${link.shortCode}`).expect(302);
  });

  it('rejects an empty update', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    await patch(user, link.id, {}).expect(400);
  });
});

describe('POST /:code/unlock guards', () => {
  it('answers 404 for an unknown code and for a link with no password', async () => {
    const user = await createTestUser();
    const open = await createLink(user);

    await request(app).post('/nope-nothing/unlock').send({ password: 'whatever1' }).expect(404);
    // Not "no password needed": that answer would let anyone enumerate which
    // links are protected.
    await request(app)
      .post(`/${open.shortCode}/unlock`)
      .send({ password: 'whatever1' })
      .expect(404);
  });

  it('reports a finished link before considering the password', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { password: 'LinkSecret123' });

    await patch(user, link.id, { isActive: false }).expect(200);
    await request(app)
      .post(`/${link.shortCode}/unlock`)
      .send({ password: 'LinkSecret123' })
      .expect(410);
  });

  it('refuses an expired link and one past its click limit', async () => {
    const user = await createTestUser();
    const expired = await createLink(user, { password: 'LinkSecret123' });
    await prisma.url.update({ where: { id: expired.id }, data: { expiresAt: new Date(1000) } });

    const capped = await createLink(user, { password: 'LinkSecret123', maxClicks: 1 });
    await prisma.url.update({ where: { id: capped.id }, data: { clickCount: 1 } });

    for (const code of [expired.shortCode, capped.shortCode]) {
      await request(app).post(`/${code}/unlock`).send({ password: 'LinkSecret123' }).expect(410);
    }
  });
});

describe('a browser opening a link that cannot redirect', () => {
  it('is sent to the unlock page for a protected link', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { password: 'LinkSecret123' });

    const response = await request(app)
      .get(`/${link.shortCode}`)
      .set('Accept', BROWSER_ACCEPT)
      .expect(302);

    expect(response.headers['location']).toBe(`http://localhost:5173/unlock/${link.shortCode}`);
  });

  it('gets a readable page with the real status for a missing or disabled link', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    await patch(user, link.id, { isActive: false }).expect(200);

    const missing = await request(app).get('/no-such-link').set('Accept', BROWSER_ACCEPT);
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toMatch(/text\/html/);
    expect(missing.text).toContain('Link not found');

    const disabled = await request(app).get(`/${link.shortCode}`).set('Accept', BROWSER_ACCEPT);
    expect(disabled.status).toBe(410);
    expect(disabled.text).toContain('Link disabled');
  });

  it('leaves API clients on the JSON contract', async () => {
    const user = await createTestUser();
    const link = await createLink(user, { password: 'LinkSecret123' });

    const response = await request(app).get(`/${link.shortCode}`).set('Accept', '*/*').expect(401);
    expect((response.body as { error: { code: string } }).error.code).toBe('PASSWORD_REQUIRED');
  });
});

describe('GET /api/v1/analytics/overview', () => {
  it("summarises only the caller's live links", async () => {
    const user = await createTestUser();
    const other = await createTestUser();
    const active = await createLink(user);
    const disabled = await createLink(user);
    const deleted = await createLink(user);
    await createLink(other);

    await patch(user, disabled.id, { isActive: false }).expect(200);
    await request(app)
      .delete(`/api/v1/urls/${deleted.id}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(204);

    await prisma.click.createMany({
      data: [
        { urlId: active.id, clickedAt: new Date() },
        { urlId: active.id, clickedAt: new Date() },
        { urlId: active.id, clickedAt: new Date(), isBot: true },
      ],
    });

    const response = await request(app)
      .get('/api/v1/analytics/overview?range=30d')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(response.body).toMatchObject({
      data: { totalLinks: 2, activeLinks: 1, totalClicks: 2, clicksInRange: 2 },
    });
    const { topLinks } = (response.body as { data: { topLinks: { urlId: string }[] } }).data;
    expect(topLinks[0]?.urlId).toBe(active.id);
  });
});

describe('link previews', () => {
  const mockedFetch = vi.mocked(fetchHtml);

  it('fills an empty title from the page', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    mockedFetch.mockResolvedValueOnce({
      url: 'https://example.com/test',
      html: '<head><meta property="og:title" content="Example page"></head>',
    });

    expect(await previewService.fill(link.id)).toBe('updated');
    expect((await prisma.url.findUnique({ where: { id: link.id } }))?.title).toBe('Example page');
  });

  it('never overwrites a title, including one the owner set while the fetch ran', async () => {
    const user = await createTestUser();
    const titled = await createLink(user, { title: 'Mine' });
    expect(await previewService.fill(titled.id)).toBe('skipped');

    const racing = await createLink(user);
    mockedFetch.mockImplementationOnce(async () => {
      // The owner types a title while the page is still downloading.
      await prisma.url.update({ where: { id: racing.id }, data: { title: 'Typed by owner' } });
      return { url: 'https://example.com/test', html: '<title>Fetched</title>' };
    });

    expect(await previewService.fill(racing.id)).toBe('skipped');
    expect((await prisma.url.findUnique({ where: { id: racing.id } }))?.title).toBe(
      'Typed by owner',
    );
  });

  it('skips deleted links and reports pages without a title', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    mockedFetch.mockResolvedValueOnce({ url: 'https://example.com/test', html: '<p>no head</p>' });
    expect(await previewService.fill(link.id)).toBe('unavailable');

    mockedFetch.mockResolvedValueOnce(null);
    expect(await previewService.fill(link.id)).toBe('unavailable');

    await prisma.url.update({ where: { id: link.id }, data: { deletedAt: new Date() } });
    expect(await previewService.fill(link.id)).toBe('skipped');
    expect(await previewService.fill('00000000-0000-7000-8000-000000000000')).toBe('skipped');
  });

  it('refuses, without retrying, a destination that turned private', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    mockedFetch.mockRejectedValueOnce(new UnsafeDestinationError('example.com', '127.0.0.1'));

    expect(await previewService.fill(link.id)).toBe('refused');
  });

  it('rethrows ordinary network failures so the job is retried', async () => {
    const user = await createTestUser();
    const link = await createLink(user);
    mockedFetch.mockRejectedValueOnce(new Error('ECONNRESET'));

    await expect(previewService.fill(link.id)).rejects.toThrow('ECONNRESET');
  });
});
