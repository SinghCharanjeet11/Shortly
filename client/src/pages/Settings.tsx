/**
 * Settings: the account, API keys, your data, and deleting the account.
 *
 * One column of panels in the order people need them: the frequent things
 * first, the irreversible one last and set apart.
 */

import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MIN_PASSWORD_LENGTH } from '@shortly/shared';
import { authApi, keysApi } from '../api/endpoints.js';
import { ApiError, saveBlob } from '../api/client.js';
import { useAuth } from '../store/AuthContext.js';
import {
  Badge,
  Button,
  Card,
  ConfirmButton,
  ErrorMessage,
  Icon,
  Input,
  Loading,
  PageHeader,
  PanelHeader,
  SuccessNote,
} from '../components/ui.js';
import { CopyButton } from '../components/CopyButton.js';
import { formatRelative } from '../lib/linkStatus.js';

// ---------------------------------------------------------------------------
// Password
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
    <Card as="section" aria-labelledby="password-heading">
      <PanelHeader
        id="password-heading"
        title="Password"
        description="Changing it signs you out on every other device."
      />
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="sm:max-w-[calc(50%-0.5rem)]">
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
        </div>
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
            hint="8 or more characters, with upper and lower case and a number."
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
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" isLoading={change.isPending} disabled={mismatch}>
            Change password
          </Button>
          {done && <SuccessNote>Password changed</SuccessNote>}
        </div>
        {error && !error.details?.length && <ErrorMessage>{error.message}</ErrorMessage>}
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

function ApiKeysCard() {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  /**
   * The plaintext key, held only until the user leaves the page. The server
   * returns it exactly once and stores only its hash, so this is the single
   * moment it can be copied. Deliberately not persisted anywhere.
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
    <Card as="section" aria-labelledby="api-keys-heading">
      <PanelHeader
        id="api-keys-heading"
        title="API keys"
        description={
          <>
            Create and manage links from a script. Send the key as{' '}
            <code className="bg-sunken rounded px-1.5 py-0.5 text-[13px]">
              Authorization: Bearer
            </code>
            . Reference in the{' '}
            <a href="/api/docs" className="text-ink font-semibold underline underline-offset-4">
              API docs
            </a>
            .
          </>
        }
      />

      {newKey && (
        <div className="bg-warn-bg text-warn-ink mb-5 rounded-lg p-4">
          <p className="font-semibold">Copy your key now</p>
          <p className="mt-0.5 text-sm">
            This is the only time it is shown. Only a hash is stored, so it cannot be recovered.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="bg-surface text-ink min-w-0 flex-1 truncate rounded-lg px-3 py-2.5 text-sm">
              {newKey}
            </code>
            <CopyButton value={newKey} variant="primary" />
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-warn-ink mt-2 -ml-3"
            onClick={() => {
              setNewKey(null);
            }}
          >
            I have saved it
          </Button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <Input
            name="keyName"
            label="Name a new key"
            placeholder="e.g. Deploy script"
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

      <div className="mt-6">
        {keys.isPending ? (
          <Loading label="Loading keys" className="py-8" />
        ) : keys.isError ? (
          <ErrorMessage>Could not load your keys.</ErrorMessage>
        ) : keys.data.length === 0 ? (
          <p className="text-muted border-line rounded-lg border border-dashed px-4 py-6 text-center text-sm">
            No keys yet. A key you create appears here, with when it was last used.
          </p>
        ) : (
          <ul className="divide-line border-line divide-y border-t">
            {keys.data.map((key) => (
              <li key={key.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{key.name}</span>
                    {key.revokedAt && <Badge tone="danger">Revoked</Badge>}
                  </div>
                  <p className="text-muted text-[13px]">
                    <code>{key.keyPrefix}…</code> · created {formatRelative(key.createdAt)}
                    {key.lastUsedAt
                      ? ` · last used ${formatRelative(key.lastUsedAt)}`
                      : ' · never used'}
                  </p>
                </div>
                {!key.revokedAt && (
                  <ConfirmButton
                    confirmLabel="Revoke now?"
                    aria-label={`Revoke key ${key.name}`}
                    isLoading={revoke.isPending && revoke.variables === key.id}
                    onConfirm={() => {
                      revoke.mutate(key.id);
                    }}
                  >
                    Revoke
                  </ConfirmButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Your data
// ---------------------------------------------------------------------------

function YourDataCard() {
  const download = useMutation({
    mutationFn: async () => {
      const blob = await authApi.exportAccount();
      saveBlob(blob, `shortly-export-${new Date().toISOString().slice(0, 10)}.json`);
    },
  });

  return (
    <Card as="section" aria-labelledby="data-heading">
      <PanelHeader
        id="data-heading"
        title="Your data"
        description="Everything held about your account as one JSON file: your profile, every link including deleted ones, your sessions and API keys. Passwords and keys are never included."
      />
      <Button
        variant="secondary"
        isLoading={download.isPending}
        onClick={() => {
          download.mutate();
        }}
      >
        <Icon name="download" />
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

// ---------------------------------------------------------------------------
// Delete account
// ---------------------------------------------------------------------------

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
   * Typing a word, not just clicking, because this cannot be undone. A
   * misclick is easy; typing DELETE by accident is not.
   */
  const confirmed = confirmText.trim().toUpperCase() === 'DELETE';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (confirmed && password) remove.mutate();
  };

  return (
    <section
      aria-labelledby="delete-heading"
      className="border-bad/40 bg-surface rounded-xl border p-5"
    >
      <PanelHeader
        id="delete-heading"
        title="Delete account"
        description="Deletes your account, every link you own and all of their analytics. Your links stop working at once. This cannot be undone."
      />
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
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function Settings() {
  const { user } = useAuth();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Settings"
        description={user ? `Signed in as ${user.name}, ${user.email}` : undefined}
      />
      <ChangePasswordCard />
      <ApiKeysCard />
      <YourDataCard />
      <DeleteAccountCard />
    </div>
  );
}
