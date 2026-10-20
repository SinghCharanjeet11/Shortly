/**
 * UI primitives.
 *
 * Small, unstyled-by-default building blocks rather than a component library —
 * the whole app needs about six of these, and owning them keeps the bundle
 * small and the styling consistent.
 *
 * Accessibility is built in rather than added later: every interactive element
 * is a real button or input, focus states are visible, and anything conveying
 * state carries a text or ARIA equivalent so it is not colour-only.
 */

import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

/** Joins class names, dropping falsy values. */
export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  isLoading?: boolean;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  /*
   * The disabled state keeps brand-600 and relies on the shared
   * `disabled:opacity-60` below, rather than swapping to a lighter brand step.
   *
   * A lighter background would drop white label text to under 2:1 — unreadable
   * rather than merely muted. Fading the whole button preserves the label's
   * contrast against its own background while still reading as inactive.
   */
  primary: 'bg-brand-700 text-white hover:bg-brand-600',
  secondary:
    'bg-brand-50 text-brand-700 hover:bg-brand-100 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700',
  ghost: 'bg-transparent text-muted hover:bg-brand-50 dark:text-slate-300 dark:hover:bg-slate-800',
  danger: 'bg-red-600 text-white hover:bg-red-700',
};

export function Button({
  variant = 'primary',
  isLoading = false,
  disabled,
  children,
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      // A loading button must also be disabled, or a double-click fires the
      // action twice.
      disabled={disabled ?? isLoading}
      // Communicates the busy state to screen readers, which cannot see a spinner.
      aria-busy={isLoading}
      className={cx(
        // Fully rounded, per the reference — every button in that design is a
        // pill rather than a rounded rectangle.
        'inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold',
        'transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...props}
    >
      {isLoading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  // Explicit `| undefined` on every optional prop, because
  // `exactOptionalPropertyTypes` otherwise rejects a caller passing an
  // conditionally-undefined value — which is exactly how these are used.
  error?: string | undefined;
  hint?: string | undefined;
}

export function Input({ label, error, hint, id, className, ...props }: InputProps) {
  // A stable id is required to associate the label; falling back to the name
  // keeps that working when a caller does not supply one.
  const inputId = id ?? props.name ?? undefined;
  const describedBy = error ? `${inputId ?? ''}-error` : hint ? `${inputId ?? ''}-hint` : undefined;

  return (
    <div className="space-y-1.5">
      {label && (
        <label htmlFor={inputId} className="block text-sm font-medium">
          {label}
        </label>
      )}
      <input
        id={inputId}
        // Announces the invalid state; colour alone would exclude anyone who
        // cannot distinguish red.
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cx(
          'w-full rounded-xl border px-3.5 py-2.5 text-sm',
          'bg-white dark:bg-slate-900',
          'placeholder:text-slate-400',
          error
            ? 'border-red-500 focus:border-red-500'
            : 'border-slate-200 focus:border-brand-600 dark:border-slate-700',
          className,
        )}
        {...props}
      />
      {error && (
        <p id={`${inputId ?? ''}-error`} role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={`${inputId ?? ''}-hint`} className="text-sm text-muted dark:text-slate-400">
          {hint}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Card, Spinner, Badge, EmptyState
// ---------------------------------------------------------------------------

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        // A hairline `ring` plus a soft shadow instead of a 1px border. On the
        // cream canvas a hard border reads as a box; this reads as a raised
        // surface, which is what the reference does throughout.
        'bg-surface rounded-2xl p-5 shadow-sm ring-1 ring-black/5 dark:bg-slate-900 dark:ring-white/10',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cx('animate-spin', className)}
      viewBox="0 0 24 24"
      fill="none"
      // Decorative: the surrounding element carries aria-busy, so announcing
      // this too would be duplicate noise.
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.4 0 0 5.4 0 12h4z"
      />
    </svg>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'warning' | 'danger';
}) {
  const tones = {
    neutral: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    success: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    warning: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
    danger: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  };

  return (
    <span
      className={cx('rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', tones[tone])}
    >
      {children}
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="py-12 text-center">
      <h3 className="text-lg font-medium">{title}</h3>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted dark:text-slate-400">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** A full-width error message. `role="alert"` announces it immediately. */
export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
    >
      {children}
    </div>
  );
}
