/**
 * HTTP adapter for analytics.
 */

import type { Request, Response } from 'express';
import type { AnalyticsQuery } from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendSuccess } from '../../common/apiResponse.js';
import { UnauthenticatedError } from '../../common/errors.js';
import { analyticsService } from './analytics.service.js';
import type { UrlAnalytics } from '@shortly/shared';

/**
 * Escapes one CSV field.
 *
 * Fields are quoted whenever they contain a comma, quote or newline, with inner
 * quotes doubled per RFC 4180. Skipping this is how a referrer containing a
 * comma silently shifts every following column in a spreadsheet.
 */
function csvField(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvRow(...fields: (string | number)[]): string {
  return fields.map(csvField).join(',');
}

/**
 * Renders analytics as a multi-section CSV.
 *
 * Sections are separated by blank lines and each carries its own header, which
 * is what spreadsheet software expects when several tables share one file.
 */
function toCsv(a: UrlAnalytics): string {
  const lines: string[] = [];

  lines.push(csvRow('Metric', 'Value'));
  lines.push(csvRow('Short code', a.shortCode));
  lines.push(csvRow('Range', a.range));
  lines.push(csvRow('Total clicks', a.totalClicks));
  lines.push(csvRow('Unique visitors', a.uniqueVisitors));
  lines.push(csvRow('Bot clicks', a.botClicks));

  lines.push('', csvRow('Timestamp', 'Clicks'));
  for (const point of a.timeSeries) lines.push(csvRow(point.timestamp, point.clicks));

  for (const [title, rows] of [
    ['Country', a.countries],
    ['City', a.cities],
    ['Referrer', a.referrers],
    ['Device', a.devices],
    ['Browser', a.browsers],
  ] as const) {
    lines.push('', csvRow(title, 'Clicks', 'Percentage'));
    for (const row of rows) lines.push(csvRow(row.label, row.count, `${String(row.percentage)}%`));
  }

  // CRLF line endings, per RFC 4180 — Excel is the reason this matters.
  return lines.join('\r\n');
}

/** `authenticate()` guarantees this; the throw fails closed if it is missing. */
function requireUserId(req: Request): string {
  if (!req.user) throw new UnauthenticatedError();
  return req.user.id;
}

function requireIdParam(req: Request): string {
  const raw: unknown = req.params['id'];
  if (typeof raw !== 'string') throw new UnauthenticatedError();
  return raw;
}

export const analyticsController = {
  /** GET /api/v1/analytics/overview */
  overview: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<AnalyticsQuery>(req, 'query');
    sendSuccess(res, await analyticsService.getOverview(requireUserId(req), query));
  },

  /** GET /api/v1/analytics/urls/:id */
  urlAnalytics: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<AnalyticsQuery>(req, 'query');
    sendSuccess(
      res,
      await analyticsService.getUrlAnalytics(requireIdParam(req), requireUserId(req), query),
    );
  },

  /**
   * GET /api/v1/analytics/urls/:id/export — CSV.
   *
   * Exports the **aggregates**, not the raw click log, which keeps this
   * consistent with every other analytics endpoint. A per-click export —
   * timestamp, country, device, one row per visitor — is re-identifying even
   * without an IP address, and would quietly undo the privacy posture the rest
   * of the pipeline maintains.
   */
  exportCsv: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<AnalyticsQuery>(req, 'query');
    const analytics = await analyticsService.getUrlAnalytics(
      requireIdParam(req),
      requireUserId(req),
      query,
    );

    const csv = toCsv(analytics);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // `attachment` makes the browser download rather than render it. The
    // filename embeds the code and range so several exports stay distinguishable.
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="shortly-${analytics.shortCode}-${analytics.range}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  },
};
