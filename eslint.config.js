// ESLint v9 "flat config". A single array of config objects, applied in order,
// with later entries overriding earlier ones.
//
// We deliberately use the *type-aware* preset (`recommendedTypeChecked`): it lets
// ESLint read the TypeScript type graph, which is the only way to catch the class
// of bug that actually bites in an async Node service — a forgotten `await` on a
// promise-returning call (`no-floating-promises`).

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  // 1. Never lint generated or vendored output.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
      // Declaration output from the client's composite build — generated, not source.
      'client/dist-types/**',
      // Generated Prisma Client — machine-written, and linting it produces
      // thousands of findings we would never act on.
      'server/src/generated/**',
    ],
  },

  // 2. Baseline JS rules.
  js.configs.recommended,

  // 3. Type-aware TypeScript rules.
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // `projectService` lets typescript-eslint discover the right tsconfig per
        // file automatically — required for a monorepo with project references.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // --- Correctness ---------------------------------------------------
      // The single most valuable rule here: an un-awaited promise in a request
      // handler swallows errors and produces responses sent before work finishes.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',

      // --- Explicitness --------------------------------------------------
      // `_`-prefixed args are intentionally unused (e.g. Express's `next`).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // `any` defeats the point of the whole stack; warn rather than error so it
      // never blocks a work-in-progress commit, but it stays visible in CI.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      // --- Hygiene -------------------------------------------------------
      // All logging goes through the structured Pino logger, never raw console.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },

  // 4. Config files live outside any tsconfig `include`, so no type information
  //    exists for them and the type-aware rules would crash. `disableTypeChecked`
  //    switches those rules off for these files only.
  //
  //    Note the explicit rules spread: flat config replaces the `rules` key rather
  //    than merging it, so writing `rules: { ... }` after the preset spread would
  //    silently discard everything the preset turned off.
  {
    // `scripts/` holds plain Node tooling run by npm hooks, outside every
    // tsconfig for the same reason.
    files: ['**/*.config.js', '**/*.config.mjs', '**/*.config.ts', '**/scripts/**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      'no-console': 'off',
    },
  },

  // 5. React client.
  //
  //    `rules-of-hooks` and `exhaustive-deps` are the two rules that genuinely
  //    prevent bugs in React: the first catches conditional hook calls (which
  //    corrupt hook order and produce baffling state), the second catches stale
  //    closures in effects — the most common source of "why is this value old?".
  {
    files: ['client/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // The browser has no structured logger; console is the only option, and
      // these are stripped by the production build anyway.
      'no-console': 'off',
    },
  },

  // 6. Static browser scripts in `client/public`.
  //
  //    Vite copies this directory to the build root verbatim — the files are
  //    never bundled, never compiled, and deliberately sit outside the client's
  //    tsconfig (`rootDir` is `src`). The type-aware rules therefore have no
  //    program to consult and error out on sight, which is what
  //    `disableTypeChecked` is for; the same reasoning as entry 4.
  //
  //    `projectService: false` is the load-bearing line, and it is easy to lose:
  //    `disableTypeChecked` only switches off the type-aware *rules*, while the
  //    parser keeps trying to place the file in a program and fails before any
  //    rule runs. Setting it here also restates it deliberately — a bare
  //    `languageOptions: { globals }` would replace the preset's parser options
  //    wholesale, exactly the way `rules` does in entry 4.
  //
  //    Globals are listed by hand rather than pulling in the `globals` package
  //    for three names. Without them `no-undef` flags every one.
  {
    files: ['client/public/**/*.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: { projectService: false, project: false },
      globals: {
        window: 'readonly',
        document: 'readonly',
        localStorage: 'readonly',
      },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      'no-console': 'off',
    },
  },

  // 7. Standalone CLI scripts. Their output goes to a human watching a terminal,
  //    so console *is* the correct interface — the structured logger exists for
  //    the long-running server, where logs are machine-consumed.
  {
    files: ['server/prisma/**/*.ts', 'scripts/**/*.ts'],
    rules: { 'no-console': 'off' },
  },

  // 8. MUST be last: turns off every stylistic rule that would fight Prettier.
  prettier,
);
