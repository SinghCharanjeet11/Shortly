/**
 * Prometheus metrics.
 *
 * "Production-ready" is a claim that has to be falsifiable, and this is the file
 * that makes it so: without numbers coming out of the process, every statement
 * about latency or cache effectiveness is a guess.
 *
 * ## What is measured, and why these three
 *
 * Metrics are not free — every label combination is a separate time series held
 * in memory and shipped on every scrape — so this file tracks the things that
 * would actually change a decision, and nothing else.
 *
 *   1. **HTTP duration by route** — the p95 the whole design is justified by.
 *   2. **Redirect cache outcome** — the hit rate is the single number that says
 *      whether the caching layer is earning its complexity. A rate that quietly
 *      drops to zero (a bad key, a TTL of 0) is invisible in logs and obvious here.
 *   3. **Click queue depth** — the worker's backlog. It is the early warning for
 *      analytics falling behind, and the reason the queue was split off the hot
 *      path in the first place.
 *
 * ## The label-cardinality trap
 *
 * `route` is the Express *route pattern* (`/api/v1/urls/:id`), never `req.path`.
 * Labelling by raw path would mint a new time series for every short code ever
 * requested — millions of them — which is the classic way to take Prometheus
 * down with your own instrumentation. See `routeLabel` below.
 */

import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { NextFunction, Request, Response } from 'express';
import { logger } from './logger.js';

/**
 * A dedicated registry rather than the global default.
 *
 * The global one is shared process-wide, so anything a dependency registers
 * lands in our scrape output too. An explicit registry keeps `/metrics` to
 * exactly what this file declares.
 */
export const metricsRegistry = new Registry();

metricsRegistry.setDefaultLabels({ service: 'shortly-api' });

/**
 * Node runtime metrics: event-loop lag, heap, GC pauses, handles.
 *
 * Event-loop lag is the one that matters most here. In an I/O-bound service a
 * rising lag is the signal that something synchronous crept onto the hot path,
 * and it explains latency that per-route timings alone make look impossible.
 */
collectDefaultMetrics({ register: metricsRegistry });

/** Request duration. Buckets are tuned to this service, not the library default. */
export const httpRequestDuration = new Histogram({
  name: 'shortly_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  /**
   * Dense below 100 ms, sparse above.
   *
   * The target is a p95 redirect under 50 ms, and prom-client's defaults put
   * only two buckets under 100 ms — not enough resolution to tell 20 ms from
   * 80 ms, which is exactly the distinction that matters. The long tail still
   * needs coverage, so the upper buckets stay coarse.
   */
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

/**
 * Redirect cache outcomes.
 *
 * `hit` / `miss` / `negative_hit` are kept distinct on purpose: a negative hit
 * is a cached *absence*, and lumping it in with real hits would flatter the hit
 * rate precisely when a scanner is hammering random codes.
 */
export const redirectCacheOutcome = new Counter({
  name: 'shortly_redirect_cache_outcome_total',
  help: 'Redirect lookups by cache outcome',
  labelNames: ['outcome'] as const,
  registers: [metricsRegistry],
});

/** Redirect results, so a spike in expired or disabled links is visible. */
export const redirectOutcome = new Counter({
  name: 'shortly_redirect_outcome_total',
  help: 'Redirect requests by result',
  labelNames: ['outcome'] as const,
  registers: [metricsRegistry],
});

/**
 * Click-queue depth, split by job state.
 *
 * A Gauge, not a Counter: depth moves in both directions. The value is filled in
 * by a collect callback registered in `queue/clickQueue.ts` — the module that
 * owns the queue — so this file never has to import BullMQ and the dependency
 * arrow stays pointing one way.
 *
 * The `state` label is what makes it actionable rather than decorative. A rising
 * `waiting` count means the worker is behind; a rising `failed` count means it is
 * running and rejecting work, which is a completely different incident with a
 * completely different fix.
 */
type QueueDepthProvider = () => Promise<Record<string, number>>;

/**
 * Filled in by `queue/clickQueue.ts` at import time.
 *
 * Injection rather than a direct import is what keeps the dependency pointing
 * one way. It also means the worker process — which imports this module for its
 * own metrics but has no producer queue — simply reports nothing here, instead
 * of constructing a second BullMQ client as a side effect of measuring.
 */
let queueDepthProvider: QueueDepthProvider | null = null;

export function setClickQueueDepthProvider(provider: QueueDepthProvider): void {
  queueDepthProvider = provider;
}

export const clickQueueDepth = new Gauge({
  name: 'shortly_click_queue_depth',
  help: 'Click events in the queue, by job state',
  labelNames: ['state'] as const,
  registers: [metricsRegistry],

  /**
   * Runs only when Prometheus actually scrapes.
   *
   * The alternative — a `setInterval` — would query Redis forever even when
   * nobody is watching, and would hold the event loop open during shutdown.
   *
   * The try/catch is the load-bearing part. This reads from Redis, and an
   * unhandled rejection inside `collect` fails the *entire* `/metrics` response,
   * so a Redis outage would take the endpoint dark at exactly the moment its
   * other series — event-loop lag, error rates, latency — are most needed. On
   * failure the queue series are omitted for that one scrape: a gap in a single
   * graph, rather than the loss of all of them.
   */
  async collect(): Promise<void> {
    if (!queueDepthProvider) return;

    try {
      const counts = await queueDepthProvider();
      for (const [state, count] of Object.entries(counts)) {
        this.set({ state }, count);
      }
    } catch (error: unknown) {
      // Debug, not warn: during an outage this fires on every scrape, and one
      // warning per scrape would bury the log line explaining the actual fault.
      logger.debug({ err: error }, 'could not read click queue depth for metrics');
    }
  },
});

/**
 * Extracts a low-cardinality route label.
 *
 * Express fills `req.route` only after matching, so this must run on response
 * finish, not on the way in. `baseUrl` carries the router mount prefix, which is
 * what turns `/:id` into the useful `/api/v1/urls/:id`.
 *
 * The `unmatched` fallback is deliberate: a 404 for a random path must not
 * create a series per path. Same reasoning for the redirect route — every short
 * code shares the single `/:code` label.
 */
function routeLabel(req: Request): string {
  /**
   * Narrowed by hand because Express 5 types `req.route` as `any`, which the
   * type-aware lint rules correctly refuse to let us dot into. The verbosity is
   * the point: an `any` here would silently accept whatever shape Express
   * changes to, and this label is the one guarding against unbounded
   * cardinality.
   */
  const route: unknown = req.route;
  const path: unknown =
    typeof route === 'object' && route !== null && 'path' in route ? route.path : undefined;

  if (typeof path !== 'string') return 'unmatched';
  return `${req.baseUrl}${path === '/' ? '' : path}` || '/';
}

/**
 * Times every request and records it on the way out.
 *
 * Mounted early so the measurement spans the whole middleware chain — a request
 * rejected by the rate limiter still took time, and excluding it would make the
 * numbers describe a system nobody is running.
 */
export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const endTimer = httpRequestDuration.startTimer({ method: req.method });

  /**
   * `finish` fires when the response is fully flushed. `close` is deliberately
   * not used as well: a client that disconnects early fires both, and the timer
   * would be observed twice, double-counting the request.
   */
  res.once('finish', () => {
    endTimer({ route: routeLabel(req), status: String(res.statusCode) });
  });

  next();
}
