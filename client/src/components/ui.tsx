/**
 * UI primitives.
 *
 * A dozen owned building blocks rather than a component library: the app needs
 * few, and owning them keeps the bundle small and the styling in one system.
 *
 * Every colour here is a semantic token from index.css (`bg-surface`,
 * `text-muted`, `border-line`…). None of them carries a `dark:` variant: the
 * tokens change underneath in dark mode, so the components cannot drift.
 *
 * Accessibility is built in: real buttons and inputs, visible focus, labels
 * associated by id, state carried in text or ARIA rather than colour alone.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { cn } from '../lib/utils.js';

/**
 * Joins class names, dropping falsy values, and resolves Tailwind conflicts so
 * the LAST utility in a group wins: `cx('px-3', 'pl-9')` keeps the padding a
 * caller asked for, rather than leaving the winner to stylesheet order.
 */
export function cx(...classes: (string | false | null | undefined)[]): string {
  return cn(...classes);
}

// ---------------------------------------------------------------------------
// Button and ButtonLink
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover',
  secondary: 'bg-sunken text-ink hover:bg-line',
  ghost: 'bg-transparent text-muted hover:bg-sunken hover:text-ink',
  danger: 'bg-bad text-white hover:opacity-90',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[13px]',
  md: 'h-10 px-4 text-sm',
  lg: 'h-12 px-6 text-base',
};

/**
 * The class string for a button, shared by `<Button>` and `<ButtonLink>`.
 *
 * Exported so a navigation that must *look* like a button can be a real link.
 * Wrapping a `<button>` in an `<a>` instead is invalid HTML: two tab stops for
 * one control, and screen readers announce it as both.
 */
