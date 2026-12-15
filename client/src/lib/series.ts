/**
 * Zero-filling for click time series.
 *
 * The API returns only buckets that HAVE clicks: it groups by
 * `date_trunc(...)` without a `generate_series`, so a quiet day is absent
 * rather than zero. Drawn as-is, a line joins the points on either side of the
 * gap: five clicks on Monday and five on Friday plot as a flat line at five
 * across the whole week. Every chart goes through `fillSeries` first.
 *
 * Buckets are UTC, matching `date_trunc` on a UTC database session.
 */

import type { AnalyticsRange } from '@shortly/shared';

export interface SeriesPoint {
  timestamp: string;
  clicks: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const RANGE_MS: Record<Exclude<AnalyticsRange, 'all'>, number> = {
  '24h': DAY,
  '7d': 7 * DAY,
  '30d': 30 * DAY,
  '90d': 90 * DAY,
};

/** Hourly buckets for one day, daily beyond — the same rule as the server. */
export function bucketFor(range: AnalyticsRange): 'hour' | 'day' {
  return range === '24h' ? 'hour' : 'day';
}

function truncate(ms: number, bucket: 'hour' | 'day'): number {
  const size = bucket === 'hour' ? HOUR : DAY;
  return Math.floor(ms / size) * size;
}

/**
 * Returns one point per bucket from the start of the range to `now`, with the
 * API's counts where it had them and zero everywhere else.
 *
 * For `all`, the range starts at the earliest point the API returned; with no
 * points at all there is nothing to draw and the result is empty.
 */
export function fillSeries(
  points: readonly SeriesPoint[],
  range: AnalyticsRange,
  now: Date = new Date(),
): SeriesPoint[] {
  const bucket = bucketFor(range);
  const size = bucket === 'hour' ? HOUR : DAY;
  const end = truncate(now.getTime(), bucket);

  const counts = new Map<number, number>();
  for (const point of points) {
    const key = truncate(Date.parse(point.timestamp), bucket);
    counts.set(key, (counts.get(key) ?? 0) + point.clicks);
  }

  let start: number;
  if (range === 'all') {
    if (counts.size === 0) return [];
    start = Math.min(...counts.keys());
  } else {
    // A 7-day range is the 7 buckets ending with the current one.
    start = end - RANGE_MS[range] + size;
  }

  const filled: SeriesPoint[] = [];
  for (let t = start; t <= end; t += size) {
    filled.push({ timestamp: new Date(t).toISOString(), clicks: counts.get(t) ?? 0 });
  }
  return filled;
}
