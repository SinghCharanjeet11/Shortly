/**
 * Applies the stored theme before first paint, so a dark-mode user never sees a
 * white flash while the React bundle loads.
 *
 * ## Why this is a separate file rather than an inline <script>
 *
 * Inline is the usual way to do this, and it was inline until the SPA gained a
 * Content-Security-Policy. Keeping it there would have forced one of two bad
 * options: `script-src 'unsafe-inline'`, which gives up most of what a CSP is
 * for, or a `'sha256-…'` hash pinned in `client/security-headers.conf`, which
 * goes stale the moment anyone edits these lines — and fails *silently*, as a
 * console error and a returning flash that no test would catch.
 *
 * As its own file it is covered by plain `script-src 'self'`, with nothing to
 * keep in sync. The cost is one extra request for ~300 bytes on the same origin.
 *
 * Loaded from `<head>` without `defer` on purpose: it MUST run before the first
 * paint, which is the whole point.
 *
 * Kept in `public/` so Vite copies it to the build root verbatim, unhashed and
 * unbundled — the filename is referenced literally from `index.html`.
 */
(() => {
  const stored = localStorage.getItem('shortly-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (stored === 'dark' || (!stored && prefersDark)) {
    document.documentElement.classList.add('dark');
  }
})();
