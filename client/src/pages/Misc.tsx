/**
 * The password-unlock page and the 404.
 */

import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { publicApi } from '../api/endpoints.js';
import { ApiError } from '../api/client.js';
import { Button, ButtonLink, ErrorMessage, Icon, Input } from '../components/ui.js';

/**
 * What to tell a visitor whose unlock attempt failed.
 *
 * The page used to say "Incorrect password" for *every* failure, so a visitor
 * who was rate-limited kept retyping a correct password, and one whose link
 * had expired was told their password was wrong.
 */
export function unlockErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Could not reach Shortly. Check your connection.';
  switch (error.status) {
    case 401:
    case 403:
      return 'That password is not right. Please try again.';
    case 404:
      return 'This link does not exist.';
    case 410:
      return error.message || 'This link is no longer available.';
    case 429:
      return 'Too many attempts. Wait a minute, then try again.';
    default:
      return error.status >= 500
        ? 'Something went wrong on our side. Please try again.'
        : error.message;
  }
}

export function Unlock() {
  const { code = '' } = useParams();
  const [password, setPassword] = useState('');

  const unlock = useMutation({
    mutationFn: () => publicApi.unlock(code, password),
    onSuccess: (data) => {
      // `replace`, so Back returns to where the visitor came from rather than
      // to this form with a spent password in it.
      window.location.replace(data.originalUrl);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (password) unlock.mutate();
  };

  return (
    <div className="mx-auto max-w-md py-10 sm:py-16">
      <div className="bg-accent-soft text-accent flex h-12 w-12 items-center justify-center rounded-full">
        <Icon name="lock" className="h-6 w-6" />
      </div>
      <h1 className="mt-6 text-[32px] leading-tight font-extrabold">This link is protected</h1>
      <p className="text-muted mt-2 text-[17px]">
        Enter its password to continue to <span className="text-ink font-semibold">/{code}</span>.
      </p>

      <form onSubmit={handleSubmit} className="mt-8 space-y-4">
        <Input
          name="password"
          type="password"
          label="Password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          required
          autoFocus
          autoComplete="off"
        />
        <Button type="submit" size="lg" isLoading={unlock.isPending} className="w-full">
          Continue
        </Button>
        {unlock.isError && <ErrorMessage>{unlockErrorMessage(unlock.error)}</ErrorMessage>}
      </form>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="py-16 sm:py-24">
      <p className="font-display text-accent text-[clamp(96px,18vw,220px)] leading-none font-black tracking-[-0.05em]">
        404
      </p>
      <h1 className="mt-4 text-[32px] leading-tight font-extrabold">Nothing lives here</h1>
      <p className="text-muted mt-2 max-w-[48ch] text-[17px]">
        The page may have moved, or the address has a typo. If you followed a short link, it may
        have been deleted by its owner.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <ButtonLink to="/" size="lg">
          Go home
        </ButtonLink>
        <ButtonLink to="/dashboard" size="lg" variant="secondary">
          Your links
        </ButtonLink>
      </div>
    </div>
  );
}