export function buttonClasses(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className?: string,
): string {
  return cx(
    // Fully round, decided once for the whole app.
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap',
    'transition-[background-color,color,transform,opacity] duration-150 active:scale-[0.97]',
    'disabled:pointer-events-none disabled:opacity-50',
    BUTTON_VARIANTS[variant],
    BUTTON_SIZES[size],
    className,
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean | undefined;
}

export function Button({
  variant = 'primary',
  size = 'md',
  isLoading = false,
  disabled,
  children,
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      // `type="button"` by default: a bare <button> inside a form submits it,
      // which is the wrong default for every button that is not the submit.
      type={type}
      // A loading button must also be disabled, or a double-click fires twice.
      disabled={disabled ?? isLoading}
      aria-busy={isLoading || undefined}
      className={buttonClasses(variant, size, className)}
      {...props}
    >
      {isLoading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}

interface ButtonLinkProps extends LinkProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

/** A router link styled as a button — one element, one tab stop. */
export function ButtonLink({
  variant = 'primary',
  size = 'md',
  className,
  ...props
}: ButtonLinkProps) {
  return <Link className={buttonClasses(variant, size, className)} {...props} />;
}

/**
 * A destructive action that asks once, in place.
 *
 * The first press arms it and changes the label to the question; the second
 * press within four seconds acts. Replaces `window.confirm`, which blocks the
 * page, cannot be styled, and is suppressed entirely by some browsers after a
 * few dialogs.
 */
export function ConfirmButton({
  onConfirm,
  confirmLabel,
  children,
  isLoading,
  className,
  size = 'sm',
  'aria-label': ariaLabel,
}: {
  onConfirm: () => void;
  confirmLabel: string;
  children: ReactNode;
  isLoading?: boolean | undefined;
  className?: string;
  size?: ButtonSize;
  'aria-label'?: string;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => {
      setArmed(false);
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [armed]);

  return (
    <Button
      variant={armed ? 'danger' : 'ghost'}
      size={size}
      isLoading={isLoading}
      className={className}
      aria-label={armed ? confirmLabel : ariaLabel}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => {
        setArmed(false);
      }}
    >
      {armed ? confirmLabel : children}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  // Explicit `| undefined` because `exactOptionalPropertyTypes` otherwise
  // rejects a caller passing a conditionally-undefined value.
  error?: string | undefined;
  hint?: string | undefined;
}

export function Input({ label, error, hint, id, className, ...props }: InputProps) {
  const generatedId = useId();
  // A stable id associates the label; the name is preferred when present so
  // ids stay readable in the DOM and in tests.
  const inputId = id ?? (props.name ? `field-${props.name}` : generatedId);
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;

  return (
    <div className="space-y-1.5">
      {label && (
        <label htmlFor={inputId} className="block text-sm font-medium">
          {label}
        </label>
      )}
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cx(
          'bg-surface h-10 w-full rounded-lg border px-3 text-sm text-ink transition-colors',
          'placeholder:text-muted/70 disabled:opacity-50',
          'focus:border-accent focus:outline-none focus-visible:outline-none',
          'focus:ring-accent/25 focus:ring-4',
          error ? 'border-bad' : 'border-line-strong',
          className,
        )}
        {...props}
      />
      {error && (
        <p id={`${inputId}-error`} role="alert" className="text-bad-ink text-sm">
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={`${inputId}-hint`} className="text-muted text-[13px]">
          {hint}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

/**
 * A panel: a white sheet with a 1px edge and no shadow. On app screens a
 * border separates surfaces; a shadow is kept for what floats.
 */
export function Card({
  children,
  className,
  as: Tag = 'div',
  ...rest
}: {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'section';
  'aria-labelledby'?: string;
  'aria-label'?: string;
}) {
  return (
    <Tag className={cx('bg-surface border-line rounded-xl border p-5', className)} {...rest}>
      {children}
    </Tag>
  );
}

/** The header row of a panel: a title, optional supporting line, optional actions. */
export function PanelHeader({
  title,
  description,
  actions,
  id,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={id} className="text-base font-bold">
          {title}
        </h2>
        {description && <p className="text-muted mt-0.5 text-sm">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A page's title row: a noun at 24-28px, one plain sentence, actions to the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[26px] leading-tight font-extrabold sm:text-[28px]">{title}</h1>
        {description && <p className="text-muted mt-1 text-[15px]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cx('animate-spin', className)}
      viewBox="0 0 24 24"
      fill="none"
      // Decorative: the surrounding element carries aria-busy.
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path
        className="opacity-80"
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Centred loading state with an accessible label. */
export function Loading({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cx('text-muted flex justify-center py-16', className)}>
      <Spinner className="h-6 w-6" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export type Tone = 'neutral' | 'success' | 'warning' | 'danger';

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  const tones: Record<Tone, string> = {
    neutral: 'bg-sunken text-muted',
    success: 'bg-ok-bg text-ok-ink',
    warning: 'bg-warn-bg text-warn-ink',
    danger: 'bg-bad-bg text-bad-ink',
  };

  return (
    <span
      className={cx(
        'inline-flex h-5 items-center gap-1 rounded-full px-2 text-xs font-semibold whitespace-nowrap',
        tones[tone],
      )}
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
    <div className="px-4 py-12 text-center">
      <h3 className="text-lg font-bold">{title}</h3>
      <p className="text-muted mx-auto mt-1 max-w-sm text-sm">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A full-width error message. `role="alert"` announces it immediately. */
export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="bg-bad-bg text-bad-ink rounded-lg px-4 py-3 text-sm">
      {children}
    </div>
  );
}

/** A short confirmation that fades after a moment ("Saved", "Password changed"). */
export function SuccessNote({ children }: { children: ReactNode }) {
  return (
    <span
      role="status"
      className="text-ok-ink inline-flex items-center gap-1.5 text-sm font-medium"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        aria-hidden="true"
      >
        <path d="M5 12.5l4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Icons — one outline set, 1.75 stroke, drawn here so no icon font loads.
// ---------------------------------------------------------------------------

const ICONS = {
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  arrowRight: 'M5 12h14M13 6l6 6-6 6',
  arrowUpRight: 'M7 17L17 7M8 7h9v9',
  arrowLeft: 'M19 12H5M11 18l-6-6 6-6',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6 6 18',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cx('h-4 w-4 shrink-0', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Hooks that belong with the primitives
// ---------------------------------------------------------------------------

/**
 * A value that settles `delay` ms after it stops changing.
 *
 * Search boxes use it so a request goes out when the user pauses, not on every
 * keystroke — typing "marketing" used to send nine requests.
 */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delay]);

  return settled;
}

/**
 * Marks `[data-reveal]` descendants as revealed when they scroll into view.
 * Pairs with the CSS at the end of index.css.
 */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const root = ref.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;

    document.documentElement.classList.add('js-reveal');
    const targets = root.querySelectorAll<HTMLElement>('[data-reveal]');

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-revealed', '');
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );

    targets.forEach((target) => {
      observer.observe(target);
    });
    return () => {
      observer.disconnect();
    };
  }, []);

  return ref;
}
