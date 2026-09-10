/**
 * Express application assembly.
 *
 * Exports the app *without* calling `listen`, so integration tests can drive the
 * real application in-process through Supertest — no port binding, no teardown
 * races.
 *
 * ## Middleware order is behaviour, not style
 *
 * The sequence below is deliberate, and several orderings are load-bearing:
 *
 *   1. `trust proxy` — must precede anything reading `req.ip`, or per-IP rate
 *      limiting keys off the load balancer's address instead of the client's.
 *   2. `requestContext` — first middleware, so *every* subsequent log line and
 *      error response carries a request id, including failures in body parsing.
 *   3. helmet, then CORS — before the body parser, so an `OPTIONS` preflight is
 *      answered and ended without parsing a body it never had, and before any
 *      route, so a preflight is never rate-limited or asked to authenticate.
 *   4. body parser — before routes, which need `req.body`.
 *   5. operational endpoints — before the redirect catch-all, so `/health`
 *      cannot be shadowed by a short code.
 *   6. `/api/v1` — likewise before the catch-all.
 *   7. redirect `/:code` — LAST of the routes, because it matches any single
 *      path segment and would otherwise swallow everything above it.
 *   8. `notFoundHandler`, then `errorHandler` — terminal, in that order.
 */

import express, { type Express, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import swaggerUi from 'swagger-ui-express';
import { openApiDocument } from './docs/openapi.js';
import { env } from './config/env.js';
import { checkDatabaseConnection } from './db/prisma.js';
import { checkRedisConnection } from './redis/client.js';
import { requestContext } from './middleware/requestContext.js';
import { metricsMiddleware, metricsRegistry } from './common/metrics.js';
import { corsPolicy, docsSecurityHeaders, securityHeaders } from './middleware/security.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiRouter } from './routes/index.js';
import { redirectRoutes } from './modules/redirect/redirect.routes.js';

export function createApp(): Express {
  const app = express();

  // --- 1. Proxy awareness -------------------------------------------------
  // How many reverse proxies sit in front of us, so `req.ip` resolves to the
  // real client. Setting this too high lets a client spoof X-Forwarded-For and
  // defeat per-IP limits, which is why it is an explicit configured number
  // rather than a blanket `true`.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  // Don't advertise the framework; it is free reconnaissance for an attacker.
  app.disable('x-powered-by');

  // --- 2. Request correlation --------------------------------------------
  app.use(requestContext);

  // --- 3. Security headers and cross-origin policy ------------------------
  /**
   * After `requestContext` so a rejected preflight still carries a request id,
   * and before body parsing so a preflight is answered without reading a body it
   * does not have. See `middleware/security.ts` for what each header is for.
   */
  app.use(securityHeaders());

  /**
   * CORS runs ahead of every route, which is what makes an `OPTIONS` preflight
   * cheap: the `cors` middleware answers and ends it here, so a preflight never
   * reaches authentication or the rate limiter. Limiting preflights would be an
   * own goal — the browser sends them on the client's behalf, and a 429 on one
   * fails the real request that follows.
   */
  app.use(corsPolicy());

  /**
   * Timing starts here, before the body parser and every route.
   *
   * Measuring from further in would quietly exclude the work that most often
   * causes latency — a request held up by the rate limiter, or one rejected
   * during body parsing, still consumed real time. A metric that only covers
   * the happy path describes a system nobody is running.
   */
  app.use(metricsMiddleware);

  // --- 4. Body parsing ----------------------------------------------------
  // The size limit is a denial-of-service control. Our largest legitimate
  // request is a 100-item bulk create, comfortably under 100kb; anything larger
  // is abuse and is rejected before it can consume memory.
  app.use(express.json({ limit: '100kb' }));

  /**
   * Populates `req.cookies`, which the refresh-token flow reads.
   *
   * Unsigned on purpose. Cookie signing protects against *tampering*, which
   * buys nothing here: the refresh token's security comes from being 384 bits
   * of randomness verified against a hash in the database, so a forged value
   * simply fails lookup.
   */
  app.use(cookieParser());

  // --- 5. Operational endpoints ------------------------------------------

  /**
   * Liveness: "is this process alive?"
   *
   * Checks nothing external on purpose. Returning unhealthy because Postgres
   * blipped would make the orchestrator kill a perfectly good process, turning
   * a recoverable dependency outage into a restart loop.
   */
  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * Readiness: "can this process serve traffic right now?"
   *
   * This one *does* check dependencies — an instance that cannot reach Postgres
   * should leave the load-balancer rotation without being restarted. Returns 503
   * when degraded, because a load balancer keys off the status code, not the body.
   *
   * Express 5 forwards a rejected promise from an async handler to the error
   * middleware automatically, so no asyncHandler wrapper is needed.
   */
  app.get('/ready', async (_req: Request, res: Response) => {
    // Checked in parallel: they are independent, and a serial check would make
    // the probe as slow as the sum of its dependencies.
    const [database, cache] = await Promise.all([
      checkDatabaseConnection(),
      checkRedisConnection(),
    ]);

    const checks = { database, cache };
    const allHealthy = Object.values(checks).every(Boolean);

    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'ready' : 'degraded',
      checks,
    });
  });

  /**
   * Prometheus scrape endpoint.
   *
   * Sits with the other operational routes, ahead of the redirect catch-all, and
   * `metrics` is in `RESERVED_SHORT_CODES` so no alias can ever shadow it.
   *
   * Deliberately unauthenticated, like `/health` and `/ready`. A scraper is
   * infrastructure, not a user, and the usual arrangement is to keep this port
   * or path off the public internet at the ingress rather than to hand every
   * Prometheus instance a credential. Nothing here is sensitive on its own —
   * counts and latencies, no URLs, no identifiers — but it does disclose traffic
   * volume, so exposing it publicly is a choice to make deliberately.
   */
  app.get('/metrics', async (_req: Request, res: Response) => {
    res.set('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  });

  // --- 6. API -------------------------------------------------------------
  app.use('/api/v1', apiRouter);

  /**
   * Interactive API documentation.
   *
   * Registered before the redirect catch-all, and `/docs` is in
   * `RESERVED_SHORT_CODES`, so no alias can shadow it.
   *
   * The raw spec is served alongside the UI so it can be fed to a client
   * generator or a contract test — documentation that only a human can read is
   * half as useful.
   */
  app.get('/api/docs.json', (_req: Request, res: Response) => {
    res.json(openApiDocument);
  });
  app.use(
    '/api/docs',
    // Relaxes the baseline `default-src 'none'` for this path only — Swagger UI
    // is inline script and style, and renders blank without it.
    docsSecurityHeaders(),
    swaggerUi.serve,
    swaggerUi.setup(openApiDocument, {
      customSiteTitle: 'Shortly API',
      // Hides the "Swagger" branding bar; the page is our documentation.
      customCss: '.swagger-ui .topbar { display: none }',
    }),
  );

  // --- 7. Redirect catch-all ---------------------------------------------
  // MUST stay last among routes: `/:code` matches any single path segment.
  app.use('/', redirectRoutes);

  // --- 8. Terminal handlers ----------------------------------------------
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
