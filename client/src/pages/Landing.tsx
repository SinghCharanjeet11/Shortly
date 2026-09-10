/**
 * Landing page — shorten a URL without an account.
 *
 * Anonymous shortening is the product's front door: no signup wall between a
 * visitor and the thing they came to do. The account pitch comes *after* they
 * have a working link, when saving it is obviously useful.
 *
 * Layout follows the design reference in `assets/reference/`: a centred hero on
 * a warm cream canvas, one prominent input, four pastel feature tiles, and a
 * result panel that appears in place once a link exists.
 */

import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import type { UrlResponse } from '@shortly/shared';
import { urlsApi } from '../api/endpoints.js';
import { ApiError } from '../api/client.js';
import { useAuth } from '../store/AuthContext.js';
import { Button, ErrorMessage } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';

/**
 * The four feature tiles.
 *
 * Data rather than markup, so the row stays a single `map` — adding a fifth is
 * one line instead of a copy-paste of nested divs.
 */
const FEATURES = [
  {
    tile: 'bg-tile-sage',
    title: 'Custom aliases',
    body: 'Create branded short links',
    icon: (
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    ),
  },
  {
    tile: 'bg-tile-amber',
    title: 'Real-time analytics',
    body: 'Track clicks and audience insights',
    icon: <path d="M4 20V10M10 20V4M16 20v-6M22 20H2" />,
  },
  {
    tile: 'bg-tile-peach',
    title: 'Secure & reliable',
    body: 'Safe redirects, SSRF-protected',
    icon: <path d="M12 3l8 3v6c0 5-3.4 8.3-8 9-4.6-.7-8-4-8-9V6l8-3z" />,
  },
  {
    tile: 'bg-tile-mint',
    title: 'Lightning fast',
    body: 'Instant redirects, every time',
    icon: <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />,
  },
] as const;

