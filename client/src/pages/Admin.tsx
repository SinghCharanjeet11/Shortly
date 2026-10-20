/**
 * Admin console — platform stats and abuse moderation.
 *
 * ## Why this page exists separately from the dashboard
 *
 * The dashboard answers "what are *my* links doing". This answers "what is the
 * platform doing, and what needs stopping" — a different question with a
 * different data source, and one that must never leak into the user-facing view.
 * Keeping them as separate pages backed by separate endpoints means an admin
 * field cannot accidentally appear in a normal user's dashboard.
 *
 * ## The role check here is convenience, not security
 *
 * `RequireAdmin` in `App.tsx` hides the page from non-admins so they do not meet
 * a wall of 403s. That is a UX affordance and nothing more: the real boundary is
 * `authorize('ADMIN')` on the server, which does not care what the client
 * renders. Anyone can edit their own JavaScript; nobody can edit ours.
 */

import { useState, type FormEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminUrlResponse } from '@shortly/shared';
import { adminApi } from '../api/endpoints.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Input, Spinner } from '../components/ui.js';

/** Compact number formatting, so 1,240,000 does not wrap a stat tile. */
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat();

function StatTile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <Card className="flex flex-col gap-1">
      <span className="text-xs font-medium tracking-wide text-muted dark:text-slate-400 uppercase">
        {label}
      </span>
      {/* `title` carries the exact figure — compact notation is for scanning, not for precision. */}
      <span className="text-2xl font-bold tabular-nums" title={exact.format(value)}>
        {compact.format(value)}
      </span>
      {hint && <span className="text-xs text-muted dark:text-slate-400">{hint}</span>}
    </Card>
  );
}

function StatsPanel() {
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => adminApi.stats() });

  if (stats.isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="h-6 w-6 text-slate-400" />
      </div>
    );
  }

  if (stats.isError || !stats.data) {
    return <ErrorMessage>Could not load platform stats.</ErrorMessage>;
  }

  const { users, urls, clicks } = stats.data;

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile
        label="Users"
        value={users.total}
        hint={`+${String(users.newLast7Days)} this week`}
      />
      <StatTile label="Links" value={urls.total} hint={`+${String(urls.newLast7Days)} this week`} />
      <StatTile
        label="Disabled"
        value={urls.disabled}
        hint={`${String(urls.anonymous)} anonymous`}
      />
      <StatTile
        label="Clicks (24h)"
        value={clicks.last24Hours}
        // The bot share is the number that decides whether the headline traffic
        // figure means anything at all.
        hint={`${(clicks.botShare * 100).toFixed(1)}% bots all-time`}
      />
    </div>
  );
}

function UrlRow({
  url,
  onModerate,
}: {
  url: AdminUrlResponse;
  onModerate: (u: AdminUrlResponse) => void;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-slate-200 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-medium">/{url.shortCode}</span>
          {!url.isActive && <Badge tone="danger">Disabled</Badge>}
          {url.hasPassword && <Badge tone="neutral">Protected</Badge>}
        </div>
        {/* `break-all` because a hostile destination is often a very long URL with
            no spaces, which would otherwise blow out the layout. */}
        <p className="mt-0.5 truncate text-xs break-all text-muted dark:text-slate-400">
          {url.originalUrl}
        </p>
        <p className="mt-0.5 text-xs text-slate-400">
          {url.owner ? url.owner.email : 'anonymous'} · {exact.format(url.clickCount)} clicks
        </p>
      </div>

      <Button
        variant={url.isActive ? 'danger' : 'secondary'}
        onClick={() => {
          onModerate(url);
        }}
      >
        {url.isActive ? 'Ban' : 'Restore'}
      </Button>
    </div>
  );
}

/**
 * Confirmation step that also collects the reason.
 *
 * The reason is required by the API, and deliberately so: a disabled link with
 * no explanation is indistinguishable from one its owner paused, leaving the
 * next person no way to judge whether restoring it is safe. Asking for it here
 * doubles as the confirmation for an action that changes what the public sees.
 */
function ModerationPrompt({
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
    <Card className="border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30">
      <form onSubmit={submit} className="space-y-3">
        <div>
          <h3 className="font-semibold">
            {banning ? 'Ban' : 'Restore'} <span className="font-mono">/{url.shortCode}</span>
          </h3>
          <p className="text-xs break-all text-slate-600 dark:text-slate-400">{url.originalUrl}</p>
        </div>

        <Input
          label="Reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
          placeholder={banning ? 'e.g. phishing report #124' : 'e.g. report was incorrect'}
          hint="Recorded in the audit log with your account."
          required
          minLength={3}
        />

        {error && <ErrorMessage>{error}</ErrorMessage>}

        <div className="flex gap-2">
          <Button type="submit" variant={banning ? 'danger' : 'primary'} disabled={pending}>
            {pending ? 'Working…' : banning ? 'Ban link' : 'Restore link'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function Admin() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [moderating, setModerating] = useState<AdminUrlResponse | null>(null);

  const urls = useQuery({
    queryKey: ['admin', 'urls', { search, page }],
    queryFn: () => adminApi.listUrls({ search: search || undefined, page }),
    // Keeps the previous page on screen while the next loads, so the list does
    // not collapse to a spinner on every keystroke.
    placeholderData: keepPreviousData,
  });

  const moderate = useMutation({
    mutationFn: ({ url, reason }: { url: AdminUrlResponse; reason: string }) =>
      url.isActive ? adminApi.ban(url.id, reason) : adminApi.unban(url.id, reason),
    onSuccess: () => {
      setModerating(null);
      // Both the listing and the counters change, so invalidate the whole
      // admin subtree rather than guessing at individual keys.
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Admin</h1>
        <p className="text-sm text-muted dark:text-slate-400">
          Platform-wide activity and abuse moderation. Banning a link takes effect immediately.
        </p>
      </div>

      <StatsPanel />

      <Card>
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <h2 className="font-semibold">All links</h2>
          <div className="w-full sm:w-72">
            <Input
              label="Search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                // Any filter change invalidates the current page number.
                setPage(1);
              }}
              placeholder="Destination, code or title…"
              hint="Search matches the destination — how an abuse report usually arrives."
            />
          </div>
        </div>

        {moderating && (
          <div className="mb-4">
            <ModerationPrompt
              url={moderating}
              pending={moderate.isPending}
              error={moderate.isError ? 'Could not apply that change. Try again.' : null}
              onCancel={() => {
                setModerating(null);
                moderate.reset();
              }}
              onConfirm={(reason) => {
                moderate.mutate({ url: moderating, reason });
              }}
            />
          </div>
        )}

        {urls.isLoading && (
          <div className="flex justify-center py-10">
            <Spinner className="h-6 w-6 text-slate-400" />
          </div>
        )}

        {urls.isError && <ErrorMessage>Could not load links.</ErrorMessage>}

        {urls.data && urls.data.items.length === 0 && (
          <EmptyState title="No links found" description="Try a different search term." />
        )}

        {urls.data?.items.map((url) => (
          <UrlRow key={url.id} url={url} onModerate={setModerating} />
        ))}

        {urls.data && urls.data.meta.totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between text-sm">
            <Button
              variant="secondary"
              disabled={!urls.data.meta.hasPrev}
              onClick={() => {
                setPage((p) => p - 1);
              }}
            >
              Previous
            </Button>
            <span className="text-muted dark:text-slate-400">
              Page {urls.data.meta.page} of {urls.data.meta.totalPages}
            </span>
            <Button
              variant="secondary"
              disabled={!urls.data.meta.hasNext}
              onClick={() => {
                setPage((p) => p + 1);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
