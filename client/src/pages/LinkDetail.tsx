/**
 * One link: who opened it, and its settings.
 *
 * The question is "how is this link doing?", so the range control, the three
 * totals and the chart come first; the breakdowns follow; the settings form,
 * used far less often, sits below them.
 */

import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  cx,
  EmptyState,
  ErrorMessage,
  Icon,
  Input,
  Loading,
  PanelHeader,
  Spinner,
  SuccessNote,
} from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';
import { LineChart } from '../components/LineChart.js';
import { fromDateTimeLocal, toDateTimeLocal } from '../lib/linkForm.js';
import { displayUrl, formatNumber, linkStatus } from '../lib/linkStatus.js';
import { bucketFor, fillSeries } from '../lib/series.js';

const RANGES: { value: AnalyticsRange; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All time' },
];

/**
 * A labelled bar list. Bars, not a pie: lengths along a shared baseline are
 * read far more accurately than angles, and stay readable when one dominates.
 */
function Breakdown({ title, items }: { title: string; items: BreakdownItem[] }) {
  return (
    <Card as="section" aria-label={title}>
      <h3 className="mb-3 text-[15px] font-bold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-muted py-3 text-sm">No clicks in this range.</p>
      ) : (
        <ul className="space-y-2.5">
          {items.slice(0, 6).map((item, index) => (
            <li key={item.label}>
              <div className="flex justify-between gap-3 text-sm">
                <span className="truncate" title={item.label}>
                  {item.label}
                </span>
                <span className="tnum shrink-0">
                  {formatNumber(item.count)}
                  <span className="text-muted ml-1.5">{Math.round(item.percentage)}%</span>
                </span>
              </div>
              {/* The figure is in the text; the bar is decorative. */}
              <div className="bg-sunken mt-1 h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <div
                  className={cx(
                    'h-full rounded-full',
                    index === 0 ? 'bg-accent' : 'bg-line-strong',
                  )}
                  style={{ width: `${String(Math.max(2, item.percentage))}%` }}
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
 * The QR code, fetched with the access token. The endpoint is authenticated,
 * and browsers never attach the in-memory bearer token to `<img src>`, so the
 * image is fetched as a Blob and shown as a `data:` URL.
 */
function QrPanel({ url }: { url: UrlResponse }) {
  const preview = useQuery({
    queryKey: ['qr', url.id],
    queryFn: async () => blobToDataUrl(await urlsApi.qr(url.id, 'png', 240)),
    // The code never changes for a given link.
    staleTime: Infinity,
  });

  const download = useMutation({
    mutationFn: async (format: 'png' | 'svg') => {
      const blob = await urlsApi.qr(url.id, format, format === 'png' ? 1024 : 300);
      saveBlob(blob, `${url.shortCode}.${format}`);
    },
  });

  return (
    <div className="border-line mt-5 flex flex-wrap items-center gap-6 border-t pt-5">
      {preview.isPending ? (
        <div className="bg-sunken flex h-[176px] w-[176px] items-center justify-center rounded-xl">
          <Spinner className="text-muted h-6 w-6" />
        </div>
      ) : preview.isError ? (
        <ErrorMessage>Could not load the QR code.</ErrorMessage>
      ) : (
        <img
          src={preview.data}
          alt={`QR code for ${url.shortUrl}`}
          width={176}
          height={176}
          className="rounded-xl bg-white p-2"
        />
      )}
      <div className="space-y-3">
        <p className="text-muted max-w-[34ch] text-sm">
          Points at the short link, so it keeps counting clicks and follows any change of
          destination.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            isLoading={download.isPending && download.variables === 'png'}
            onClick={() => {
              download.mutate('png');
            }}
          >
            <Icon name="download" />
            PNG
          </Button>
          <Button
            variant="secondary"
            size="sm"
            isLoading={download.isPending && download.variables === 'svg'}
            onClick={() => {
              download.mutate('svg');
            }}
          >
            <Icon name="download" />
            SVG
          </Button>
        </div>
        {download.isError && <ErrorMessage>Download failed. Please try again.</ErrorMessage>}
      </div>
    </div>
  );
}

/**
 * The settings form. Only changed fields are sent: the update schema treats an
 * absent key as "leave alone" and `null` as "clear", so sending everything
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
    <Card as="section" aria-labelledby="settings-heading">
      <PanelHeader
        id="settings-heading"
        title="Settings"
        description="Changes apply to the next click. Nothing about the link you shared changes, unless you change its code."
      />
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
                  className="accent-[var(--color-accent)]"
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

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" isLoading={save.isPending} disabled={!isDirty}>
            Save changes
          </Button>
          {saved && !isDirty && <SuccessNote>Saved</SuccessNote>}
        </div>

        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

function Analytics({ id }: { id: string }) {
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const stats = useQuery({
    queryKey: ['analytics', id, range],
    queryFn: () => analyticsApi.forUrl(id, range),
  });

  const exportCsv = useMutation({
    mutationFn: async () => {
      const blob = await analyticsApi.exportCsv(id, range);
      saveBlob(blob, `shortly-${stats.data?.shortCode ?? id}-${range}.csv`);
    },
  });

  const bucket = bucketFor(range);
  const series = stats.data ? fillSeries(stats.data.timeSeries, range) : [];
  const currentLabel = RANGES.find((r) => r.value === range)?.label.toLowerCase() ?? range;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* A segmented control: one group, the current range pressed. */}
        <div
          role="group"
          aria-label="Date range"
          className="bg-sunken inline-flex flex-wrap rounded-full p-1"
        >
          {RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => {
                setRange(option.value);
              }}
              aria-pressed={range === option.value}
              className={cx(
                'h-8 rounded-full px-3.5 text-[13px] font-semibold transition-colors',
                range === option.value
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        <Button
          variant="secondary"
          size="sm"
          isLoading={exportCsv.isPending}
          onClick={() => {
            exportCsv.mutate();
          }}
        >
          <Icon name="download" />
          Export CSV
        </Button>
      </div>
      {exportCsv.isError && <ErrorMessage>Export failed. Please try again.</ErrorMessage>}

      {stats.isPending ? (
        <Loading label="Loading analytics" />
      ) : stats.isError ? (
        <ErrorMessage>Could not load analytics.</ErrorMessage>
      ) : (
        <>
          <Card className="p-0">
            <dl className="border-line grid grid-cols-3 border-b">
              {[
                ['Clicks', stats.data.totalClicks],
                ['Unique visitors', stats.data.uniqueVisitors],
                ['Bots set aside', stats.data.botClicks],
              ].map(([label, value], i) => (
                <div key={label} className={cx('px-5 py-4', i > 0 && 'border-line border-l')}>
                  <dt className="text-muted text-[13px]">{label}</dt>
                  <dd className="font-display tnum mt-1 text-[28px] leading-none font-extrabold">
                    {formatNumber(value as number)}
                  </dd>
                </div>
              ))}
            </dl>
            <section aria-labelledby="chart-heading" className="p-5">
              <h3 id="chart-heading" className="mb-3 text-[15px] font-bold">
                Clicks over time
              </h3>
              {series.length === 0 ? (
                <p className="text-muted border-line rounded-lg border border-dashed py-12 text-center text-sm">
                  No clicks yet. Share the link and they will appear here within seconds.
                </p>
              ) : (
                <div className="relative">
                  <LineChart
                    points={series}
                    bucket={bucket}
                    label={`Clicks per ${bucket} over the last ${currentLabel}, ${String(stats.data.totalClicks)} in total`}
                  />
                  {stats.data.totalClicks === 0 && (
                    <p className="text-muted absolute inset-x-0 top-[38%] text-center text-sm">
                      No clicks in the last {currentLabel}.
                    </p>
                  )}
                </div>
              )}
            </section>
          </Card>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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

export function LinkDetail() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const [showQr, setShowQr] = useState(false);
  // Lives here, not in the form, because the form remounts on every save.
  const [settingsSaved, setSettingsSaved] = useState(false);

  const link = useQuery({ queryKey: ['url', id], queryFn: () => urlsApi.get(id) });

  const toggleActive = useMutation({
    mutationFn: (isActive: boolean) => urlsApi.update(id, { isActive }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['url', id], updated);
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  if (link.isPending) return <Loading />;

  if (link.isError) {
    return (
      <EmptyState
        title="Link not found"
        description="This link does not exist, or it belongs to another account."
        action={<ButtonLink to="/dashboard">Back to dashboard</ButtonLink>}
      />
    );
  }

  const url = link.data;
  const status = linkStatus(url);

  return (
    <div className="space-y-6">
      <Link
        to="/dashboard"
        className="text-muted hover:text-ink inline-flex items-center gap-1.5 text-sm font-semibold"
      >
        <Icon name="arrowLeft" />
        Dashboard
      </Link>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[28px] leading-tight font-extrabold break-all">
                /{url.shortCode}
              </h1>
              <Badge tone={status.tone}>{status.label}</Badge>
              {url.hasPassword && (
                <Badge>
                  <Icon name="lock" className="h-3 w-3" />
                  Password
                </Badge>
              )}
            </div>
            {url.title && <p className="mt-1 font-semibold">{url.title}</p>}
            <a
              href={url.originalUrl}
              target="_blank"
              rel="noreferrer"
              className="text-muted hover:text-ink mt-1 flex min-w-0 items-center gap-1 text-sm"
              title={url.originalUrl}
            >
              <span className="truncate">{displayUrl(url.originalUrl)}</span>
              <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
            </a>
            {(url.expiresAt || url.maxClicks !== null) && (
              <p className="text-muted mt-1 text-sm">
                {url.expiresAt && `Expires ${new Date(url.expiresAt).toLocaleString()}`}
                {url.expiresAt && url.maxClicks !== null && ' · '}
                {url.maxClicks !== null &&
                  `${formatNumber(url.clickCount)} of ${formatNumber(url.maxClicks)} clicks used`}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <CopyButton value={url.shortUrl} variant="primary" />
            <Button
              variant="secondary"
              onClick={() => {
                setShowQr((v) => !v);
              }}
              aria-expanded={showQr}
            >
              <Icon name="qr" />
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
          </div>
        </div>

        {showQr && <QrPanel url={url} />}
        {toggleActive.isError && (
          <div className="mt-3">
            <ErrorMessage>Could not change the link. Please try again.</ErrorMessage>
          </div>
        )}
      </Card>

      <Analytics id={id} />

      {/*
        Keyed on updatedAt so the form remounts from the stored values whenever
        the link changes: after a save here, and when the worker fills in a
        title in the background. Without the remount, a title arriving while the
        field still held its old empty value would look like an edit, and saving
        would erase it.
      */}
      <LinkSettings
        key={url.updatedAt}
        url={url}
        saved={settingsSaved}
        onSavedChange={setSettingsSaved}
      />
    </div>
  );
}
