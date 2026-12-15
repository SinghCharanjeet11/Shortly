/**
 * The dashboard: how the links are doing, a new link, and the list.
 *
 * The screen's question is "how are my links doing?", so the biggest block is
 * the last 30 days of clicks with the links that drew them, under a strip of
 * the four account totals. Making a link is the most frequent job, so its form
 * sits directly below, one field deep until it needs more.
 */

import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_TITLE_LENGTH, MIN_PASSWORD_LENGTH, type UrlResponse } from '@shortly/shared';
import { analyticsApi, urlsApi } from '../api/endpoints.js';
import { ApiError } from '../api/client.js';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  ConfirmButton,
  cx,
  EmptyState,
  ErrorMessage,
  Icon,
  Input,
  Loading,
  PageHeader,
  PanelHeader,
  SuccessNote,
  useDebouncedValue,
} from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';
import { LineChart } from '../components/LineChart.js';
import { buildUtmUrl, fromDateTimeLocal, UTM_FIELDS, type UtmParams } from '../lib/linkForm.js';
import {
  displayUrl,
  formatNumber,
  formatRelative,
  linkStatus,
  withScheme,
} from '../lib/linkStatus.js';
import { fillSeries } from '../lib/series.js';

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function Overview() {
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: () => analyticsApi.overview('30d'),
  });

  const data = overview.data;
  const stats = [
    ['Links', data?.totalLinks],
    ['Active', data?.activeLinks],
    ['Clicks, all time', data?.totalClicks],
    ['Clicks, last 30 days', data?.clicksInRange],
  ] as const;

  const series = data ? fillSeries(data.timeSeries, '30d') : [];
  // A link nobody opened is not "most opened"; the API ranks those too.
  const top = data ? data.topLinks.filter((link) => link.clicks > 0).slice(0, 6) : [];

  return (
    <div className="space-y-4">
      {/* One container divided by lines, label over value: figures, not tiles. */}
      <dl className="bg-surface border-line grid grid-cols-2 overflow-hidden rounded-xl border lg:grid-cols-4">
        {stats.map(([label, value], i) => (
          <div
            key={label}
            className={cx(
              'border-line px-5 py-4',
              i % 2 === 1 && 'border-l',
              i >= 2 && 'border-t lg:border-t-0',
              i === 2 && 'lg:border-l',
            )}
          >
            <dt className="text-muted text-[13px]">{label}</dt>
            <dd className="font-display tnum mt-1 text-[28px] leading-none font-extrabold">
              {value === undefined ? <span className="text-muted">…</span> : formatNumber(value)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card as="section" aria-labelledby="clicks-heading">
          <PanelHeader
            id="clicks-heading"
            title="Clicks, last 30 days"
            description="People only. Bots are counted separately on each link."
          />
          {overview.isPending ? (
            <Loading className="h-[240px] items-center py-0" />
          ) : overview.isError ? (
            <ErrorMessage>Could not load your clicks.</ErrorMessage>
          ) : (
            <div className="relative">
              <LineChart
                points={series}
                bucket="day"
                label={`Clicks per day for the last 30 days, ${String(data?.clicksInRange ?? 0)} in total`}
              />
              {data?.clicksInRange === 0 && (
                <p className="text-muted absolute inset-x-0 top-[38%] text-center text-sm">
                  No clicks in the last 30 days. Share a link to see them arrive here.
                </p>
              )}
            </div>
          )}
        </Card>

        <Card as="section" aria-labelledby="top-heading">
          <PanelHeader id="top-heading" title="Most opened" description="Last 30 days" />
          {overview.isPending ? (
            <Loading className="py-10" />
          ) : top.length === 0 ? (
            <p className="text-muted border-line rounded-lg border border-dashed px-4 py-8 text-center text-sm">
              Your busiest links will be listed here.
            </p>
          ) : (
            <ol className="space-y-1">
              {top.map((link) => (
                <li key={link.urlId}>
                  <Link
                    to={`/links/${link.urlId}`}
                    className="hover:bg-sunken -mx-2 flex items-center gap-3 rounded-lg px-2 py-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        /{link.shortCode}
                      </span>
                      {link.title && (
                        <span className="text-muted block truncate text-[13px]">{link.title}</span>
                      )}
                    </span>
                    <span className="tnum text-sm font-semibold">{formatNumber(link.clicks)}</span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

function CreateLinkForm() {
  const queryClient = useQueryClient();
  const [originalUrl, setOriginalUrl] = useState('');
  const [customAlias, setCustomAlias] = useState('');
  const [title, setTitle] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [maxClicks, setMaxClicks] = useState('');
  const [password, setPassword] = useState('');
  const [utm, setUtm] = useState<UtmParams>({});
  const [created, setCreated] = useState<UrlResponse | null>(null);

  /** The destination with campaign parameters applied: what is actually sent. */
  const destination = buildUtmUrl(withScheme(originalUrl), utm);
  const hasUtm = destination !== withScheme(originalUrl);

  const reset = () => {
    setOriginalUrl('');
    setCustomAlias('');
    setTitle('');
    setExpiresAt('');
    setMaxClicks('');
    setPassword('');
    setUtm({});
  };

  const create = useMutation({
    mutationFn: () => {
      const expiry = fromDateTimeLocal(expiresAt);
      return urlsApi.create({
        originalUrl: destination,
        ...(customAlias.trim() && { customAlias: customAlias.trim() }),
        ...(title.trim() && { title: title.trim() }),
        ...(expiry && { expiresAt: expiry }),
        ...(maxClicks && { maxClicks: Number(maxClicks) }),
        ...(password && { password }),
      });
    },
    onSuccess: (url) => {
      reset();
      setCreated(url);
      // Invalidate rather than insert by hand: the server owns the generated
      // code, timestamps and counters.
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  const error = create.error instanceof ApiError ? create.error : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setCreated(null);
    if (originalUrl.trim()) create.mutate();
  };

  return (
    <Card as="section" aria-labelledby="create-heading">
      <PanelHeader id="create-heading" title="New link" />
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid items-start gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
          <Input
            name="originalUrl"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            label="Destination URL"
            placeholder="https://example.com/a/long/page"
            value={originalUrl}
            onChange={(e) => {
              setOriginalUrl(e.target.value);
            }}
            error={error?.fieldError('originalUrl')}
            required
          />
          <Input
            name="customAlias"
            label="Custom alias"
            placeholder="Optional, e.g. spring-26"
            value={customAlias}
            onChange={(e) => {
              setCustomAlias(e.target.value);
            }}
            error={error?.fieldError('customAlias')}
          />
          <Button type="submit" isLoading={create.isPending} className="md:mt-[26px]">
            Create link
          </Button>
        </div>

        {/*
          Native <details>: keyboard- and screen-reader-accessible for free, and
          the common case (paste, create) stays one field deep.
        */}
        <div className="flex flex-wrap gap-2">
          <details className="group border-line w-full rounded-lg border">
            <summary className="hover:bg-sunken flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold select-none">
              <Icon
                name="arrowRight"
                className="text-muted transition-transform group-open:rotate-90"
              />
              More options
              <span className="text-muted hidden font-normal sm:inline">
                title, expiry, click limit, password
              </span>
            </summary>
            <div className="border-line grid gap-4 border-t p-4 sm:grid-cols-2">
              <Input
                name="title"
                label="Title"
                placeholder="Filled in from the page if left blank"
                value={title}
                maxLength={MAX_TITLE_LENGTH}
                onChange={(e) => {
                  setTitle(e.target.value);
                }}
                error={error?.fieldError('title')}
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
                hint="Your local time. Leave blank to never expire."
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
              <Input
                name="linkPassword"
                type="password"
                label="Password"
                placeholder="Anyone can open it"
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                error={error?.fieldError('password')}
                hint={`${String(MIN_PASSWORD_LENGTH)} or more characters.`}
              />
            </div>
          </details>

          <details className="group border-line w-full rounded-lg border">
            <summary className="hover:bg-sunken flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold select-none">
              <Icon
                name="arrowRight"
                className="text-muted transition-transform group-open:rotate-90"
              />
              Campaign tracking
              <span className="text-muted hidden font-normal sm:inline">
                UTM tags for your analytics tool
              </span>
            </summary>
            <div className="border-line space-y-4 border-t p-4">
              <div className="grid gap-4 sm:grid-cols-3">
                {UTM_FIELDS.map((field) => (
                  <Input
                    key={field.key}
                    name={field.key}
                    label={field.label}
                    placeholder={field.placeholder}
                    value={utm[field.key] ?? ''}
                    onChange={(e) => {
                      setUtm((current) => ({ ...current, [field.key]: e.target.value }));
                    }}
                  />
                ))}
              </div>
              {hasUtm && (
                <p className="text-muted text-sm break-all">
                  Destination: <span className="text-ink">{destination}</span>
                </p>
              )}
            </div>
          </details>
        </div>

        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}

        {created && (
          <div className="bg-ok-bg flex flex-wrap items-center gap-3 rounded-lg px-4 py-3">
            <SuccessNote>Created</SuccessNote>
            <a
              href={created.shortUrl}
              target="_blank"
              rel="noreferrer"
              className="text-ok-ink min-w-0 truncate font-semibold underline underline-offset-4"
            >
              {displayUrl(created.shortUrl)}
            </a>
            <CopyButton value={created.shortUrl} size="sm" className="ml-auto" />
          </div>
        )}
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

function LinkRow({ url }: { url: UrlResponse }) {
  const queryClient = useQueryClient();
  const status = linkStatus(url);

  const remove = useMutation({
    mutationFn: () => urlsApi.remove(url.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  return (
    <li className="border-line grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 border-t py-4 first:border-t-0 md:grid-cols-[minmax(0,1fr)_6rem_auto]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={url.shortUrl}
            target="_blank"
            rel="noreferrer"
            className="text-[15px] font-bold hover:underline"
          >
            /{url.shortCode}
          </a>
          {status.label !== 'Active' && <Badge tone={status.tone}>{status.label}</Badge>}
          {url.hasPassword && (
            <Badge>
              <Icon name="lock" className="h-3 w-3" />
              Password
            </Badge>
          )}
        </div>
        <p className="text-muted mt-0.5 truncate text-[13px]" title={url.originalUrl}>
          {url.title ? <span className="text-ink">{url.title} · </span> : null}
          {displayUrl(url.originalUrl)}
        </p>
        <p className="text-muted mt-0.5 text-xs">Created {formatRelative(url.createdAt)}</p>
      </div>

      <p className="text-right md:order-none">
        <span className="tnum block text-[17px] font-bold">{formatNumber(url.clickCount)}</span>
        <span className="text-muted text-xs">
          {url.maxClicks === null ? 'clicks' : `of ${formatNumber(url.maxClicks)}`}
        </span>
      </p>

      <div className="col-span-2 flex flex-wrap items-center gap-1.5 md:col-span-1 md:justify-end">
        <CopyButton value={url.shortUrl} size="sm" />
        <ButtonLink to={`/links/${url.id}`} variant="secondary" size="sm">
          Details
        </ButtonLink>
        <ConfirmButton
          confirmLabel="Delete?"
          aria-label={`Delete link ${url.shortCode}`}
          isLoading={remove.isPending}
          onConfirm={() => {
            remove.mutate();
          }}
        >
          Delete
        </ConfirmButton>
      </div>
    </li>
  );
}

function LinkList() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  // The request goes out when typing pauses, not on every keystroke.
  const query = useDebouncedValue(search.trim(), 300);

  const links = useQuery({
    queryKey: ['urls', { page, search: query }],
    queryFn: () => urlsApi.list({ page, pageSize: 10, ...(query && { search: query }) }),
    // Keeps the previous page on screen while the next loads.
    placeholderData: keepPreviousData,
  });

  return (
    <Card as="section" aria-labelledby="links-heading">
      <PanelHeader
        id="links-heading"
        title="Your links"
        description={
          links.data ? `${formatNumber(links.data.meta.total)} in total` : 'Loading your links'
        }
        actions={
          <div className="relative w-full sm:w-72">
            <Icon
              name="search"
              className="text-muted pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
            />
            <Input
              name="search"
              type="search"
              placeholder="Search links"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                // Any filter change resets the page.
                setPage(1);
              }}
              aria-label="Search links"
              className="pl-9"
            />
          </div>
        }
      />

      {links.isPending ? (
        <Loading label="Loading your links" />
      ) : links.isError ? (
        <ErrorMessage>Could not load your links. Please refresh.</ErrorMessage>
      ) : links.data.items.length === 0 ? (
        <EmptyState
          title={query ? 'No matching links' : 'No links yet'}
          description={
            query
              ? `Nothing matches “${query}”. Try part of the destination or the code.`
              : 'Paste a URL into the form above to make your first one.'
          }
        />
      ) : (
        <>
          <ul className={cx('transition-opacity', links.isPlaceholderData && 'opacity-60')}>
            {links.data.items.map((url) => (
              <LinkRow key={url.id} url={url} />
            ))}
          </ul>

          {links.data.meta.totalPages > 1 && (
            <div className="border-line mt-2 flex items-center justify-between gap-3 border-t pt-4">
              <p className="text-muted tnum text-sm">
                Page {links.data.meta.page} of {links.data.meta.totalPages}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!links.data.meta.hasPrev}
                  onClick={() => {
                    setPage((p) => p - 1);
                  }}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!links.data.meta.hasNext}
                  onClick={() => {
                    setPage((p) => p + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export function Dashboard() {
  return (
    <div className="space-y-8">
      <PageHeader title="Dashboard" description="Your links and how they are doing." />
      <Overview />
      <CreateLinkForm />
      <LinkList />
    </div>
  );
}
