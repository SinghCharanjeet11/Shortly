/**
 * Page shells.
 *
 *   SiteLayout  public pages that are not the landing page: sign in, sign up,
 *               the unlock page, 404. A plain bar and a centred column.
 *   AppShell    every signed-in screen. A top bar on the page ground with the
 *               product, its three destinations and the account.
 *
 * The landing page brings its own full-bleed composition (pages/landing).
 *
 * Both shells keep their navigation on phones. The previous header hid the
 * signed-in nav below 768px entirely, so on a phone there was no way to reach
 * Settings or Admin except by typing the URL.
 */

import { type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../store/AuthContext.js';
import { Logo, ThemeToggle } from './Brand.js';
import { Button, ButtonLink, cx } from './ui.js';

/** The first thing Tab reaches on every page. */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="bg-surface text-ink sr-only rounded-lg px-4 py-2 font-semibold focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
    >
      Skip to content
    </a>
  );
}

function SiteFooter() {
  return (
    <footer className="text-muted mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-8 text-sm sm:px-8">
      <span>Shortly. Short links, honest analytics.</span>
      <nav aria-label="Footer" className="flex gap-5">
        <Link to="/" className="hover:text-ink">
          Home
        </Link>
        <a href="/api/docs" className="hover:text-ink">
          API docs
        </a>
      </nav>
    </footer>
  );
}

export function SiteLayout() {
  const { user } = useAuth();

  return (
    <div className="flex min-h-svh flex-col">
      <SkipLink />
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-5 py-5 sm:px-8">
        <Logo />
        <div className="flex items-center gap-1 sm:gap-2">
          <ThemeToggle />
          {user ? (
            <ButtonLink to="/dashboard" size="sm">
              Your links
            </ButtonLink>
          ) : (
            <>
              <NavLink
                to="/login"
                className={({ isActive }) =>
                  cx(
                    'rounded-full px-3 py-1.5 text-sm font-semibold',
                    isActive ? 'text-ink' : 'text-muted hover:text-ink',
                  )
                }
              >
                Log in
              </NavLink>
              <ButtonLink to="/register" size="sm">
                Get started
              </ButtonLink>
            </>
          )}
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-5 sm:px-8">
        <Outlet />
      </main>

      <SiteFooter />
    </div>
  );
}

function AppNavLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cx(
          'flex h-9 items-center rounded-full px-3.5 text-sm font-semibold whitespace-nowrap transition-colors',
          // A neutral pill for the current screen: the accent is kept for data
          // and the primary action, not for chrome.
          isActive ? 'bg-sunken text-ink' : 'text-muted hover:text-ink',
        )
      }
    >
      {children}
    </NavLink>
  );
}

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const nav = (
    <>
      <AppNavLink to="/dashboard">Dashboard</AppNavLink>
      <AppNavLink to="/settings">Settings</AppNavLink>
      {/*
        Shown only to admins. Presentation, not access control: the server's
        authorize('ADMIN') is the boundary.
      */}
      {user?.role === 'ADMIN' && <AppNavLink to="/admin">Admin</AppNavLink>}
    </>
  );

  return (
    <div className="flex min-h-svh flex-col">
      <SkipLink />
      <header className="border-line border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-6 px-5 sm:px-8">
          <Logo to="/dashboard" />
          <nav aria-label="Main" className="hidden items-center gap-1 sm:flex">
            {nav}
          </nav>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <ThemeToggle />
            {user && (
              <span
                className="text-muted hidden max-w-48 truncate text-sm lg:block"
                title={user.email}
              >
                {user.email}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                /**
                 * Navigate FIRST, then log out. Clearing the user while still
                 * on a protected page lets ProtectedRoute redirect to /login,
                 * which wins the race; leaving first unmounts that guard.
                 */
                void navigate('/');
                // `logout` clears local state in a `finally`, so a failed
                // request still ends the session here.
                void logout().catch(() => undefined);
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
        {/* The same destinations on a phone, as a scrollable row under the bar. */}
        <nav
          aria-label="Main"
          className="-mt-1 flex items-center gap-1 overflow-x-auto px-3 pb-2 sm:hidden"
        >
          {nav}
        </nav>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 sm:px-8 sm:py-10">
        <Outlet />
      </main>
    </div>
  );
}
