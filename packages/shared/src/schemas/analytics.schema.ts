/**
 * The analytics contract.
 *
 * Every response here is *aggregated*. No endpoint returns individual click
 * rows, and that is a privacy decision rather than a performance one: a raw
 * click log — timestamp plus coarse location plus device — is re-identifying
 * even without an IP address. Aggregates answer the questions a link owner
 * actually has ("where is my traffic from?") without exposing individuals.
 */

import { z } from 'zod';

/**
 * The window an analytics query covers.
 *
 * A bounded enum rather than free-form dates, deliberately: each value maps to a
 * query whose cost we can predict, so no caller can ask for five years of
 * per-hour buckets and stall the database.
 */
export const analyticsRangeSchema = z.enum(['24h', '7d', '30d', '90d', 'all']).default('7d');

export type AnalyticsRange = z.infer<typeof analyticsRangeSchema>;

export const analyticsQuerySchema = z.object({
  range: analyticsRangeSchema,
  /**
   * Include bot traffic. Excluded by default — a Slack link-preview fetch is not
   * a visitor, and counting it makes every number quietly wrong.
   */
  includeBots: z.stringbool().default(false),
});

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/** One point on the clicks-over-time chart. */
export const timeSeriesPointSchema = z.object({
  /** Bucket start, ISO-8601. Hourly for 24h, daily for everything longer. */
  timestamp: z.iso.datetime(),
  clicks: z.number().int().nonnegative(),
});

/** A `label → count` row, used by every breakdown (geo, device, referrer). */
export const breakdownItemSchema = z.object({
  label: z.string(),
  count: z.number().int().nonnegative(),
  /** Share of the total, 0–100, rounded to one decimal. Computed server-side so
   *  every client renders the same number. */
  percentage: z.number(),
});

export const urlAnalyticsSchema = z.object({
  urlId: z.uuid(),
  shortCode: z.string(),
  range: analyticsRangeSchema,

  totalClicks: z.number().int().nonnegative(),
  /**
   * Distinct visitors, approximated by counting distinct IP hashes.
   *
   * "Approximated" is the honest word: two people behind one NAT collapse into
   * one visitor, and one person on two networks counts twice. Exact figures
   * would need a tracking cookie, which is a trade we deliberately do not make.
   */
  uniqueVisitors: z.number().int().nonnegative(),
  botClicks: z.number().int().nonnegative(),

  timeSeries: z.array(timeSeriesPointSchema),
  countries: z.array(breakdownItemSchema),
  /**
   * Only populated behind an edge that sends a city header (see `utils/geo.ts`
   * on the server). Elsewhere every click lands in a single "Unknown" row.
   */
  cities: z.array(breakdownItemSchema),
  referrers: z.array(breakdownItemSchema),
  devices: z.array(breakdownItemSchema),
  browsers: z.array(breakdownItemSchema),
});

/** Account-wide totals for the dashboard header. */
export const analyticsOverviewSchema = z.object({
  totalLinks: z.number().int().nonnegative(),
  activeLinks: z.number().int().nonnegative(),
  totalClicks: z.number().int().nonnegative(),
  clicksInRange: z.number().int().nonnegative(),
  timeSeries: z.array(timeSeriesPointSchema),
  topLinks: z.array(
    z.object({
      urlId: z.uuid(),
      shortCode: z.string(),
      title: z.string().nullable(),
      clicks: z.number().int().nonnegative(),
    }),
  ),
});

export type TimeSeriesPoint = z.infer<typeof timeSeriesPointSchema>;
export type BreakdownItem = z.infer<typeof breakdownItemSchema>;
export type UrlAnalytics = z.infer<typeof urlAnalyticsSchema>;
export type AnalyticsOverview = z.infer<typeof analyticsOverviewSchema>;
