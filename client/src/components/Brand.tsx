/**
 * The Shortly mark, wordmark and theme toggle — the pieces every layout shares.
 */

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { cx, Icon } from './ui.js';

/**
 * The mark: two links of a chain, drawn as one closed shape in the accent.
 * Matches public/favicon.svg, so the tab and the page carry the same sign.
 */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cx('h-7 w-7', className)} aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--color-accent)" />
      <path
        d="M14 18a4.5 4.5 0 0 0 6.6.4l3-3a4.6 4.6 0 0 0-6.5-6.5l-1.4 1.4M18 14a4.5 4.5 0 0 0-6.6-.4l-3 3a4.6 4.6 0 0 0 6.5 6.5l1.4-1.4"
        fill="none"
        stroke="var(--color-on-accent)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Mark and name, linking home. */
export function Logo({ to = '/', className }: { to?: string; className?: string }) {
  return (
    <Link
      to={to}
      className={cx('font-display flex items-center gap-2 text-lg font-extrabold', className)}
    >
      <Mark />
      <span>Shortly</span>
    </Link>
  );
}

const STORAGE_KEY = 'shortly-theme';

export function ThemeToggle({ className }: { className?: string }) {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    // Persisted so public/theme-init.js applies it before the next first paint.
    localStorage.setItem(STORAGE_KEY, isDark ? 'dark' : 'light');
  }, [isDark]);

  return (
    <button
      type="button"
      onClick={() => {
        setIsDark((v) => !v);
      }}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className={cx(
        'text-muted hover:bg-sunken hover:text-ink flex h-9 w-9 items-center justify-center rounded-full transition-colors',
        className,
      )}
    >
      <Icon name={isDark ? 'sun' : 'moon'} className="h-[18px] w-[18px]" />
    </button>
  );
}