export function Landing() {
  const { user } = useAuth();
  const [url, setUrl] = useState('');
  const [result, setResult] = useState<UrlResponse | null>(null);

  const shorten = useMutation({
    mutationFn: (originalUrl: string) => urlsApi.create({ originalUrl }),
    onSuccess: (data) => {
      setResult(data);
      setUrl('');
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim()) shorten.mutate(url.trim());
  };

  const error = shorten.error;
  const fieldError = error instanceof ApiError ? error.fieldError('originalUrl') : undefined;

  return (
    <div className="relative">
      {/*
        Decorative background blobs, standing in for the reference's photographic
        plants — there are no image assets in the repo, so these approximate the
        soft organic shapes behind them.

        `aria-hidden` and `pointer-events-none`: they convey nothing, and must
        never intercept a click meant for the form above them.
      */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="bg-brand-100/60 absolute -top-24 -left-32 h-80 w-80 rounded-full blur-3xl dark:opacity-10" />
        <div className="bg-tile-amber/50 absolute top-40 -right-32 h-96 w-96 rounded-full blur-3xl dark:opacity-10" />
      </div>

      <div className="relative mx-auto max-w-4xl px-4 py-10 text-center">
        {/* Eyebrow pill */}
        <span className="bg-brand-100 text-brand-700 dark:bg-brand-700/30 dark:text-brand-300 inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
            <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
          </svg>
          Fast. Simple. Powerful.
        </span>

        <h1 className="mt-6 text-5xl leading-[1.05] font-bold tracking-tight sm:text-6xl">
          Shorten <span className="text-brand-700 dark:text-brand-300">links.</span>
          <br />
          Share anywhere.
        </h1>

        <p className="text-muted mx-auto mt-5 max-w-xl text-lg dark:text-slate-400">
          Create short links, track clicks, and grow your audience with powerful analytics.
        </p>

        {/*
          The shorten bar.
          One rounded container holding icon, input and button, rather than a
          stacked label/field/button — it is the single action this page exists
          for, so it should read as one object.
        */}
        <form onSubmit={handleSubmit} className="mt-10">
          <div className="bg-surface flex items-center gap-3 rounded-2xl p-2 shadow-sm ring-1 ring-black/5 dark:bg-slate-900 dark:ring-white/10">
            <span
              className="bg-brand-50 text-brand-700 dark:bg-brand-700/20 dark:text-brand-300 ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
                <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              </svg>
            </span>

            <input
              name="url"
              type="url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
              }}
              placeholder="Paste your long URL here..."
              required
              autoFocus
              // A visible placeholder is not a label — it disappears on focus and
              // is not announced. Screen readers need this.
              aria-label="Destination URL"
              aria-invalid={fieldError ? true : undefined}
              className="placeholder:text-muted/70 min-w-0 flex-1 bg-transparent text-base outline-none"
            />

            <Button type="submit" isLoading={shorten.isPending} className="shrink-0 px-6 py-3">
              Shorten URL
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M5 12h13M13 6l6 6-6 6" />
              </svg>
            </Button>
          </div>

          {error && (
            <div className="mt-3 text-left">
              <ErrorMessage>
                {fieldError ??
                  (error instanceof ApiError
                    ? error.message
                    : 'Something went wrong. Please try again.')}
              </ErrorMessage>
            </div>
          )}
        </form>

        {/* Feature tiles */}
        <div id="features" className="mt-12 grid gap-6 text-left sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((feature) => (
            <div key={feature.title} className="flex items-start gap-3">
              <span
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${feature.tile} text-ink/80`}
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-5 w-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {feature.icon}
                </svg>
              </span>
              <div>
                <h2 className="text-sm font-semibold">{feature.title}</h2>
                <p className="text-muted mt-0.5 text-sm dark:text-slate-400">{feature.body}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Result panel — appears in place once a link exists */}
        {result && (
          <div
            id="result"
            className="bg-surface mt-12 rounded-3xl p-6 text-left shadow-sm ring-1 ring-black/5 dark:bg-slate-900 dark:ring-white/10"
          >
            <div className="grid gap-6 md:grid-cols-[1fr_auto_1fr] md:items-center">
              <div>
                <p className="text-brand-700 dark:text-brand-300 flex items-center gap-2 font-semibold">
                  <svg
                    viewBox="0 0 24 24"
                    className="bg-brand-700 h-6 w-6 shrink-0 rounded-full p-1 text-white"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12l5 5L19 7" />
                  </svg>
                  Your shortened link is ready!
                </p>

                <div className="bg-brand-50 dark:bg-brand-700/20 mt-4 flex items-center gap-3 rounded-2xl p-2 pl-4">
                  <a
                    href={result.shortUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate text-lg font-semibold hover:underline"
                  >
                    {result.shortUrl.replace(/^https?:\/\//, '')}
                  </a>
                  <CopyButton value={result.shortUrl} />
                </div>
              </div>

              {/* Vertical rule on wide screens only; it would be clutter stacked. */}
              <div
                className="hidden h-24 w-px bg-slate-200 md:block dark:bg-slate-700"
                aria-hidden="true"
              />

              <dl className="space-y-3 text-sm">
                <div>
                  <dt className="text-muted dark:text-slate-400">Original URL</dt>
                  <dd className="truncate font-medium" title={result.originalUrl}>
                    {result.originalUrl}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted dark:text-slate-400">Created</dt>
                  <dd className="font-medium">{new Date(result.createdAt).toLocaleString()}</dd>
                </div>
              </dl>
            </div>

            {!user && (
              <p className="text-muted mt-5 border-t border-slate-200 pt-5 text-sm dark:border-slate-800 dark:text-slate-400">
                <Link
                  to="/register"
                  className="text-brand-700 dark:text-brand-300 font-semibold hover:underline"
                >
                  Create a free account
                </Link>{' '}
                to keep this link, edit it, and see who clicks it.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
