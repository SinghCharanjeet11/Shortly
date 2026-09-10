/**
 * Idempotency keys, against real Redis.
 *
 * These need the integration suite rather than unit tests, and not incidentally:
 * the entire guarantee rests on `SET NX` being atomic across concurrent callers.
 * A mocked Redis would assert that we *call* `set` with `NX`, which is precisely
 * the thing that was never in doubt. Only a real server proves that two
 * simultaneous retries produce one link.
 */

import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../../src/db/prisma.js';
import { app, createTestUser } from './helpers.js';

/** Unique per call, so cases cannot collide inside one truncation window. */
let keyCounter = 0;
function freshKey(): string {
  keyCounter += 1;
  return `idem-test-${String(keyCounter)}-${String(Date.now())}`;
}

describe('Idempotency-Key on POST /api/v1/urls', () => {
  it('returns the original response on a retry instead of creating a second link', async () => {
    const key = freshKey();
    const body = { originalUrl: 'https://example.com/idempotent-retry' };

    const first = await request(app).post('/api/v1/urls').set('Idempotency-Key', key).send(body);
    expect(first.status).toBe(201);

    const second = await request(app).post('/api/v1/urls').set('Idempotency-Key', key).send(body);

    // The same short code, not merely a successful second call. A new code here
    // would mean the caller now holds two links and believes they hold one.
    expect(second.status).toBe(201);
    expect((second.body as { data: { shortCode: string } }).data.shortCode).toBe(
      (first.body as { data: { shortCode: string } }).data.shortCode,
    );

    // Marked as a replay, so the mechanism is observable rather than magic.
    expect(second.headers['idempotent-replay']).toBe('true');

    const count = await prisma.url.count({
      where: { originalUrl: 'https://example.com/idempotent-retry' },
    });
    expect(count).toBe(1);
  });

  it('rejects the same key used with a different body', async () => {
    const key = freshKey();

    await request(app)
      .post('/api/v1/urls')
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'https://example.com/first-destination' })
      .expect(201);

    const reused = await request(app)
      .post('/api/v1/urls')
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'https://example.com/DIFFERENT-destination' });

    /**
     * 422, and this is the case that matters most.
     *
     * Replaying the stored response would hand back a link pointing at the first
     * destination while the caller believes they created the second — a silently
     * wrong link is far worse than an error.
     */
    expect(reused.status).toBe(422);
    expect((reused.body as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys to the caller, so one user cannot read another response', async () => {
    const key = freshKey();
    const alice = await createTestUser();
    const bob = await createTestUser();

    const aliceLink = await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${alice.accessToken}`)
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'https://example.com/alice-private' })
      .expect(201);

    const bobLink = await request(app)
      .post('/api/v1/urls')
      .set('Authorization', `Bearer ${bob.accessToken}`)
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'https://example.com/bob-own' })
      .expect(201);

    /**
     * The security property, not a convenience.
     *
     * The key is chosen by the client. Without the caller scope in the Redis
     * key, Bob presenting Alice's key — a guessed UUID — would be handed Alice's
     * stored response: an account-crossing leak triggered by a header.
     */
    const aliceCode = (aliceLink.body as { data: { shortCode: string } }).data.shortCode;
    const bobCode = (bobLink.body as { data: { shortCode: string } }).data.shortCode;
    expect(bobCode).not.toBe(aliceCode);
    expect(bobLink.headers['idempotent-replay']).toBeUndefined();

    const bobRow = await prisma.url.findUnique({ where: { shortCode: bobCode } });
    expect(bobRow?.originalUrl).toBe('https://example.com/bob-own');
    expect(bobRow?.userId).toBe(bob.userId);
  });

  it('does not persist a failed attempt, so a corrected retry succeeds', async () => {
    const key = freshKey();

    /**
     * A private-range destination is refused by the SSRF validator. The point is
     * what happens next: storing that 4xx would make the caller's mistake
     * permanent for 24 hours, so fixing the URL and retrying with the same key
     * would keep returning the original error forever.
     */
    const rejected = await request(app)
      .post('/api/v1/urls')
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'http://169.254.169.254/latest/meta-data' });
    expect(rejected.status).toBeGreaterThanOrEqual(400);

    const corrected = await request(app)
      .post('/api/v1/urls')
      .set('Idempotency-Key', key)
      .send({ originalUrl: 'https://example.com/corrected-after-failure' });

    expect(corrected.status).toBe(201);
    expect(corrected.headers['idempotent-replay']).toBeUndefined();
  });

  it('collapses concurrent retries of the same key into a single link', async () => {
    const key = freshKey();
    const body = { originalUrl: 'https://example.com/concurrent-retry' };

    /**
     * Fired together, which is the realistic shape of the bug: an impatient
     * client retrying while the first request is still in flight.
     *
     * Exactly one must do the work. The other is either told to retry (409) or
     * handed the stored response — both are correct; creating a second link is
     * not, and that is the assertion that matters.
     */
    const [a, b] = await Promise.all([
      request(app).post('/api/v1/urls').set('Idempotency-Key', key).send(body),
      request(app).post('/api/v1/urls').set('Idempotency-Key', key).send(body),
    ]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses[0]).toBe(201);
    expect([201, 409]).toContain(statuses[1]);

    const count = await prisma.url.count({
      where: { originalUrl: 'https://example.com/concurrent-retry' },
    });
    expect(count).toBe(1);
  });

  it('leaves requests without the header completely unaffected', async () => {
    const body = { originalUrl: 'https://example.com/no-key-header' };

    await request(app).post('/api/v1/urls').send(body).expect(201);
    await request(app).post('/api/v1/urls').send(body).expect(201);

    // Opt-in means opt-in: two identical requests with no key are two links,
    // exactly as before the middleware existed.
    const count = await prisma.url.count({
      where: { originalUrl: 'https://example.com/no-key-header' },
    });
    expect(count).toBe(2);
  });

  it('rejects a malformed key rather than silently ignoring it', async () => {
    // Silently ignoring a bad key would be the worst option: the client believes
    // it is protected against duplicates and is not.
    const response = await request(app)
      .post('/api/v1/urls')
      .set('Idempotency-Key', 'short')
      .send({ originalUrl: 'https://example.com/bad-key' });

    expect(response.status).toBe(400);
  });
});
