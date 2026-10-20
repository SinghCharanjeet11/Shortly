/**
 * Pure helpers shared by the create and edit link forms.
 *
 * Kept out of the components so the fiddly parts — timezone conversion and URL
 * rewriting — are unit-tested on their own rather than through a rendered form.
 */

/**
 * ISO instant → the value a `<input type="datetime-local">` expects.
 *
 * That input has no timezone: it shows and returns *local wall-clock* time as
 * `YYYY-MM-DDTHH:mm`. `toISOString()` would render UTC, so a user in UTC+5:30
 * would see their expiry shifted by five and a half hours. Offsetting by the
 * local timezone first gives the wall-clock reading of the same instant.
 */
export function toDateTimeLocal(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/**
 * The inverse: a `datetime-local` value → an ISO instant, or null when empty.
 *
 * `new Date('YYYY-MM-DDTHH:mm')` (no zone suffix) is specified to parse as local
 * time, which is exactly what the user typed.
 */
export function fromDateTimeLocal(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The five standard campaign parameters, in their conventional order. */
export const UTM_FIELDS = [
  { key: 'utm_source', label: 'Source', placeholder: 'newsletter' },
  { key: 'utm_medium', label: 'Medium', placeholder: 'email' },
  { key: 'utm_campaign', label: 'Campaign', placeholder: 'spring_launch' },
  { key: 'utm_term', label: 'Term', placeholder: 'optional' },
  { key: 'utm_content', label: 'Content', placeholder: 'optional' },
] as const;

export type UtmKey = (typeof UTM_FIELDS)[number]['key'];
export type UtmParams = Partial<Record<UtmKey, string>>;

/**
 * Adds campaign parameters to a destination URL.
 *
 * Uses `URL` rather than string concatenation, so an existing query string, a
 * `#fragment`, and characters needing encoding are all handled — appending
 * `?utm_source=x` to `https://a.com/?q=1#top` by hand produces a broken URL.
 * A parameter the destination already carries is replaced, not duplicated.
 *
 * Returns the input untouched when it does not parse yet (the user is still
 * typing) or when no parameter is filled in.
 */
export function buildUtmUrl(destination: string, params: UtmParams): string {
  const entries = Object.entries(params)
    .map(([key, value]) => [key, value?.trim() ?? ''] as const)
    .filter(([, value]) => value !== '');

  if (entries.length === 0) return destination;

  const url = URL.parse(destination.trim());
  if (!url) return destination;

  for (const [key, value] of entries) url.searchParams.set(key, value);
  return url.toString();
}
