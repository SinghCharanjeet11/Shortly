/**
 * Analytics queries.
 *
 * These are the only raw-SQL queries in the codebase. Prisma's `groupBy` cannot
 * express date truncation (`date_trunc`), which every time-series chart needs,
 * and emulating it by pulling rows into Node and bucketing them there would move
 * potentially millions of rows across the wire to produce twenty numbers.
 *
 * Every query uses `$queryRaw`'s tagged-template form, so values are sent as
 * bound parameters and never interpolated into SQL text. `$queryRawUnsafe` is
 * not used anywhere.
 */

import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../db/prisma.js';
import type { AnalyticsRange } from '@shortly/shared';

/** Window start for a range, or null for 'all'. */
export function rangeToStartDate(range: AnalyticsRange): Date | null {
  const now = Date.now();
  const durations: Record<Exclude<AnalyticsRange, 'all'>, number> = {
    '24h': 86_400_000,
    '7d': 604_800_000,
    '30d': 2_592_000_000,
    '90d': 7_776_000_000,
  };

  return range === 'all' ? null : new Date(now - durations[range]);
}

/**
 * Bucket size for the time series.
 *
 * Hourly for a single day, daily beyond that. A 90-day range bucketed hourly
 * would return 2160 points — more than any chart can render legibly, and a
 * needlessly expensive query.
 */
export function rangeToBucket(range: AnalyticsRange): 'hour' | 'day' {
  return range === '24h' ? 'hour' : 'day';
}

interface CountRow {
  label: string | null;
  count: bigint;
}

interface TimeSeriesRow {
  bucket: Date;
  count: bigint;
}

/**
 * Postgres returns `count(*)` as bigint, which Prisma surfaces as a JS BigInt.
 * `JSON.stringify` throws on BigInt, so every count is narrowed to a number
 * before it can reach a response. These are click counts — nowhere near 2^53.
 */
function toNumber(value: bigint): number {
  return Number(value);
}

