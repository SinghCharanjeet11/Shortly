/**
 * The dashboard: account stats, link creation, and the link list.
 */

import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UrlResponse } from '@shortly/shared';
import { analyticsApi, urlsApi } from '../api/endpoints.js';
import { ApiError } from '../api/client.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Input, Spinner } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';

function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <Card>
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </Card>
  );
}

/** Derives the display state of a link from its fields. */
function linkStatus(url: UrlResponse): { label: string; tone: 'success' | 'warning' | 'danger' } {
  if (!url.isActive) return { label: 'Disabled', tone: 'danger' };
  if (url.expiresAt && new Date(url.expiresAt) <= new Date())
    return { label: 'Expired', tone: 'warning' };
  if (url.maxClicks !== null && url.clickCount >= url.maxClicks)
    return { label: 'Limit reached', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

function CreateLinkForm() {
  const queryClient = useQueryClient();
  const [originalUrl, setOriginalUrl] = useState('');
  const [customAlias, setCustomAlias] = useState('');

  const create = useMutation({
    mutationFn: () =>
      urlsApi.create({
        originalUrl,
        ...(customAlias.trim() && { customAlias: customAlias.trim() }),
      }),
    onSuccess: () => {
      setOriginalUrl('');
      setCustomAlias('');
      // Invalidate rather than manually inserting the new row: the server is the
      // source of truth for the generated code, timestamps and counters.
      void queryClient.invalidateQueries({ queryKey: ['urls'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  const error = create.error instanceof ApiError ? create.error : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (originalUrl.trim()) create.mutate();
  };

  return (
    <Card>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
          <Input
            name="originalUrl"
            type="url"
            label="Destination URL"
            placeholder="https://example.com/page"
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
            placeholder="optional"
            value={customAlias}
            onChange={(e) => {
              setCustomAlias(e.target.value);
            }}
            error={error?.fieldError('customAlias')}
          />
        </div>

        <Button type="submit" isLoading={create.isPending}>
          Create link
        </Button>

        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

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
    <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 py-4 last:border-0 dark:border-slate-800">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <a
            href={url.shortUrl}
            target="_blank"
            rel="noreferrer"
            className="text-brand-600 dark:text-brand-300 hover:text-brand-700 dark:hover:text-brand-100 font-mono font-medium"
          >
            /{url.shortCode}
          </a>
          <Badge tone={status.tone}>{status.label}</Badge>
          {url.hasPassword && <Badge tone="neutral">🔒 Protected</Badge>}
        </div>
        <p className="mt-1 truncate text-sm text-slate-500" title={url.originalUrl}>
          {url.title ?? url.originalUrl}
        </p>
      </div>

      <div className="text-right">
        <p className="text-lg font-semibold tabular-nums">{url.clickCount}</p>
        <p className="text-xs text-slate-500">clicks</p>
      </div>

      <div className="flex gap-2">
        <CopyButton value={url.shortUrl} />
        <Link to={`/links/${url.id}`}>
          <Button variant="secondary">Details</Button>
        </Link>
        <Button
          variant="ghost"
          isLoading={remove.isPending}
          onClick={() => {
            // A native confirm is deliberate here: deletion is destructive, and
            // a custom modal would be more code for no additional safety.
            if (window.confirm(`Delete /${url.shortCode}? Its analytics are kept.`)) {
              remove.mutate();
            }
          }}
          aria-label={`Delete link ${url.shortCode}`}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}

export function Dashboard() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: () => analyticsApi.overview('30d'),
  });

  const links = useQuery({
    queryKey: ['urls', { page, search }],
    queryFn: () => urlsApi.list({ page, pageSize: 10, ...(search && { search }) }),
    // Keeps the previous page visible while the next loads, so the list does not
    // collapse to a spinner on every keystroke or page change.
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-sm text-slate-500">Your links and how they are performing.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <StatCard label="Total links" value={overview.data?.totalLinks ?? '—'} />
        <StatCard label="Active" value={overview.data?.activeLinks ?? '—'} />
        <StatCard label="Total clicks" value={overview.data?.totalClicks ?? '—'} />
        <StatCard label="Last 30 days" value={overview.data?.clicksInRange ?? '—'} />
      </div>

      <CreateLinkForm />

      <Card>
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 className="font-semibold">Your links</h2>
          <div className="w-64">
            <Input
              name="search"
              type="search"
              placeholder="Search links…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                // Any filter change invalidates the current page number.
                setPage(1);
              }}
              aria-label="Search links"
            />
          </div>
        </div>

        {links.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner className="h-8 w-8 text-slate-400" />
          </div>
        ) : links.isError ? (
          <ErrorMessage>Could not load your links. Please refresh.</ErrorMessage>
        ) : links.data.items.length === 0 ? (
          <EmptyState
            title={search ? 'No matching links' : 'No links yet'}
            description={
              search
                ? 'Try a different search term.'
                : 'Create your first short link using the form above.'
            }
          />
        ) : (
          <>
            <div>
              {links.data.items.map((url) => (
                <LinkRow key={url.id} url={url} />
              ))}
            </div>

            {links.data.meta.totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-4 dark:border-slate-800">
                <p className="text-sm text-slate-500">
                  Page {links.data.meta.page} of {links.data.meta.totalPages} ·{' '}
                  {links.data.meta.total} links
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    disabled={!links.data.meta.hasPrev}
                    onClick={() => {
                      setPage((p) => p - 1);
                    }}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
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
    </div>
  );
}
