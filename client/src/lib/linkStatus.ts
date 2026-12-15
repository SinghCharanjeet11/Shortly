/**
 * A link's display state, derived from its fields.
 *
 * One function for every screen. The detail page used to show "Active" for a
 * link the dashboard listed as "Expired", because each page derived the
 * status its own way.
 */

import type { UrlResponse } from '@shortly/shared';
import type { Tone } from '../components/ui.js';

export interface LinkStatus {
  label: string;
  tone: Tone;
}

export function linkStatus(
  url: Pick<UrlResponse, 'isActive' | 'expiresAt' | 'maxClicks' | 'clickCount'>,
  now: Date = new Date(),
): LinkStatus {
  if (!url.isActive) return { label: 'Disabled', tone: 'danger' };
  if (url.expiresAt && new Date(url.expiresAt) <= now) return { label: 'Expired', tone: 'warning' };
  if (url.maxClicks !== null && url.clickCount >= url.maxClicks)
    return { label: 'Limit reached', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

/** "https://www.example.com/a/b" → "example.com/a/b" — for display only. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/^www\./, '');
}

/**
 * Adds `https://` to something typed without a scheme.
 *
 * People paste `example.com/page` as often as the full URL. The API rightly
 * requires a scheme; the form supplies the obvious one instead of rejecting
 * the input with a browser tooltip.
 */
export function withScheme(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  return /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const compactFormat = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const exactFormat = new Intl.NumberFormat();

export const formatCompact = (n: number) => compactFormat.format(n);
export const formatNumber = (n: number) => exactFormat.format(n);

/** "3 min ago", "yesterday", "12 Mar" — short, for lists. */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

  if (seconds < 45) return 'just now';
  if (seconds < 3600) return rtf.format(-Math.round(seconds / 60), 'minute');
  if (seconds < 86_400) return rtf.format(-Math.round(seconds / 3600), 'hour');
  if (seconds < 7 * 86_400) return rtf.format(-Math.round(seconds / 86_400), 'day');
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}
