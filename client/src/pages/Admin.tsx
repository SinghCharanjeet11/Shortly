/**
 * Admin console: platform totals and link moderation.
 *
 * Separate from the dashboard because it answers a different question ("what
 * is the platform doing, and what needs stopping?") from a different data
 * source, and an admin field must never leak into a user's view.
 *
 * The client-side role check (`RequireUser role="ADMIN"`) is convenience; the
 * server's `authorize('ADMIN')` is the boundary.
 */

import { useState, type FormEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminUrlResponse } from '@shortly/shared';
import { adminApi } from '../api/endpoints.js';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorMessage,
  Icon,
  Input,
  Loading,
  PageHeader,
  PanelHeader,
  useDebouncedValue,
} from '../components/ui.js';
import { displayUrl, formatCompact, formatNumber } from '../lib/linkStatus.js';

function StatsStrip() {
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => adminApi.stats() });

  if (stats.isPending) return <Loading className="py-8" />;
  if (stats.isError) return <ErrorMessage>Could not load platform stats.</ErrorMessage>;

  const { users, urls, clicks } = stats.data;
  const items = [
    ['Users', users.total, `${formatNumber(users.newLast7Days)} new this week`],
    ['Links', urls.total, `${formatNumber(urls.newLast7Days)} new this week`],
    ['Disabled links', urls.disabled, `${formatNumber(urls.anonymous)} links are anonymous`],
    // The bot share decides whether the headline traffic figure means anything.
    [
      'Clicks, last 24 hours',
      clicks.last24Hours,
      `${(clicks.botShare * 100).toFixed(1)}% bots, all time`,
    ],
  ] as const;

  return (
    <dl className="bg-surface border-line grid grid-cols-2 overflow-hidden rounded-xl border lg:grid-cols-4">
      {items.map(([label, value, hint], i) => (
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
          {/* `title` carries the exact figure; compact notation is for scanning. */}
          <dd
            className="font-display tnum mt-1 text-[28px] leading-none font-extrabold"
            title={formatNumber(value)}
          >
            {formatCompact(value)}
          </dd>
          <dd className="text-muted mt-1.5 text-xs">{hint}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Collects the reason, which the API requires: a disabled link with no
 * explanation is indistinguishable from one its owner paused, leaving the next
 * admin no way to judge whether restoring it is safe.
 */
function ModerationForm({
  url,
  onCancel,
  onConfirm,
  pending,
  error,
}: {
  url: AdminUrlResponse;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
  pending: boolean;
  error: string | null;
}) {
  const [reason, setReason] = useState('');
  const banning = url.isActive;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.trim().length >= 3) onConfirm(reason.trim());
  };

  return (
    <form
      onSubmit={submit}
      className={cx('mt-3 space-y-3 rounded-lg p-4', banning ? 'bg-bad-bg' : 'bg-sunken')}
    >
      <Input
        name={`reason-${url.id}`}
        label={banning ? 'Why is it being banned?' : 'Why is it being restored?'}
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
        }}
        placeholder={banning ? 'e.g. phishing report #124' : 'e.g. report was mistaken'}
        hint="Recorded in the audit log with your account."
        required
        minLength={3}
        autoFocus
      />
      {error && <ErrorMessage>{error}</ErrorMessage>}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant={banning ? 'danger' : 'primary'}
          isLoading={pending}
          disabled={reason.trim().length < 3}
        >
          {banning ? 'Ban link' : 'Restore link'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function Admin() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [moderatingId, setModeratingId] = useState<string | null>(null);
  const query = useDebouncedValue(search.trim(), 300);

  const urls = useQuery({
    queryKey: ['admin', 'urls', { search: query, page }],
    queryFn: () => adminApi.listUrls({ search: query || undefined, page }),
    placeholderData: keepPreviousData,
  });

  const moderate = useMutation({
    mutationFn: ({ url, reason }: { url: AdminUrlResponse; reason: string }) =>
      url.isActive ? adminApi.ban(url.id, reason) : adminApi.unban(url.id, reason),
    onSuccess: () => {
      setModeratingId(null);
      // The listing and the totals both change.
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });

  return (
    <div className="space-y-8">
      <PageHeader
        title="Admin"
        description="Platform activity and link moderation. A ban takes effect on the next click."
      />

      <StatsStrip />

      <Card as="section" aria-labelledby="all-links-heading">
        <PanelHeader
          id="all-links-heading"
          title="All links"
          description={urls.data ? `${formatNumber(urls.data.meta.total)} links` : undefined}
          actions={
            <div className="relative w-full sm:w-80">
              <Icon
                name="search"
                className="text-muted pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              />
              <Input
                name="adminSearch"
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Destination, code or title"
                aria-label="Search all links"
                className="pl-9"
              />
            </div>
          }
        />

        {urls.isPending ? (
          <Loading />
        ) : urls.isError ? (
          <ErrorMessage>Could not load links.</ErrorMessage>
        ) : urls.data.items.length === 0 ? (
          <EmptyState title="No links found" description="Try part of the destination address." />
        ) : (
          <ul className={cx('transition-opacity', urls.isPlaceholderData && 'opacity-60')}>
            {urls.data.items.map((url) => (
              <li key={url.id} className="border-line border-t py-4 first:border-t-0">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold">/{url.shortCode}</span>
                      {!url.isActive && <Badge tone="danger">Disabled</Badge>}
                      {url.hasPassword && <Badge>Password</Badge>}
                    </div>
                    {/* `break-all`: a hostile destination is often one huge token. */}
                    <p
                      className="text-muted mt-0.5 line-clamp-1 text-[13px] break-all"
                      title={url.originalUrl}
                    >
                      {displayUrl(url.originalUrl)}
                    </p>
                    <p className="text-muted mt-0.5 text-xs">
                      {url.owner ? url.owner.email : 'Anonymous'} ·{' '}
                      <span className="tnum">{formatNumber(url.clickCount)}</span>
                      {url.clickCount === 1 ? ' click' : ' clicks'}
                    </p>
                  </div>
                  {moderatingId !== url.id && (
                    <Button
                      size="sm"
                      variant={url.isActive ? 'ghost' : 'secondary'}
                      className={url.isActive ? 'text-bad-ink hover:bg-bad-bg' : undefined}
                      onClick={() => {
                        moderate.reset();
                        setModeratingId(url.id);
                      }}
                    >
                      {url.isActive ? 'Ban' : 'Restore'}
                    </Button>
                  )}
                </div>
                {moderatingId === url.id && (
                  <ModerationForm
                    url={url}
                    pending={moderate.isPending}
                    error={moderate.isError ? 'Could not apply that change. Try again.' : null}
                    onCancel={() => {
                      setModeratingId(null);
                    }}
                    onConfirm={(reason) => {
                      moderate.mutate({ url, reason });
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}

        {urls.data && urls.data.meta.totalPages > 1 && (
          <div className="border-line mt-2 flex items-center justify-between gap-3 border-t pt-4">
            <p className="text-muted tnum text-sm">
              Page {urls.data.meta.page} of {urls.data.meta.totalPages}
            </p>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!urls.data.meta.hasPrev}
                onClick={() => {
                  setPage((p) => p - 1);
                }}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!urls.data.meta.hasNext}
                onClick={() => {
                  setPage((p) => p + 1);
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