export const analyticsRepository = {
  /**
   * Headline totals for one link.
   *
   * The bot filter is applied per-aggregate (`FILTER (WHERE ...)`) rather than in
   * the `WHERE` clause, and that distinction is the whole point.
   *
   * Filtering in `WHERE` removes bot rows from the query entirely — so
   * `bot_clicks` counted zero exactly when bots were being excluded, and the UI's
   * "Bot clicks (excluded)" always read 0 no matter how much crawler traffic a
   * link had. The number is only meaningful if it is counted over the unfiltered
   * set while the headline figures are counted over the filtered one.
   */
  async getSummary(
    urlId: string,
    since: Date | null,
    includeBots: boolean,
  ): Promise<{ totalClicks: number; uniqueVisitors: number; botClicks: number }> {
    const rows = await prisma.$queryRaw<
      { total_clicks: bigint; unique_visitors: bigint; bot_clicks: bigint }[]
    >`
      SELECT
        count(*) FILTER (WHERE ${includeBots} OR NOT is_bot)                AS total_clicks,
        count(DISTINCT ip_hash) FILTER (WHERE ${includeBots} OR NOT is_bot) AS unique_visitors,
        count(*) FILTER (WHERE is_bot)                                      AS bot_clicks
      FROM clicks
      WHERE url_id = ${urlId}
        AND (${since}::timestamptz IS NULL OR clicked_at >= ${since}::timestamptz)
    `;

    const row = rows[0];
    if (!row) return { totalClicks: 0, uniqueVisitors: 0, botClicks: 0 };

    return {
      totalClicks: toNumber(row.total_clicks),
      uniqueVisitors: toNumber(row.unique_visitors),
      botClicks: toNumber(row.bot_clicks),
    };
  },

  /**
   * Clicks over time, bucketed.
   *
   * `date_trunc` is why this is raw SQL — it is the whole reason the query
   * cannot be expressed through Prisma's query builder.
   */
  async getTimeSeries(
    urlId: string,
    since: Date | null,
    bucket: 'hour' | 'day',
    includeBots: boolean,
  ): Promise<{ timestamp: string; clicks: number }[]> {
    // `bucket` is not user input — it is derived from a validated enum by
    // `rangeToBucket` — but it is still passed through `Prisma.sql` rather than
    // string-concatenated, so the query has no interpolation path at all.
    const truncUnit = bucket === 'hour' ? Prisma.sql`'hour'` : Prisma.sql`'day'`;

    const rows = await prisma.$queryRaw<TimeSeriesRow[]>`
      SELECT date_trunc(${truncUnit}, clicked_at) AS bucket, count(*) AS count
      FROM clicks
      WHERE url_id = ${urlId}
        AND (${since}::timestamptz IS NULL OR clicked_at >= ${since}::timestamptz)
        AND (${includeBots} OR NOT is_bot)
      GROUP BY bucket
      ORDER BY bucket ASC
    `;

    return rows.map((row) => ({
      timestamp: row.bucket.toISOString(),
      clicks: toNumber(row.count),
    }));
  },

  /**
   * Top values of one column.
   *
   * `column` is a union of literals, never a caller-supplied string, and each
   * branch maps to a fixed `Prisma.sql` fragment. An identifier cannot be a bound
   * parameter in SQL, so this explicit allowlist is what keeps the query safe.
   */
  async getBreakdown(
    urlId: string,
    column: 'country' | 'city' | 'referrer' | 'device_type' | 'browser',
    since: Date | null,
    includeBots: boolean,
    limit = 10,
  ): Promise<{ label: string; count: number }[]> {
    const columnSql = {
      country: Prisma.sql`country`,
      city: Prisma.sql`city`,
      referrer: Prisma.sql`referrer`,
      device_type: Prisma.sql`device_type`,
      browser: Prisma.sql`browser`,
    }[column];

    const rows = await prisma.$queryRaw<CountRow[]>`
      SELECT ${columnSql} AS label, count(*) AS count
      FROM clicks
      WHERE url_id = ${urlId}
        AND (${since}::timestamptz IS NULL OR clicked_at >= ${since}::timestamptz)
        AND (${includeBots} OR NOT is_bot)
      GROUP BY label
      ORDER BY count DESC
      LIMIT ${limit}
    `;

    return rows.map((row) => ({
      // A null label is real data — an unknown country, or a direct visit with
      // no referrer. Labelled rather than dropped, so the totals still add up.
      label: row.label ?? 'Unknown',
      count: toNumber(row.count),
    }));
  },

  /** Account-wide click totals across all of a user's links. */
  async getUserOverview(
    userId: string,
    since: Date | null,
  ): Promise<{ totalClicks: number; clicksInRange: number }> {
    const rows = await prisma.$queryRaw<{ total_clicks: bigint; in_range: bigint }[]>`
      SELECT
        count(*)                                                                  AS total_clicks,
        count(*) FILTER (
          WHERE ${since}::timestamptz IS NULL OR c.clicked_at >= ${since}::timestamptz
        )                                                                         AS in_range
      FROM clicks c
      JOIN urls u ON u.id = c.url_id
      WHERE u.user_id = ${userId}
        AND u.deleted_at IS NULL
        AND NOT c.is_bot
    `;

    const row = rows[0];
    if (!row) return { totalClicks: 0, clicksInRange: 0 };

    return { totalClicks: toNumber(row.total_clicks), clicksInRange: toNumber(row.in_range) };
  },

  /** The user's busiest links in the window. */
  async getTopLinks(
    userId: string,
    since: Date | null,
    limit = 5,
  ): Promise<{ urlId: string; shortCode: string; title: string | null; clicks: number }[]> {
    const rows = await prisma.$queryRaw<
      { url_id: string; short_code: string; title: string | null; clicks: bigint }[]
    >`
      SELECT u.id AS url_id, u.short_code, u.title, count(c.id) AS clicks
      FROM urls u
      LEFT JOIN clicks c
        ON c.url_id = u.id
       AND NOT c.is_bot
       AND (${since}::timestamptz IS NULL OR c.clicked_at >= ${since}::timestamptz)
      WHERE u.user_id = ${userId}
        AND u.deleted_at IS NULL
      GROUP BY u.id, u.short_code, u.title
      ORDER BY clicks DESC, u.created_at DESC
      LIMIT ${limit}
    `;

    return rows.map((row) => ({
      urlId: row.url_id,
      shortCode: row.short_code,
      title: row.title,
      clicks: toNumber(row.clicks),
    }));
  },

  /** Time series across every link a user owns. */
  async getUserTimeSeries(
    userId: string,
    since: Date | null,
    bucket: 'hour' | 'day',
  ): Promise<{ timestamp: string; clicks: number }[]> {
    const truncUnit = bucket === 'hour' ? Prisma.sql`'hour'` : Prisma.sql`'day'`;

    const rows = await prisma.$queryRaw<TimeSeriesRow[]>`
      SELECT date_trunc(${truncUnit}, c.clicked_at) AS bucket, count(*) AS count
      FROM clicks c
      JOIN urls u ON u.id = c.url_id
      WHERE u.user_id = ${userId}
        AND u.deleted_at IS NULL
        AND NOT c.is_bot
        AND (${since}::timestamptz IS NULL OR c.clicked_at >= ${since}::timestamptz)
      GROUP BY bucket
      ORDER BY bucket ASC
    `;

    return rows.map((row) => ({
      timestamp: row.bucket.toISOString(),
      clicks: toNumber(row.count),
    }));
  },
};
