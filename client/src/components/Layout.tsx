/**
 * Application shell: header, navigation, theme toggle.
 */

import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../store/AuthContext.js';
import { Button, cx } from './ui.js';

function ThemeToggle() {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    // Persisted so the inline script in index.html can apply it before first
    // paint on the next visit, avoiding a flash of the wrong theme.
    localStorage.setItem('shortly-theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  return (
    <button
      onClick={() => {
        setIsDark((v) => !v);
      }}
      // The icon alone conveys nothing to a screen reader.
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
    >
      {isDark ? '☀' : '☾'}
    </button>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cx(
      'rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
      isActive
        ? 'bg-brand-100 text-brand-700 dark:bg-slate-800 dark:text-white'
        : 'text-muted hover:text-ink dark:text-slate-400 dark:hover:text-white',
    );

  return (
    <div className="flex min-h-screen flex-col">
      {/* Lets a keyboard user jump past the nav — the first thing Tab reveals. */}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:shadow dark:focus:bg-slate-900"
      >
        Skip to content
      </a>

      {/*
        No bottom border, deliberately. The reference separates header from hero
        with whitespace alone — a rule across the page cuts the soft, open feel
        the cream canvas exists to create.
      */}
      <header>
        <div className="mx-auto grid max-w-6xl grid-cols-[auto_1fr_auto] items-center gap-4 px-6 py-5">
          <Link to="/" className="flex items-center gap-2 text-xl font-bold">
            {/* Chain glyph, matching the reference's link mark. */}
            <svg
              className="text-brand-700 dark:text-brand-300 h-6 w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
              <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
            </svg>
            {/*
              The wordmark is the one place the Purgatory display face is used.
              `font-logo` comes from the --font-logo theme token; it falls back
              to Raleway until the font file is added.
            */}
            <span className="font-logo">Shortly</span>
          </Link>

          {/*
            Centre column. The grid's `1fr` middle track keeps the nav optically
            centred on the page however wide the logo or right-hand actions get —
            which a flex `justify-between` cannot do.
          */}
          <nav className="hidden items-center justify-center gap-8 md:flex" aria-label="Main">
            {user ? (
              <>
                <NavLink to="/dashboard" className={navLinkClass}>
                  Dashboard
                </NavLink>
                <NavLink to="/settings" className={navLinkClass}>
                  API keys
                </NavLink>
                {/*
                  Shown only to admins — hiding it from everyone else keeps the
                  nav honest rather than advertising a link that would bounce
                  them straight back. The access decision itself is the server's;
                  this is presentation.
                */}
                {user.role === 'ADMIN' && (
                  <NavLink to="/admin" className={navLinkClass}>
                    Admin
                  </NavLink>
                )}
              </>
            ) : (
              <>
                <a href="#features" className={navLinkClass({ isActive: false })}>
                  Features
                </a>
                <a href="#result" className={navLinkClass({ isActive: false })}>
                  How it works
                </a>
              </>
            )}
          </nav>

          <div className="flex items-center justify-end gap-2">
            <ThemeToggle />
            {user ? (
              <>
                <Button
                  variant="ghost"
                  onClick={() => {
                    /**
                     * Navigate FIRST, then log out — the order matters.
                     *
                     * Clearing the user while still on a protected page makes
                     * `ProtectedRoute` re-render with `user === null` and
                     * redirect to /login, which wins the race against this
                     * navigation. The user asked to sign out and lands on a
                     * login form instead of the home page.
                     *
                     * Leaving the protected route first unmounts that guard, so
                     * the subsequent state change has nothing to react to.
                     */
                    void navigate('/');

                    // Errors are swallowed: `logout` clears local state in a
                    // `finally`, so a failed request still ends the session here.
                    void logout().catch(() => undefined);
                  }}
                >
                  Sign out
                </Button>
              </>
            ) : (
              <>
                <NavLink to="/login" className={navLinkClass}>
                  Log in
                </NavLink>
                <Link to="/register">
                  <Button>Get Started</Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <Outlet />
      </main>

      <footer className="py-8 text-center text-sm text-muted dark:text-slate-400">
        Shortly — short links with real analytics.
      </footer>
    </div>
  );
}
