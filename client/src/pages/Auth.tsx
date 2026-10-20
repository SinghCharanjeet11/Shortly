/**
 * Sign in and sign up.
 *
 * Both share one component: the forms differ by a single field and the endpoint
 * called, so two near-identical files would be duplication that drifts apart.
 */

import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../store/AuthContext.js';
import { ApiError } from '../api/client.js';
import { Button, Card, ErrorMessage, Input, Spinner } from '../components/ui.js';

interface AuthPageProps {
  mode: 'login' | 'register';
}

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

  // Wait for the session-restore attempt before deciding — rendering the form
  // first would flash it at an already-signed-in user.
  if (isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-8 w-8 text-slate-400" />
      </div>
    );
  }

  if (user) {
    /**
     * Return the user where they were headed before being asked to sign in,
     * falling back to the dashboard. `ProtectedRoute` records that in
     * `location.state`.
     */
    const from = (location.state as { from?: string } | null)?.from ?? '/dashboard';
    return <Navigate to={from} replace />;
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    const action = isRegister ? register({ email, password, name }) : login({ email, password });

    void action
      .then(() => {
        // React Router 7 returns a promise from `navigate`.
        void navigate('/dashboard');
      })
      .catch((err: unknown) => {
        setError(
          err instanceof ApiError ? err : new ApiError('UNKNOWN', 'Something went wrong', 0),
        );
      })
      .finally(() => {
        setIsSubmitting(false);
      });
  };

  return (
    <div className="mx-auto max-w-md py-8">
      <Card className="space-y-6">
        <div className="space-y-1 text-center">
          <h1 className="text-2xl font-bold">
            {isRegister ? 'Create an account' : 'Welcome back'}
          </h1>
          <p className="text-sm text-muted dark:text-slate-400">
            {isRegister ? 'Save your links and see who clicks them.' : 'Sign in to your dashboard.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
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
            hint={isRegister ? 'At least 8 characters, with a number and mixed case.' : undefined}
            required
            // Tells a password manager whether to offer a saved credential or
            // generate a new one.
            autoComplete={isRegister ? 'new-password' : 'current-password'}
          />

          <Button type="submit" isLoading={isSubmitting} className="w-full">
            {isRegister ? 'Create account' : 'Sign in'}
          </Button>

          {/* Only show the top-level message when it is not already attached to
              a specific field, to avoid saying the same thing twice. */}
          {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
        </form>

        <p className="text-center text-sm text-slate-600 dark:text-slate-400">
          {isRegister ? (
            <>
              Already have an account?{' '}
              <Link
                to="/login"
                className="text-brand-600 dark:text-brand-300 font-medium hover:underline"
              >
                Sign in
              </Link>
            </>
          ) : (
            <>
              New to Shortly?{' '}
              <Link
                to="/register"
                className="text-brand-600 dark:text-brand-300 font-medium hover:underline"
              >
                Create an account
              </Link>
            </>
          )}
        </p>
      </Card>
    </div>
  );
}
