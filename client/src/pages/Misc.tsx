/**
 * Settings (API keys), the password-unlock page, and 404.
 */

import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keysApi, publicApi } from '../api/endpoints.js';
import { ApiError } from '../api/client.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Input, Spinner } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';

// ---------------------------------------------------------------------------
// Settings — API keys
// ---------------------------------------------------------------------------

export function Settings() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  /**
   * The plaintext key, held only until the user navigates away.
   *
   * The server returns it exactly once — only its hash is stored — so this is
   * the single moment it can be copied. Deliberately not persisted anywhere.
   */
  const [newKey, setNewKey] = useState<string | null>(null);

  const keys = useQuery({ queryKey: ['keys'], queryFn: () => keysApi.list() });

  const create = useMutation({
    mutationFn: () => keysApi.create(name.trim()),
    onSuccess: (data) => {
      setNewKey(data.key);
      setName('');
      void queryClient.invalidateQueries({ queryKey: ['keys'] });
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => keysApi.revoke(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['keys'] });
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) create.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">API keys</h1>
        <p className="text-sm text-slate-500">
          Use a key to create and manage links from a script or another service.
        </p>
      </div>

      {newKey && (
        <Card className="border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950">
          <p className="font-medium">Copy your key now</p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            This is the only time it will be shown. We store only a hash, so it cannot be recovered.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <code className="flex-1 truncate rounded-lg bg-white px-3 py-2 font-mono text-sm dark:bg-slate-900">
              {newKey}
            </code>
            <CopyButton value={newKey} />
          </div>
          <Button
            variant="ghost"
            className="mt-3"
            onClick={() => {
              setNewKey(null);
            }}
          >
            I've saved it
          </Button>
        </Card>
      )}

      <Card>
        <form onSubmit={handleSubmit} className="flex items-end gap-3">
          <div className="flex-1">
            <Input
              name="keyName"
              label="Create a new key"
              placeholder="e.g. CI pipeline"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              error={create.error instanceof ApiError ? create.error.fieldError('name') : undefined}
              required
            />
          </div>
          <Button type="submit" isLoading={create.isPending}>
            Create key
          </Button>
        </form>
      </Card>

      <Card>
        <h2 className="mb-4 font-semibold">Your keys</h2>
        {keys.isPending ? (
          <div className="flex justify-center py-8">
            <Spinner className="h-6 w-6 text-slate-400" />
          </div>
        ) : keys.isError ? (
          <ErrorMessage>Could not load your keys.</ErrorMessage>
        ) : keys.data.length === 0 ? (
          <EmptyState title="No API keys" description="Create one above to use the API directly." />
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {keys.data.map((key) => (
              <li key={key.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{key.name}</span>
                    {key.revokedAt && <Badge tone="danger">Revoked</Badge>}
                  </div>
                  <p className="font-mono text-sm text-slate-500">{key.keyPrefix}…</p>
                  <p className="text-xs text-slate-400">
                    Created {new Date(key.createdAt).toLocaleDateString()}
                    {key.lastUsedAt && ` · last used ${new Date(key.lastUsedAt).toLocaleString()}`}
                  </p>
                </div>
                {!key.revokedAt && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (window.confirm(`Revoke "${key.name}"? This takes effect immediately.`)) {
                        revoke.mutate(key.id);
                      }
                    }}
                    aria-label={`Revoke key ${key.name}`}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unlock — password-protected links
// ---------------------------------------------------------------------------

export function Unlock() {
  const { code = '' } = useParams();
  const [password, setPassword] = useState('');

  const unlock = useMutation({
    mutationFn: () => publicApi.unlock(code, password),
    onSuccess: (data) => {
      /**
       * `replace` rather than a push, so the browser Back button returns to
       * wherever the user came from rather than bouncing them onto this form
       * again with an already-consumed password in state.
       */
      window.location.replace(data.originalUrl);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (password) unlock.mutate();
  };

  return (
    <div className="mx-auto max-w-md py-12">
      <Card className="space-y-5">
        <div className="space-y-1 text-center">
          <div className="text-3xl">🔒</div>
          <h1 className="text-xl font-bold">This link is protected</h1>
          <p className="text-sm text-slate-500">
            Enter the password to continue to <span className="font-mono">/{code}</span>.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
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
          <Button type="submit" isLoading={unlock.isPending} className="w-full">
            Continue
          </Button>

          {unlock.isError && (
            <ErrorMessage>
              {unlock.error instanceof ApiError && unlock.error.status === 404
                ? 'This link does not exist.'
                : 'Incorrect password. Please try again.'}
            </ErrorMessage>
          )}
        </form>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 404
// ---------------------------------------------------------------------------

export function NotFound() {
  return (
    <EmptyState
      title="Page not found"
      description="The page you are looking for does not exist."
      action={
        <Link to="/">
          <Button>Go home</Button>
        </Link>
      }
    />
  );
}
