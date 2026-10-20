/**
 * Authentication state.
 *
 * Holds the current user and drives the login/register/logout transitions. The
 * access token itself lives in `api/client.ts`, deliberately outside React —
 * it is not render state, and putting it in a context would risk it landing in
 * a devtools snapshot or a serialised error report.
 */

import {
  createContext,
  startTransition,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { ChangePasswordInput, LoginInput, PublicUser, RegisterInput } from '@shortly/shared';
import { authApi } from '../api/endpoints.js';
import { setAccessToken, setSessionEndedHandler } from '../api/client.js';

interface AuthContextValue {
  user: PublicUser | null;
  /** True until the initial session-restore attempt finishes. */
  isLoading: boolean;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  /** Changes the password; this tab is handed the fresh session it returns. */
  changePassword: (input: ChangePasswordInput) => Promise<void>;
  /**
   * Erases the account, then signs out locally. Irreversible.
   *
   * `beforeSignOut` runs inside the same transition as the sign-out, so a
   * navigation made there commits together with clearing the user. React
   * Router performs navigations in `startTransition`; a plain `setUser(null)`
   * outranks that, so the protected route would see the user vanish while the
   * URL was still /settings and redirect to /login instead.
   */
  deleteAccount: (password: string, beforeSignOut?: () => void) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  /**
   * Restores a session on boot.
   *
   * The access token is memory-only, so a page refresh loses it. The httpOnly
   * refresh cookie survives, and exchanging it here is what keeps users signed
   * in across reloads without any credential being readable by script.
   *
   * A failure is the normal "not signed in" case, not an error worth showing.
   */
  useEffect(() => {
    let cancelled = false;

    /**
     * Skip the round trip when there is plainly no session.
     *
     * The refresh cookie is httpOnly and invisible here, so the server sets a
     * readable `shortly_session` hint beside it. Without the hint, refreshing
     * could only return 401 — and for an anonymous visitor that would be a
     * wasted request and a console error on every first page load. The hint
     * grants nothing; with it present, the real cookie still decides.
     */
    if (!document.cookie.split('; ').some((c) => c.startsWith('shortly_session='))) {
      setIsLoading(false);
      return;
    }

    authApi
      .refresh()
      .then((auth) => {
        if (cancelled) return;
        setAccessToken(auth.accessToken);
        setUser(auth.user);
      })
      .catch(() => {
        // No valid cookie — proceed as an anonymous visitor.
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Clears local state when the API reports the session is unrecoverable.
   *
   * This fires when a refresh fails — including after the server detects token
   * reuse and revokes every session. The UI must follow the server's decision
   * rather than keep showing a signed-in shell.
   */
  useEffect(() => {
    setSessionEndedHandler(() => {
      setAccessToken(null);
      setUser(null);
    });
  }, []);

  const login = useCallback(async (input: LoginInput) => {
    const auth = await authApi.login(input);
    setAccessToken(auth.accessToken);
    setUser(auth.user);
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    const auth = await authApi.register(input);
    setAccessToken(auth.accessToken);
    setUser(auth.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      // Cleared even if the request fails — a user who clicked "log out" must
      // end up logged out locally regardless of what the network did.
      setAccessToken(null);
      setUser(null);
    }
  }, []);

  const changePassword = useCallback(async (input: ChangePasswordInput) => {
    // Every earlier session — including the one this tab was using — is revoked
    // by the server, so adopting the returned token is what keeps us signed in.
    const auth = await authApi.changePassword(input);
    setAccessToken(auth.accessToken);
    setUser(auth.user);
  }, []);

  const deleteAccount = useCallback(async (password: string, beforeSignOut?: () => void) => {
    await authApi.deleteAccount(password);
    setAccessToken(null);
    startTransition(() => {
      beforeSignOut?.();
      setUser(null);
    });
  }, []);

  const value = useMemo(
    () => ({ user, isLoading, login, register, logout, changePassword, deleteAccount }),
    [user, isLoading, login, register, logout, changePassword, deleteAccount],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const context = use(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
