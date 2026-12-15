/**
 * Sign in and sign up.
 *
 * One component: the forms differ by a single field and the endpoint called,
 * so two near-identical files would be duplication that drifts.
 */

import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../store/AuthContext.js';
import { ApiError } from '../api/client.js';
import { Button, ErrorMessage, Input, Loading } from '../components/ui.js';

interface AuthPageProps {
  mode: 'login' | 'register';
}

const BENEFITS = [
  ['Keep every link', 'Anonymous links work, but only an account can find them again.'],
  [
    'Change where they go',
    'Edit the destination, the code, an expiry or a password after sharing.',
  ],
  [
    'See who opens them',
    'Clicks over time, countries, referrers and devices, with bots set aside.',
  ],
] as const;

export function AuthPage({ mode }: AuthPageProps) {
  const { user, isLoading, login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isRegister = mode === 'register';
  /** Where `RequireUser` was sending them before it asked them to sign in. */
  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard';

  // Wait for the session restore, so the form never flashes at a signed-in user.
  if (isLoading) return <Loading label="Restoring your session" className="py-24" />;
  if (user) return <Navigate to={from} replace />;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    const action = isRegister ? register({ email, password, name }) : login({ email, password });

    void action
      .then(() => {
        void navigate(from, { replace: true });
      })
      .catch((err: unknown) => {
        setError(
          err instanceof ApiError
            ? err
            : new ApiError('UNKNOWN', 'Could not reach Shortly. Check your connection.', 0),
        );
      })
      .finally(() => {
        setIsSubmitting(false);
      });
  };

  return (
    <div className="grid gap-12 py-8 sm:py-14 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] lg:gap-20">
      <div>
        <h1 className="text-[32px] leading-tight font-extrabold sm:text-[36px]">
          {isRegister ? 'Create your account' : 'Welcome back'}
        </h1>
        <p className="text-muted mt-2 text-[17px]">
          {isRegister
            ? 'Free. Your email and a password are all it takes.'
            : 'Sign in to your links and their clicks.'}
        </p>

        <form onSubmit={handleSubmit} className="mt-8 space-y-4" noValidate={false}>
          {isRegister && (
            <Input
              name="name"
              label="Name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              error={error?.fieldError('name')}
              required
              autoComplete="name"
            />
          )}

          <Input
            name="email"
            type="email"
            label="Email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            error={error?.fieldError('email')}
            required
            autoComplete="email"
          />

          <Input
            name="password"
            type="password"
            label="Password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            error={error?.fieldError('password')}
            hint={
              isRegister
                ? '8 or more characters, with upper and lower case and a number.'
                : undefined
            }
            required
            // Tells a password manager whether to offer a saved credential or
            // generate a new one.
            autoComplete={isRegister ? 'new-password' : 'current-password'}
          />

          <Button type="submit" size="lg" isLoading={isSubmitting} className="w-full">
            {isRegister ? 'Create account' : 'Sign in'}
          </Button>

          {/* Only when the message is not already attached to a field. */}
          {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
        </form>

        <p className="text-muted mt-6 text-[15px]">
          {isRegister ? 'Already have an account? ' : 'New to Shortly? '}
          <Link
            to={isRegister ? '/login' : '/register'}
            state={location.state as { from?: string } | null}
            className="text-ink font-semibold underline underline-offset-4"
          >
            {isRegister ? 'Sign in' : 'Create an account'}
          </Link>
        </p>
      </div>

      {/* What the account is for, beside the form rather than in the way of it. */}
      <aside
        aria-labelledby="benefits-heading"
        className="bg-accent text-on-accent rounded-2xl p-8 sm:p-10"
      >
        <h2 id="benefits-heading" className="text-[26px] leading-tight font-extrabold">
          What an account gives you
        </h2>
        <ul className="mt-8 space-y-7">
          {BENEFITS.map(([title, body]) => (
            <li key={title}>
              <p className="font-display text-[22px] leading-tight font-extrabold tracking-[-0.02em]">
                {title}
              </p>
              <p className="mt-1 max-w-[46ch] text-[16px] opacity-85">{body}</p>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
