/**
 * Per-link analytics, settings, and QR code.
 */

import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AnalyticsRange, BreakdownItem } from '@shortly/shared';
import { analyticsApi, urlsApi } from '../api/endpoints.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Spinner } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';

const RANGES: { value: AnalyticsRange; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All time' },
];

/**
 * A labelled bar list.
 *
 * Bars rather than a pie chart, deliberately: comparing lengths along a shared
 * baseline is far more accurate than comparing angles, and it stays readable
 * when one slice dominates.
 */
function Breakdown({ title, items }: { title: string; items: BreakdownItem[] }) {
  return (
    <Card>
      <h3 className="mb-3 font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="py-4 text-sm text-slate-500">No data yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, 6).map((item) => (
            <li key={item.label} className="space-y-1">
              <div className="flex justify-between text-sm">
                <span className="truncate" title={item.label}>
                  {item.label}
                </span>
                <span className="text-slate-500 tabular-nums">
                  {item.count} ({item.percentage}%)
                </span>
              </div>
              {/* The number is always present in text, so the bar is decorative
                  and hidden from screen readers rather than read as noise. */}
              <div
                className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
                aria-hidden="true"
              >
                {/*
                  brand-600, not brand-500: the lighter step only reaches 2.54:1
                  against the slate-100 track, under the 3:1 WCAG 1.4.11 asks of
                  a meaningful graphic. In dark mode the relationship inverts, so
                  the lighter step is the readable one there.
                */}
                <div
                  className="bg-brand-600 dark:bg-brand-300 h-full rounded-full"
                  style={{ width: `${String(item.percentage)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function LinkDetail() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [showQr, setShowQr] = useState(false);

  const link = useQuery({ queryKey: ['url', id], queryFn: () => urlsApi.get(id) });
  const stats = useQuery({
    queryKey: ['analytics', id, range],
    queryFn: () => analyticsApi.forUrl(id, range),
  });

  const toggleActive = useMutation({
    mutationFn: (isActive: boolean) => urlsApi.update(id, { isActive }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['url', id] });
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
    },
  });

  if (link.isPending) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-8 w-8 text-slate-400" />
      </div>
    );
  }

  if (link.isError) {
    return (
      <EmptyState
        title="Link not found"
        description="This link does not exist, or it belongs to another account."
        action={
          <Link to="/dashboard">
            <Button>Back to dashboard</Button>
          </Link>
        }
      />
    );
  }

  const url = link.data;

  return (
    <div className="space-y-6">
      <div>
        <Link to="/dashboard" className="text-sm text-slate-500 hover:underline">
          ← Back to dashboard
        </Link>
      </div>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <a
                href={url.shortUrl}
                target="_blank"
                rel="noreferrer"
                className="text-brand-600 dark:text-brand-300 font-mono text-xl font-semibold hover:underline"
              >
                /{url.shortCode}
              </a>
              <Badge tone={url.isActive ? 'success' : 'danger'}>
                {url.isActive ? 'Active' : 'Disabled'}
              </Badge>
              {url.hasPassword && <Badge tone="neutral">🔒 Protected</Badge>}
            </div>
            <p className="mt-1 truncate text-sm text-slate-500" title={url.originalUrl}>
              → {url.originalUrl}
            </p>
            {url.expiresAt && (
              <p className="mt-1 text-sm text-slate-500">
                Expires {new Date(url.expiresAt).toLocaleString()}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <CopyButton value={url.shortUrl} />
            <Button
              variant="secondary"
              onClick={() => {
                setShowQr((v) => !v);
              }}
              aria-expanded={showQr}
            >
              QR code
            </Button>
            <Button
              variant="secondary"
              isLoading={toggleActive.isPending}
              onClick={() => {
                toggleActive.mutate(!url.isActive);
              }}
            >
              {url.isActive ? 'Disable' : 'Enable'}
            </Button>
            <a href={analyticsApi.exportUrl(id, range)} download>
              <Button variant="secondary">Export CSV</Button>
            </a>
          </div>
        </div>

        {showQr && (
          <div className="mt-5 flex flex-col items-center gap-3 border-t border-slate-200 pt-5 dark:border-slate-800">
            {/* The endpoint returns an image directly, so it can be used as a
                plain src — no base64 round-trip through JavaScript. */}
            <img
              src={urlsApi.qrUrl(id, 'png', 240)}
              alt={`QR code for ${url.shortUrl}`}
              width={240}
              height={240}
              className="rounded-lg bg-white p-2"
            />
            <div className="flex gap-2">
              <a href={urlsApi.qrUrl(id, 'png', 1024)} download={`${url.shortCode}.png`}>
                <Button variant="secondary">Download PNG</Button>
              </a>
              <a href={urlsApi.qrUrl(id, 'svg')} download={`${url.shortCode}.svg`}>
                <Button variant="secondary">Download SVG</Button>
              </a>
            </div>
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-500">Range:</span>
        {RANGES.map((option) => (
          <button
            key={option.value}
            onClick={() => {
              setRange(option.value);
            }}
            // Communicates the selected state to assistive technology, which
            // cannot see the highlight.
            aria-pressed={range === option.value}
            className={
              range === option.value
                ? 'bg-brand-600 rounded-lg px-3 py-1.5 text-sm font-medium text-white'
                : 'rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }
          >
            {option.label}
          </button>
        ))}
      </div>

      {stats.isPending ? (
        <div className="flex justify-center py-12">
          <Spinner className="h-8 w-8 text-slate-400" />
        </div>
      ) : stats.isError ? (
        <ErrorMessage>Could not load analytics.</ErrorMessage>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <p className="text-sm text-slate-500">Clicks</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{stats.data.totalClicks}</p>
            </Card>
            <Card>
              <p className="text-sm text-slate-500">Unique visitors</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {stats.data.uniqueVisitors}
              </p>
            </Card>
            <Card>
              <p className="text-sm text-slate-500">Bot clicks (excluded)</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{stats.data.botClicks}</p>
            </Card>
          </div>

          <Card>
            <h3 className="mb-4 font-semibold">Clicks over time</h3>
            {stats.data.timeSeries.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                No clicks in this range yet. Share your link to see traffic here.
              </p>
            ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={stats.data.timeSeries}>
                    <defs>
                      {/*
                        The gradient fill is decorative — it sits under the line
                        and carries no information of its own — so the lighter
                        brand-500 is fine here. The line itself uses brand-600
                        below, because that IS the data.
                      */}
                      <linearGradient id="clickGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-brand-500)" stopOpacity={0.35} />
                        <stop offset="100%" stopColor="var(--color-brand-500)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.1} />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={(value: string) =>
                        // Hourly buckets need a time; daily ones only a date.
                        range === '24h'
                          ? new Date(value).toLocaleTimeString([], { hour: '2-digit' })
                          : new Date(value).toLocaleDateString([], {
                              month: 'short',
                              day: 'numeric',
                            })
                      }
                      tick={{ fontSize: 12 }}
                      stroke="currentColor"
                      opacity={0.5}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 12 }}
                      stroke="currentColor"
                      opacity={0.5}
                    />
                    <Tooltip
                      // Recharts types the label as ReactNode, so it is narrowed
                      // here rather than assumed to be a string.
                      labelFormatter={(label: unknown) =>
                        typeof label === 'string' ? new Date(label).toLocaleString() : ''
                      }
                      contentStyle={{ borderRadius: '0.5rem', fontSize: '0.875rem' }}
                    />
                    <Area
                      type="monotone"
                      dataKey="clicks"
                      // The line is the data, so it must clear 3:1 against the
                      // chart background — brand-500 does not, brand-600 does.
                      stroke="var(--color-brand-600)"
                      strokeWidth={2}
                      fill="url(#clickGradient)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <div className="grid gap-4 sm:grid-cols-2">
            <Breakdown title="Countries" items={stats.data.countries} />
            <Breakdown title="Referrers" items={stats.data.referrers} />
            <Breakdown title="Devices" items={stats.data.devices} />
            <Breakdown title="Browsers" items={stats.data.browsers} />
          </div>
        </>
      )}
    </div>
  );
}
