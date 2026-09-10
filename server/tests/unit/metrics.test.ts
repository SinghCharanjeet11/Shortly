/**
 * Metrics — cardinality and exposition format.
 *
 * The rule these tests exist to protect: **`route` must never carry a raw path.**
 *
 * Labelling by `req.path` instead of the matched route pattern mints one time
 * series per distinct URL. On a URL shortener that is one series per short code
 * ever requested — millions of them — and the failure mode is not a broken test
 * but a Prometheus instance taken down by our own instrumentation, at the exact
 * moment we need it. It is also invisible in development, where a handful of
 * codes look perfectly fine.
 */

import express, { type Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  httpRequestDuration,
  metricsMiddleware,
  metricsRegistry,
  redirectCacheOutcome,
} from '../../src/common/metrics.js';

function buildApp(): Express {
  const app = express();
  app.use(metricsMiddleware);

  // Mirrors the real mount: a router at a prefix with a parameterised path, so
  // `baseUrl` + `route.path` composition is genuinely exercised.
  const api = express.Router();
  api.get('/urls/:id', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/v1', api);

  app.get('/:code', (_req, res) => {
    res.redirect(302, 'https://example.com');
  });

  return app;
}

beforeEach(() => {
  httpRequestDuration.reset();
  redirectCacheOutcome.reset();
});

describe('route label cardinality', () => {
  it('labels by the route pattern, never the concrete path', async () => {
    const app = buildApp();

    await request(app).get('/api/v1/urls/11111111-1111-1111-1111-111111111111');
    await request(app).get('/api/v1/urls/22222222-2222-2222-2222-222222222222');

    const metrics = await metricsRegistry.metrics();

    // One series for both requests — the ids must not appear anywhere.
    expect(metrics).toContain('route="/api/v1/urls/:id"');
    expect(metrics).not.toContain('11111111-1111-1111-1111-111111111111');
    expect(metrics).not.toContain('22222222-2222-2222-2222-222222222222');
  });

  it('collapses every short code onto a single redirect series', async () => {
    const app = buildApp();

    await request(app).get('/aB3xK9p');
    await request(app).get('/zZ9yX1q');

    const metrics = await metricsRegistry.metrics();

    // The whole point: a billion links produce one series, not a billion.
    expect(metrics).toContain('route="/:code"');
    expect(metrics).not.toContain('aB3xK9p');
    expect(metrics).not.toContain('zZ9yX1q');
  });

  it('buckets unmatched paths together rather than one series per 404', async () => {
    const app = buildApp();
    // A scanner walking paths is exactly how unbounded cardinality gets in.
    await request(app).post('/wp-admin/setup-config.php');
    await request(app).post('/.env');

    const metrics = await metricsRegistry.metrics();
    expect(metrics).toContain('route="unmatched"');
    expect(metrics).not.toContain('wp-admin');
  });

  it('records the status code, so error rates are derivable', async () => {
    const app = buildApp();
    await request(app).get('/api/v1/urls/abc');

    const metrics = await metricsRegistry.metrics();
    expect(metrics).toMatch(/status="200"/);
  });
});

describe('cache-outcome counter', () => {
  it('keeps a negative hit distinct from a real one', async () => {
    redirectCacheOutcome.inc({ outcome: 'hit' });
    redirectCacheOutcome.inc({ outcome: 'negative_hit' });
    redirectCacheOutcome.inc({ outcome: 'miss' });

    const metrics = await metricsRegistry.metrics();

    /**
     * A negative hit is a cached *absence*. Folding it into `hit` would flatter
     * the hit rate precisely when a scanner is hammering random codes — the one
     * situation where an honest number matters.
     */
    expect(metrics).toContain('outcome="hit"');
    expect(metrics).toContain('outcome="negative_hit"');
    expect(metrics).toContain('outcome="miss"');
  });
});

describe('exposition', () => {
  it('serves the Prometheus text format with the service label attached', async () => {
    const metrics = await metricsRegistry.metrics();

    expect(metricsRegistry.contentType).toContain('text/plain');
    expect(metrics).toContain('service="shortly-api"');
  });

  it('includes Node runtime metrics', async () => {
    const metrics = await metricsRegistry.metrics();

    /**
     * Event-loop lag earns its place: in an I/O-bound service a rising lag is
     * the signal that something synchronous reached the hot path, and it
     * explains latency that per-route timings alone make look impossible.
     */
    expect(metrics).toContain('nodejs_eventloop_lag_seconds');
    expect(metrics).toContain('process_resident_memory_bytes');
  });

  it('uses buckets fine enough to see the redirect target', async () => {
    const app = buildApp();
    await request(app).get('/aB3xK9p');

    const metrics = await metricsRegistry.metrics();

    // The p95 target is 50 ms. prom-client's defaults put only two buckets under
    // 100 ms, which cannot tell 20 ms from 80 ms — the exact distinction the
    // whole caching design is judged on.
    expect(metrics).toContain('le="0.025"');
    expect(metrics).toContain('le="0.05"');
  });
});
