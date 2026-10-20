/**
 * Settings (account, API keys, data), the password-unlock page, and 404.
 */

import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MIN_PASSWORD_LENGTH } from '@shortly/shared';
import { authApi, keysApi, publicApi } from '../api/endpoints.js';
import { ApiError, saveBlob } from '../api/client.js';
import { useAuth } from '../store/AuthContext.js';
import { Badge, Button, Card, EmptyState, ErrorMessage, Input, Spinner } from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';

// ---------------------------------------------------------------------------
// Settings — account
// ---------------------------------------------------------------------------

function ChangePasswordCard() {
  const { changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);

  const change = useMutation({
    mutationFn: () => changePassword({ currentPassword, newPassword }),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      setDone(true);
    },
  });

  const error = change.error instanceof ApiError ? change.error : null;
  // Checked here rather than on the server: the confirmation field exists only
  // to catch a typo, and a typo is the user's to see before anything is sent.
  const mismatch = confirm !== '' && confirm !== newPassword;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setDone(false);
    if (!mismatch) change.mutate();
  };

  return (
    <Card>
      <h2 className="font-semibold">Change password</h2>
      <p className="mt-1 mb-4 text-sm text-muted dark:text-slate-400">
        Every other device you are signed in on will be signed out.
      </p>
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          name="currentPassword"
          type="password"
          label="Current password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => {
            setCurrentPassword(e.target.value);
          }}
          error={error?.fieldError('currentPassword')}
          required
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name="newPassword"
            type="password"
            label="New password"
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
            }}
            error={error?.fieldError('newPassword')}
            hint="At least 8 characters, with upper and lower case letters and a number."
            required
          />
          <Input
            name="confirmPassword"
            type="password"
            label="Confirm new password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => {
              setConfirm(e.target.value);
            }}
            error={mismatch ? 'Passwords do not match' : undefined}
            required
          />
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" isLoading={change.isPending} disabled={mismatch}>
            Change password
          </Button>
          {done && (
            <span role="status" className="text-sm text-green-700 dark:text-green-400">
              Password changed
            </span>
          )}
        </div>
        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

function YourDataCard() {
  const download = useMutation({
    mutationFn: async () => {
      const blob = await authApi.exportAccount();
      saveBlob(blob, `shortly-export-${new Date().toISOString().slice(0, 10)}.json`);
    },
  });

  return (
    <Card>
      <h2 className="font-semibold">Your data</h2>
      <p className="mt-1 mb-4 text-sm text-muted dark:text-slate-400">
        Download everything we hold about your account as a JSON file: your profile, every link
        (including deleted ones), your sessions and API keys. Passwords and keys are never included.
      </p>
      <Button
        variant="secondary"
        isLoading={download.isPending}
        onClick={() => {
          download.mutate();
        }}
      >
        Download my data
      </Button>
      {download.isError && (
        <div className="mt-3">
          <ErrorMessage>Could not prepare your export. Please try again.</ErrorMessage>
        </div>
      )}
    </Card>
  );
}

function DeleteAccountCard() {
  const { deleteAccount } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');

  const remove = useMutation({
    mutationFn: () =>
      deleteAccount(password, () => {
        void navigate('/', { replace: true });
      }),
  });

  const error = remove.error instanceof ApiError ? remove.error : null;
  /**
   * Typing a word, not just clicking a button, because this cannot be undone.
   * A misclick on a confirm() dialog is easy; typing DELETE by accident is not.
   */
  const confirmed = confirmText.trim().toUpperCase() === 'DELETE';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (confirmed && password) remove.mutate();
  };

  return (
    <Card className="border-red-200 dark:border-red-900">
      <h2 className="font-semibold text-red-700 dark:text-red-400">Delete account</h2>
      <p className="mt-1 mb-4 text-sm text-muted dark:text-slate-400">
        Permanently deletes your account, every link you own and all of their analytics. Your links
        stop working immediately. This cannot be undone.
      </p>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name="deletePassword"
            type="password"
            label="Your password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            error={error?.fieldError('password')}
            required
          />
          <Input
            name="deleteConfirm"
            label='Type "DELETE" to confirm'
            autoComplete="off"
            value={confirmText}
            onChange={(e) => {
              setConfirmText(e.target.value);
            }}
            required
          />
        </div>
        <Button
          type="submit"
          variant="danger"
          isLoading={remove.isPending}
          disabled={!confirmed || !password}
        >
          Delete my account
        </Button>
        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Settings — page
// ---------------------------------------------------------------------------

export function Settings() {
  const { user } = useAuth();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        {user && (
          <p className="text-sm text-muted dark:text-slate-400">
            Signed in as {user.name} ({user.email})
          </p>
        )}
      </div>

      <ChangePasswordCard />
      <ApiKeysSection />
      <YourDataCard />
      <DeleteAccountCard />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings — API keys
// ---------------------------------------------------------------------------

function ApiKeysSection() {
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
    <section className="space-y-4" aria-labelledby="api-keys-heading">
      <div>
        <h2 id="api-keys-heading" className="text-lg font-semibold">
          API keys
        </h2>
        <p className="text-sm text-muted dark:text-slate-400">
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
                  <p className="font-mono text-sm text-muted dark:text-slate-400">
                    {key.keyPrefix}…
                  </p>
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
    </section>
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
          <p className="text-sm text-muted dark:text-slate-400">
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
