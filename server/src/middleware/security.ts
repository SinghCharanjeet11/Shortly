/**
 * Security headers and cross-origin policy.
 *
 * Two concerns live here because they answer the same question from opposite
 * sides: *what may this response do in a browser* (helmet) and *who may read it*
 * (CORS).
 *
 * ## Why an API needs a Content-Security-Policy at all
 *
 * A JSON body cannot execute script, so a CSP on `/api/v1` looks like theatre.
 * It is not, for two reasons. First, this process really does serve one HTML
 * document — Swagger UI at `/api/docs` — and that page loads scripts. Second,
 * `default-src 'none'` is the honest description of a JSON API: it declares that
 * nothing should ever be fetched, framed or embedded from these responses, so
 * the day an endpoint accidentally returns HTML the policy is already in place
 * rather than being written after the incident.
 *
 * ## Where the browser-facing policy actually lives
 *
 * In production nginx serves the SPA and proxies this API — see
 * `client/nginx.conf`. The headers protecting the *application* HTML are set
 * there, on the static locations, and deliberately NOT re-added on the proxied
 * ones: two sources emitting `X-Frame-Options` produce a duplicated header that
 * browsers treat inconsistently. One owner per response — nginx for the SPA,
 * helmet for everything the API returns.
 */

import cors, { type CorsOptions } from 'cors';
import helmet from 'helmet';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';

/**
 * Origins allowed to make credentialed cross-origin requests.
 *
 * Normalised through `URL.origin` rather than compared as raw strings: a
 * configured `https://app.example.com/` carries a trailing slash, an `Origin`
 * header never does, and that one character would silently reject every request
 * from the real frontend.
 *
 * `BASE_URL` is included because the Swagger "try it out" console issues
 * requests to the API from the API's own origin.
 */
const ALLOWED_ORIGINS = new Set([new URL(env.CLIENT_URL).origin, new URL(env.BASE_URL).origin]);

/**
 * Response headers a cross-origin browser client is permitted to READ.
 *
 * Without this list the browser hides them even on an allowed origin, and the
 * failure is invisible rather than loud: `X-RateLimit-Remaining` simply reads as
 * `null`, so a client that would have backed off on its own quota never sees it.
 * `Retry-After` and `X-Request-Id` matter for the same reason — a bug report is
 * worth far more with the request id the user could actually copy.
 */
const EXPOSED_HEADERS = [
  'X-Request-Id',
  'X-RateLimit-Limit',
  'X-RateLimit-Remaining',
  'X-RateLimit-Reset',
  'Retry-After',
  // The CSV export sets a filename here; without exposure the browser saves the
  // download under the endpoint's path instead.
  'Content-Disposition',
];

/**
 * Baseline headers for every API response.
 */
export function securityHeaders(): RequestHandler {
  return helmet({
    /**
     * `useDefaults: false` — helmet's default policy is written for an app that
     * serves HTML, and permits `style-src 'unsafe-inline'` among other things.
     * None of that applies to a JSON API, and inheriting it would grant
     * permissions this process never needs.
     */
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'none'"],
        // Paired with X-Frame-Options below: `frame-ancestors` is the modern
        // directive, X-Frame-Options the fallback older browsers still honour.
        'frame-ancestors': ["'none'"],
        'base-uri': ["'none'"],
        'form-action': ["'none'"],
      },
    },

    /**
     * Deliberately NOT helmet's default of `no-referrer`.
     *
     * This service's whole purpose is issuing 302s, and a redirect response's
     * Referrer-Policy governs the navigation it triggers. Under `no-referrer`
     * every destination would stop receiving a `Referer` — quietly breaking
     * affiliate links, destination-side analytics and referrer-gated content for
     * everyone who clicks a Shortly link. `strict-origin-when-cross-origin` is
     * the modern browser default: the destination learns which shortener sent
     * the visitor, never the full short URL, and nothing at all on a downgrade
     * from HTTPS to HTTP.
     */
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },

    /**
     * HSTS in production only. Browsers ignore the header over plain HTTP, so
     * setting it in development would be inert rather than harmful — but
     * `curl http://localhost/health` is in the deployment checklist, and a
     * policy that only ever applies to the real TLS origin should say so.
     */
    strictTransportSecurity:
      env.NODE_ENV === 'production'
        ? { maxAge: 31536000, includeSubDomains: true, preload: false }
        : false,

    /**
     * `cross-origin`, not helmet's `same-origin` default.
     *
     * The QR endpoint returns a PNG that a frontend embeds with `<img src>`. On
     * the split deployment this project plans for — API on a container host,
     * client on Vercel — a `same-origin` resource policy blocks that image, and
     * does it without producing a CORS error to explain why. Access to the
     * endpoint is still governed by authentication and the allowlist below;
     * CORP was never what protected it.
     */
    crossOriginResourcePolicy: { policy: 'cross-origin' },

    xFrameOptions: { action: 'deny' },
  });
}

/**
 * The relaxed policy for `/api/docs`, applied over the baseline.
 *
 * Swagger UI ships an inline `<style>` and an inline bootstrap `<script>`, so
 * under the baseline `default-src 'none'` the page renders blank.
 * `'unsafe-inline'` is acceptable *here specifically* and nowhere else: the page
 * renders our own generated OpenAPI document from a fixed vendor bundle, with no
 * user-controlled content anywhere in it, so there is no injection to defend
 * against.
 *
 * Mounted after the baseline, on the docs path only. Helmet writes the header
 * with `setHeader`, so this replaces the strict policy rather than appending to
 * it.
 */
export function docsSecurityHeaders(): RequestHandler {
  return helmet.contentSecurityPolicy({
    useDefaults: false,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'", "'unsafe-inline'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      // `data:` covers the icons Swagger UI inlines. The remote validator badge
      // is intentionally not allowed — it would post our spec URL to a third
      // party on every page view.
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'"],
      'frame-ancestors': ["'none'"],
      'base-uri': ["'self'"],
      'form-action': ["'self'"],
      'object-src': ["'none'"],
    },
  });
}

/**
 * Cross-origin request policy.
 *
 * `credentials: true` with an explicit allowlist, never `*` — the two are
 * mutually exclusive by spec, and the refresh flow depends on a cookie.
 */
export function corsPolicy(): RequestHandler {
  const options: CorsOptions = {
    origin(origin, callback) {
      /**
       * No `Origin` header at all: a same-origin request, a top-level
       * navigation (every short-link click arrives this way), curl, or a
       * server-to-server client holding an API key. CORS has no opinion on any
       * of those, and rejecting them would break the redirect path outright.
       */
      if (!origin) return callback(null, true);

      /**
       * A disallowed origin is refused by omitting the header, not by raising.
       * Passing an Error here surfaces as a 500 through the error handler,
       * which pollutes error metrics with routine browser behaviour and tells a
       * prober that their origin was specifically recognised and rejected. With
       * the header simply absent the browser blocks the read regardless, and
       * that block is the entire enforcement mechanism.
       */
      callback(null, ALLOWED_ORIGINS.has(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    // `X-API-Key` is listed because a browser will not send a custom header
    // cross-origin unless the preflight response names it.
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Request-Id'],
    exposedHeaders: EXPOSED_HEADERS,
    /**
     * Cache the preflight for 10 minutes. At the 5-second default a dashboard
     * doing a dozen XHRs pays a doubled round trip on nearly all of them; the
     * ceiling browsers actually honour is far higher, but a short cache keeps a
     * policy change from lingering in the field.
     */
    maxAge: 600,
  };

  return cors(options);
}
