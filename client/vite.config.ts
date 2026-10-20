import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  resolve: {
    alias: {
      // Must mirror the `paths` entry in tsconfig.json. TypeScript resolves the
      // alias for type-checking; Vite needs its own copy to resolve it at build.
      // `fileURLToPath`, not `.pathname` — the latter yields "/C:/..." on Windows.
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  // Tailwind v4 is a Vite plugin rather than a PostCSS step — no
  // tailwind.config.js, no postcss.config.js. Theme lives in index.css.
  plugins: [react(), tailwindcss()],

  server: {
    port: 5173,
    /**
     * Proxy the API in development.
     *
     * This makes the browser see one origin (localhost:5173) for both the app
     * and the API, which matters for more than convenience: the refresh cookie
     * is `SameSite=Strict`, so a genuinely cross-origin request would not carry
     * it and login would appear to work while never persisting a session.
     *
     * In production the two are served from the same domain, so no proxy exists
     * and the same-origin property holds naturally.
     */
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
      // Password unlock lives at the root beside the redirect, mirroring the
      // nginx rule. Without it the unlock page's POST hits Vite, not the API.
      // A leading `^` makes Vite treat the key as a regular expression.
      '^/[A-Za-z0-9_-]{1,32}/unlock$': { target: 'http://localhost:4000', changeOrigin: true },
    },
  },

  build: {
    // Sourcemaps in production: they make a real stack trace out of minified
    // output when something breaks in the wild.
    sourcemap: true,
  },
});
