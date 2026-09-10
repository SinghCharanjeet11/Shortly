/**
 * Security headers and CORS policy.
 *
 * These are worth testing precisely because nothing fails loudly when they
 * regress. Drop `exposedHeaders` and the dashboard still works — it just stops
 * being able to read its own rate-limit budget. Widen the CORS allowlist and
 * every test still passes. The assertions here are the only thing standing
 * between a one-word edit and a silently weaker deployment.
 *
 * Driven through a minimal Express app rather than the real `createApp()`: the
 * middleware under test has no database or Redis dependency, and mounting it
 * alone keeps a failure pointing at the header logic instead of at whatever else
 * the app happens to touch on the way.
 *
 * `CLIENT_URL` is `http://localhost:5173` and `BASE_URL` `http://localhost:4000`
 * here — see the `env` block in vitest.config.ts.
 */

import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { corsPolicy, docsSecurityHeaders, securityHeaders } from '../../src/middleware/security.js';

function buildApp(): Express {
  const app = express();
  app.use(securityHeaders());
  app.use(corsPolicy());
  app.get('/thing', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/docs-ish', docsSecurityHeaders(), (_req, res) => {
    res.send('<html lang="en"><body>docs</body></html>');
  });
  return app;
}

describe('baseline security headers', () => {
  it('declares a JSON API that may load nothing at all', async () => {
    const res = await request(buildApp()).get('/thing');
    const csp = res.headers['content-security-policy'];

    // `default-src 'none'` is the whole point: an API response has no legitimate
    // reason to fetch, frame or embed anything, so the policy says so outright
    // rather than inheriting helmet's HTML-shaped defaults.
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");

    // Helmet's defaults permit inline styles. Inheriting that on a JSON API
    // would grant a permission nothing here needs.
    expect(csp).not.toContain('unsafe-inline');
  });

  it('refuses to be framed, sniffed, or to advertise the framework', async () => {
    const res = await request(buildApp()).get('/thing');

    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('keeps a Referer on the redirect it exists to issue', async () => {
    const res = await request(buildApp()).get('/thing');

    /**
     * The regression this guards is subtle and expensive: helmet's default is
     * `no-referrer`, and a redirect response's Referrer-Policy governs the
     * navigation it triggers. Switching to the default would strip the Referer
     * from every destination a Shortly link points at — breaking affiliate
     * links and destination-side analytics platform-wide, with nothing in our
     * own logs to show for it.
     */
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  it('does not send HSTS outside production', async () => {
    // Browsers ignore the header over plain HTTP anyway; the point is that a
    // policy scoped to the real TLS origin is configured to say so.
    const res = await request(buildApp()).get('/thing');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('lets a cross-origin frontend embed a QR image', async () => {
    // helmet's `same-origin` default blocks a cross-origin <img src> pointing at
    // the QR endpoint, and does it without a CORS error to explain why.
    const res = await request(buildApp()).get('/thing');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });
});

describe('the docs exception', () => {
  it('relaxes inline script and style for Swagger UI only', async () => {
    const app = buildApp();

    const docs = await request(app).get('/docs-ish');
    const docsCsp = docs.headers['content-security-policy'];
    expect(docsCsp).toContain("script-src 'self' 'unsafe-inline'");
    expect(docsCsp).toContain("style-src 'self' 'unsafe-inline'");
    // Still not framable, still no plugins — the relaxation is scoped to what
    // the vendor bundle actually needs.
    expect(docsCsp).toContain("frame-ancestors 'none'");
    expect(docsCsp).toContain("object-src 'none'");

    // And the strict baseline is untouched everywhere else.
    const api = await request(app).get('/thing');
    expect(api.headers['content-security-policy']).toContain("default-src 'none'");
    expect(api.headers['content-security-policy']).not.toContain('unsafe-inline');
  });
});

describe('CORS allowlist', () => {
  it('admits the configured client origin with credentials', async () => {
    const res = await request(buildApp()).get('/thing').set('Origin', 'http://localhost:5173');

    // Echoed origin, never `*` — the two are mutually exclusive with
    // credentials, and the refresh flow depends on a cookie.
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('refuses an unknown origin by omission, not by erroring', async () => {
    const res = await request(buildApp()).get('/thing').set('Origin', 'https://evil.example');

    // No header at all is what makes the browser block the read. Raising here
    // would produce a 500 — polluting error metrics with routine browser
    // behaviour and confirming to a prober that the origin was recognised.
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.status).toBe(200);
  });

  it('allows requests with no Origin at all', async () => {
    /**
     * Every short-link click is a top-level navigation and carries no `Origin`.
     * So does curl, and so does a server-to-server client holding an API key.
     * Rejecting these would take the redirect path down — the one path that must
     * never break.
     */
    const res = await request(buildApp()).get('/thing');
    expect(res.status).toBe(200);
  });

  it('answers a preflight without touching a route', async () => {
    const res = await request(buildApp())
      .options('/thing')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'x-api-key');

    expect(res.status).toBe(204);
    // A browser will not send a custom header cross-origin unless the preflight
    // names it, so API-key auth from a browser depends on this line.
    expect(res.headers['access-control-allow-headers']).toContain('X-API-Key');
    expect(res.headers['access-control-max-age']).toBe('600');
  });

  it('exposes the headers a client is expected to act on', async () => {
    const res = await request(buildApp()).get('/thing').set('Origin', 'http://localhost:5173');
    const exposed = res.headers['access-control-expose-headers'] ?? '';

    // Unexposed, these read as `null` cross-origin with no error anywhere — a
    // client that would have backed off on its own quota simply never sees it.
    expect(exposed).toContain('X-RateLimit-Remaining');
    expect(exposed).toContain('Retry-After');
    expect(exposed).toContain('X-Request-Id');
    // Without this the CSV export saves under the endpoint path, not its filename.
    expect(exposed).toContain('Content-Disposition');
  });
});
