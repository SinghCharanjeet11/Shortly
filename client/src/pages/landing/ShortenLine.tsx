/**
 * The page's live thing: a working shortener in the hero.
 *
 * One field with the button beside it (stacked on a phone). Underneath, the
 * count of characters going in against the seven that come back, then either
 * example links to try or the result. Submitting calls the real API.
 */

import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SHORT_CODE_LENGTH, type UrlResponse } from '@shortly/shared';
import { urlsApi } from '../../api/endpoints.js';
import { ApiError } from '../../api/client.js';
import { useAuth } from '../../store/AuthContext.js';
import { Button, ErrorMessage, Icon } from '../../components/ui.js';
import { CopyButton } from '../../components/CopyButton.js';
import { displayUrl, withScheme } from '../../lib/linkStatus.js';

const PLACEHOLDER = 'Paste a long link here';

/** Three believable long links that refill the line. */
const EXAMPLES = [
  {
    label: 'A Wikipedia section',
    url: 'https://en.wikipedia.org/wiki/URL_shortening#Techniques',
  },
  {
    label: 'MDN on 302 Found',
    url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/302',
  },
  {
    label: 'A link with UTM tags',
    url: 'https://example.com/spring-sale/new-arrivals?utm_source=newsletter&utm_medium=email&utm_campaign=spring_launch',
  },
] as const;

export function ShortenLine() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const [result, setResult] = useState<UrlResponse | null>(null);

  const shorten = useMutation({
    mutationFn: (originalUrl: string) => urlsApi.create({ originalUrl }),
    onSuccess: (data) => {
      setResult(data);
      setUrl('');
      // A signed-in visitor's link lands in their dashboard list.
      if (user) void queryClient.invalidateQueries({ queryKey: ['urls'] });
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = withScheme(url);
    if (value) shorten.mutate(value);
  };

  const error = shorten.error;
  const fieldError = error instanceof ApiError ? error.fieldError('originalUrl') : undefined;
  const length = withScheme(url).length;

  return (
    <div>
      <form onSubmit={handleSubmit} noValidate>
        <div
          data-ui
          className="bg-surface border-line-strong focus-within:border-accent flex flex-col gap-2 rounded-[22px] border p-2 transition-colors sm:flex-row sm:items-center sm:rounded-full"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3 px-3 sm:pl-4">
            <Icon name="link" className="text-muted h-5 w-5 shrink-0" />
            <input
              ref={inputRef}
              id="shorten-input"
              name="url"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (shorten.isError) shorten.reset();
              }}
              placeholder={PLACEHOLDER}
              // A placeholder is not a label: it disappears on input and is not
              // reliably announced.
              aria-label="Destination URL"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby="shorten-count"
              className="placeholder:text-muted/70 h-12 w-full min-w-0 bg-transparent text-[17px] outline-none focus-visible:outline-none"
            />
          </div>
          <Button type="submit" size="lg" isLoading={shorten.isPending} className="shrink-0">
            Shorten URL
            <Icon name="arrowRight" />
          </Button>
        </div>

        <p id="shorten-count" className="text-muted tnum mt-3 px-2 text-[15px]" aria-live="polite">
          {length > 0 ? (
            <>
              <span className="text-ink font-semibold">{length} characters</span> in.{' '}
              <span className="text-ink font-semibold">{SHORT_CODE_LENGTH}</span> come back, after
              the domain.
            </>
          ) : (
            <>Free, and you do not need an account.</>
          )}
        </p>

        {error && (
          <div className="mt-4">
            <ErrorMessage>
              {fieldError ??
                (error instanceof ApiError
                  ? error.message
                  : 'Something went wrong. Please try again.')}
            </ErrorMessage>
          </div>
        )}
      </form>

      {result ? (
        <ShortenResult result={result} signedIn={Boolean(user)} />
      ) : (
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 px-2 text-[15px]">
          <span className="text-muted">Try one:</span>
          {EXAMPLES.map((example) => (
            <button
              key={example.url}
              type="button"
              onClick={() => {
                setUrl(example.url);
                inputRef.current?.focus();
              }}
              className="text-ink decoration-line-strong hover:decoration-accent font-semibold underline decoration-2 underline-offset-4 transition-colors"
            >
              {example.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ShortenResult({ result, signedIn }: { result: UrlResponse; signedIn: boolean }) {
  return (
    <div
      data-ui
      className="bg-surface border-line mt-5 grid gap-5 rounded-2xl border p-5 sm:p-6"
      // Announced when it appears, so a screen-reader user knows it worked.
      role="status"
    >
      <div className="min-w-0">
        <p className="text-ok-ink flex items-center gap-2 text-sm font-semibold">
          <Icon name="check" />
          Your short link is ready
        </p>
        <a
          href={result.shortUrl}
          target="_blank"
          rel="noreferrer"
          className="font-display mt-2 block truncate text-[clamp(24px,2.4vw,32px)] font-extrabold tracking-[-0.02em] hover:underline"
        >
          {displayUrl(result.shortUrl)}
        </a>
        <div className="mt-4 flex flex-wrap gap-2">
          <CopyButton value={result.shortUrl} variant="primary" />
          <a
            href={result.shortUrl}
            target="_blank"
            rel="noreferrer"
            className="bg-sunken hover:bg-line inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors"
          >
            Open
            <Icon name="arrowUpRight" />
          </a>
        </div>
      </div>

      <dl className="bg-sunken grid content-start gap-3 rounded-xl p-4 text-sm">
        <div className="min-w-0">
          <dt className="text-muted">Goes to</dt>
          <dd className="truncate font-medium" title={result.originalUrl}>
            {result.originalUrl}
          </dd>
        </div>
        <div className="flex gap-8">
          <div>
            <dt className="text-muted">Characters</dt>
            <dd className="tnum font-medium">
              {result.originalUrl.length} → {result.shortUrl.length}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Created</dt>
            <dd className="font-medium">
              {new Date(result.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </dd>
          </div>
        </div>
      </dl>

      <p className="text-muted text-[15px]">
        {signedIn ? (
          <>
            Saved to{' '}
            <Link to="/dashboard" className="text-ink font-semibold underline underline-offset-4">
              your links
            </Link>
            , where you can edit it and watch the clicks arrive.
          </>
        ) : (
          <>
            <Link to="/register" className="text-ink font-semibold underline underline-offset-4">
              Create a free account
            </Link>{' '}
            to keep this link, change where it goes, and see who opens it.
          </>
        )}
      </p>
    </div>
  );
}
