/**
 * Per-link analytics, settings, and QR code.
 */

import { useState, type FormEvent } from 'react';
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
import {
  MAX_TITLE_LENGTH,
  MIN_PASSWORD_LENGTH,
  type AnalyticsRange,
  type BreakdownItem,
  type UpdateUrlInput,
  type UrlResponse,
} from '@shortly/shared';
import { analyticsApi, urlsApi } from '../api/endpoints.js';
import { ApiError, blobToDataUrl, saveBlob } from '../api/client.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Input, Spinner } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';
import { fromDateTimeLocal, toDateTimeLocal } from '../lib/linkForm.js';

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
        <p className="py-4 text-sm text-muted dark:text-slate-400">No data yet.</p>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, 6).map((item) => (
            <li key={item.label} className="space-y-1">
              <div className="flex justify-between text-sm">
                <span className="truncate" title={item.label}>
                  {item.label}
                </span>
                <span className="text-muted dark:text-slate-400 tabular-nums">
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

/**
 * The QR code, fetched with the access token.
 *
 * The endpoint is authenticated, so `<img src>` pointed straight at it would
 * 401 - browsers do not attach the in-memory bearer token to image requests.
 * The image is fetched as a Blob and shown as a `data:` URL instead.
 */
function QrPanel({ url }: { url: UrlResponse }) {
  const preview = useQuery({
    queryKey: ['qr', url.id],
    queryFn: async () => blobToDataUrl(await urlsApi.qr(url.id, 'png', 240)),
    // The code never changes for a given link, so there is nothing to refetch.
    staleTime: Infinity,
  });

  const download = useMutation({
    mutationFn: async (format: 'png' | 'svg') => {
      const blob = await urlsApi.qr(url.id, format, format === 'png' ? 1024 : 300);
      saveBlob(blob, `${url.shortCode}.${format}`);
    },
  });

  return (
    <div className="mt-5 flex flex-col items-center gap-3 border-t border-slate-200 pt-5 dark:border-slate-800">
      {preview.isPending ? (
        <div className="flex h-[240px] w-[240px] items-center justify-center">
          <Spinner className="h-6 w-6 text-slate-400" />
        </div>
      ) : preview.isError ? (
        <ErrorMessage>Could not load the QR code.</ErrorMessage>
      ) : (
        <img
          src={preview.data}
          alt={`QR code for ${url.shortUrl}`}
          width={240}
          height={240}
          className="rounded-lg bg-white p-2"
        />
      )}
      <div className="flex gap-2">
        <Button
          variant="secondary"
          isLoading={download.isPending && download.variables === 'png'}
          onClick={() => {
            download.mutate('png');
          }}
        >
          Download PNG
        </Button>
        <Button
          variant="secondary"
          isLoading={download.isPending && download.variables === 'svg'}
          onClick={() => {
            download.mutate('svg');
          }}
        >
          Download SVG
        </Button>
      </div>
      {download.isError && <ErrorMessage>Download failed. Please try again.</ErrorMessage>}
    </div>
  );
}

/**
 * Editing a link's settings.
 *
 * Only fields the user actually changed are sent. The update schema treats an
 * absent key as "leave alone" and `null` as "clear", so sending the whole form
 * would, for example, re-validate an expiry that has since passed and fail.
 */
function LinkSettings({
  url,
  saved,
  onSavedChange,
}: {
  url: UrlResponse;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(url.title ?? '');
  const [alias, setAlias] = useState(url.shortCode);
  const [expiresAt, setExpiresAt] = useState(toDateTimeLocal(url.expiresAt));
  const [maxClicks, setMaxClicks] = useState(url.maxClicks === null ? '' : String(url.maxClicks));
  const [password, setPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);

  const changes: UpdateUrlInput = {};
  if (title.trim() !== (url.title ?? '')) changes.title = title.trim() || null;
  if (alias.trim() && alias.trim() !== url.shortCode) changes.customAlias = alias.trim();
  if (expiresAt !== toDateTimeLocal(url.expiresAt))
    changes.expiresAt = fromDateTimeLocal(expiresAt);
  if (maxClicks !== (url.maxClicks === null ? '' : String(url.maxClicks))) {
    changes.maxClicks = maxClicks ? Number(maxClicks) : null;
  }
  if (removePassword) changes.password = null;
  else if (password) changes.password = password;

  const isDirty = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () => urlsApi.update(url.id, changes),
    onSuccess: (updated) => {
      queryClient.setQueryData(['url', url.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
      onSavedChange(true);
    },
  });

  const error = save.error instanceof ApiError ? save.error : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSavedChange(false);
    if (isDirty) save.mutate();
  };

  return (
    <Card>
      <h2 className="mb-4 font-semibold">Settings</h2>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name="title"
            label="Title"
            value={title}
            maxLength={MAX_TITLE_LENGTH}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
            error={error?.fieldError('title')}
          />
          <Input
            name="customAlias"
            label="Short code"
            value={alias}
            onChange={(e) => {
              setAlias(e.target.value);
            }}
            error={error?.fieldError('customAlias')}
            hint="Changing it breaks links you have already shared."
          />
          <Input
            name="expiresAt"
            type="datetime-local"
            label="Expires"
            value={expiresAt}
            onChange={(e) => {
              setExpiresAt(e.target.value);
            }}
            error={error?.fieldError('expiresAt')}
            hint="Your local time. Clear it to never expire."
          />
          <Input
            name="maxClicks"
            type="number"
            inputMode="numeric"
            min={1}
            label="Click limit"
            placeholder="Unlimited"
            value={maxClicks}
            onChange={(e) => {
              setMaxClicks(e.target.value);
            }}
            error={error?.fieldError('maxClicks')}
          />
          <div className="space-y-2">
            <Input
              name="linkPassword"
              type="password"
              label={url.hasPassword ? 'New password' : 'Password'}
              placeholder={url.hasPassword ? 'Leave blank to keep the current one' : 'None'}
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={password}
              disabled={removePassword}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              error={error?.fieldError('password')}
            />
            {url.hasPassword && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={removePassword}
                  onChange={(e) => {
                    setRemovePassword(e.target.checked);
                  }}
                />
                Remove password protection
              </label>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" isLoading={save.isPending} disabled={!isDirty}>
            Save changes
          </Button>
          {saved && !isDirty && (
            <span role="status" className="text-sm text-green-700 dark:text-green-400">
              Saved
            </span>
          )}
        </div>

        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

export function LinkDetail() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [showQr, setShowQr] = useState(false);
  // Lives here, not in the form, because the form remounts on every save.
  const [settingsSaved, setSettingsSaved] = useState(false);

  const link = useQuery({ queryKey: ['url', id], queryFn: () => urlsApi.get(id) });
  const stats = useQuery({
    queryKey: ['analytics', id, range],
    queryFn: () => analyticsApi.forUrl(id, range),
  });

  const exportCsv = useMutation({
    mutationFn: async () => {
      const blob = await analyticsApi.exportCsv(id, range);
      saveBlob(blob, `shortly-${link.data?.shortCode ?? id}-${range}.csv`);
    },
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
        <Link to="/dashboard" className="text-sm text-muted dark:text-slate-400 hover:underline">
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
            <p
              className="mt-1 truncate text-sm text-muted dark:text-slate-400"
              title={url.originalUrl}
            >
              → {url.originalUrl}
            </p>
            {url.expiresAt && (
              <p className="mt-1 text-sm text-muted dark:text-slate-400">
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
            <Button
              variant="secondary"
              isLoading={exportCsv.isPending}
              onClick={() => {
                exportCsv.mutate();
              }}
            >
              Export CSV
            </Button>
          </div>
        </div>

        {showQr && <QrPanel url={url} />}
        {exportCsv.isError && (
          <div className="mt-3">
            <ErrorMessage>Export failed. Please try again.</ErrorMessage>
          </div>
        )}
      </Card>

      {/*
        Keyed on updatedAt, so the form remounts from the stored values whenever
        the link changes — after a save here, and also when the worker fills in
        a title in the background. Without the remount, a preview title arriving
        while the field still held its original empty value would look like an
        edit, and saving would erase it.
      */}
      <LinkSettings
        key={url.updatedAt}
        url={url}
        saved={settingsSaved}
        onSavedChange={setSettingsSaved}
      />

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted dark:text-slate-400">Range:</span>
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
              <p className="text-sm text-muted dark:text-slate-400">Clicks</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{stats.data.totalClicks}</p>
            </Card>
            <Card>
              <p className="text-sm text-muted dark:text-slate-400">Unique visitors</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {stats.data.uniqueVisitors}
              </p>
            </Card>
            <Card>
              <p className="text-sm text-muted dark:text-slate-400">Bot clicks (excluded)</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{stats.data.botClicks}</p>
            </Card>
          </div>

          <Card>
            <h3 className="mb-4 font-semibold">Clicks over time</h3>
            {stats.data.timeSeries.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted dark:text-slate-400">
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
            <Breakdown title="Cities" items={stats.data.cities} />
            <Breakdown title="Referrers" items={stats.data.referrers} />
            <Breakdown title="Devices" items={stats.data.devices} />
            <Breakdown title="Browsers" items={stats.data.browsers} />
          </div>
        </>
      )}
    </div>
  );
}
