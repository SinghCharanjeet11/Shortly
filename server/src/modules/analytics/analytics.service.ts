/**
 * Analytics business logic.
 */

import type {
  AnalyticsOverview,
  AnalyticsQuery,
  BreakdownItem,
  UrlAnalytics,
} from '@shortly/shared';
import { analyticsRepository, rangeToBucket, rangeToStartDate } from './analytics.repository.js';
import { urlRepository } from '../urls/url.repository.js';
import { UrlNotFoundError } from '../../common/errors.js';
import { prisma } from '../../db/prisma.js';

/**
 * Adds each row's share of the total.
 *
 * Computed server-side so every client renders the same number — two clients
 * rounding independently is how a pie chart ends up summing to 99.9%.
 *
 * The total is the sum of the returned rows, not the overall click count: these
 * breakdowns are top-N, so percentages describe the visible slice. Anything else
 * would show ten rows adding to 60% with no explanation.
 */
function withPercentages(rows: { label: string; count: number }[]): BreakdownItem[] {
  const total = rows.reduce((sum, row) => sum + row.count, 0);

  return rows.map((row) => ({
    label: row.label,
    count: row.count,
    percentage: total === 0 ? 0 : Math.round((row.count / total) * 1000) / 10,
  }));
}

export const analyticsService = {
  /**
   * Full analytics for one link.
   *
   * Ownership is checked first and reported as 404 — consistent with the link
   * management endpoints, and for the same reason: a 403 would confirm the link
   * exists to someone who has no business knowing.
   */
  getUrlAnalytics: async (
    urlId: string,
    userId: string,
    query: AnalyticsQuery,
  ): Promise<UrlAnalytics> => {
    const url = await urlRepository.findById(urlId);
    if (!url || url.userId !== userId) throw new UrlNotFoundError();

    const since = rangeToStartDate(query.range);
    const bucket = rangeToBucket(query.range);
    const { includeBots } = query;

    /**
     * Seven independent queries, issued in parallel.
     *
     * Run serially they would take the sum of their latencies; in parallel the
     * endpoint costs roughly the slowest one. They touch the same index
     * (`url_id, clicked_at DESC`), so the database handles them comfortably.
     */
    const [summary, timeSeries, countries, cities, referrers, devices, browsers] =
      await Promise.all([
        analyticsRepository.getSummary(urlId, since, includeBots),
        analyticsRepository.getTimeSeries(urlId, since, bucket, includeBots),
        analyticsRepository.getBreakdown(urlId, 'country', since, includeBots),
        analyticsRepository.getBreakdown(urlId, 'city', since, includeBots),
        analyticsRepository.getBreakdown(urlId, 'referrer', since, includeBots),
        analyticsRepository.getBreakdown(urlId, 'device_type', since, includeBots),
        analyticsRepository.getBreakdown(urlId, 'browser', since, includeBots),
      ]);

    return {
      urlId,
      shortCode: url.shortCode,
      range: query.range,
      totalClicks: summary.totalClicks,
      uniqueVisitors: summary.uniqueVisitors,
      botClicks: summary.botClicks,
      timeSeries,
      countries: withPercentages(countries),
      cities: withPercentages(cities),
      referrers: withPercentages(referrers),
      devices: withPercentages(devices),
      browsers: withPercentages(browsers),
    };
  },

  /** Account-wide dashboard figures. */
  getOverview: async (userId: string, query: AnalyticsQuery): Promise<AnalyticsOverview> => {
    const since = rangeToStartDate(query.range);
    const bucket = rangeToBucket(query.range);

    const [totalLinks, activeLinks, clicks, timeSeries, topLinks] = await Promise.all([
      prisma.url.count({ where: { userId, deletedAt: null } }),
      prisma.url.count({ where: { userId, deletedAt: null, isActive: true } }),
      analyticsRepository.getUserOverview(userId, since),
      analyticsRepository.getUserTimeSeries(userId, since, bucket),
      analyticsRepository.getTopLinks(userId, since),
    ]);

    return {
      totalLinks,
      activeLinks,
      totalClicks: clicks.totalClicks,
      clicksInRange: clicks.clicksInRange,
      timeSeries,
      topLinks,
    };
  },
};
